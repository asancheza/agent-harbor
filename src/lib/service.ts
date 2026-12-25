import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { db, sandboxLimit, withLock } from "./db";
import { AppError } from "./errors";
import { sandboxId } from "./docker-provider";
import { assertSupported, fileCommand, provider, type SandboxProvider } from "./provider";
import type { Action, CreateAction, ProviderName, Run, Sandbox } from "./contracts";

export async function dashboard() {
  const [sandboxes, runs] = await Promise.all([
    db().query<Sandbox>("SELECT * FROM harbor_sandboxes WHERE status <> 'deleted' ORDER BY created_at DESC"),
    db().query<Run>("SELECT * FROM harbor_runs ORDER BY created_at DESC LIMIT 30"),
  ]);
  return { sandboxes: sandboxes.rows, runs: runs.rows, limit: sandboxLimit() };
}

async function reserve(input: CreateAction, name: ProviderName): Promise<Sandbox> {
  const client = await db().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(370037)");
    const existing = await client.query<Sandbox>("SELECT * FROM harbor_sandboxes WHERE id=$1", [input.requestId]);
    if (existing.rowCount) {
      const row = existing.rows[0];
      if (row.name !== input.name || row.project !== input.project || row.template !== input.template || row.egress.join() !== (input.egress ?? []).join()) {
        throw new AppError("El identificador ya se uso con otra solicitud.", 409, "idempotency_conflict");
      }
      if (row.status === "deleted") throw new AppError("Esta solicitud ya fue eliminada. Crea una nueva.", 409, "deleted_request");
      await client.query("COMMIT");
      return row;
    }
    const count = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM harbor_sandboxes WHERE status <> 'deleted'");
    if (count.rows[0].count >= sandboxLimit()) throw new AppError("Limite de sandboxes alcanzado. Los detenidos y pendientes tambien reservan espacio.", 409, "quota_exceeded");
    assertSupported(input, name);
    const result = await client.query<Sandbox>(
      "INSERT INTO harbor_sandboxes(id,name,project,template,provider,egress) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
      [input.requestId, input.name, input.project, input.template, name, input.egress ?? []],
    );
    await client.query("COMMIT");
    return result.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function update(client: PoolClient, id: string, providerId: string, status: string): Promise<Sandbox> {
  const result = await client.query<Sandbox>(
    "UPDATE harbor_sandboxes SET provider_id=$2,status=$3,error=NULL,updated_at=now() WHERE id=$1 RETURNING *",
    [id, providerId, status],
  );
  return result.rows[0];
}

async function rememberError(client: PoolClient, id: string, error: unknown) {
  const message = error instanceof AppError ? error.message : "Fallo interno; consulta el estado antes de repetir.";
  await client.query("UPDATE harbor_sandboxes SET error=$2,updated_at=now() WHERE id=$1", [id, message]);
}

export async function act(input: Action, override?: SandboxProvider): Promise<unknown> {
  if (input.action === "create") {
    const target = override ?? provider();
    const reserved = await reserve(input, target.name);
    const adapter = override ?? provider(reserved.provider);
    return withLock(reserved.id, async (client) => {
      const current = await client.query<Sandbox>("SELECT * FROM harbor_sandboxes WHERE id=$1", [reserved.id]);
      if (current.rows[0].provider_id) return current.rows[0];
      // Docker names are deterministic, so only the remote provider has an idempotency window.
      if (reserved.provider !== "docker" && Date.now() - new Date(reserved.created_at).getTime() > 23 * 60 * 60 * 1000) {
        throw new AppError("La ventana segura de reintento ha vencido. Reconcila la instancia en Agent37; no crees otra a ciegas.", 409, "create_expired");
      }
      try {
        const instance = await adapter.create(input);
        return await update(client, reserved.id, instance.id, instance.status);
      } catch (error) {
        await rememberError(client, reserved.id, error);
        throw error;
      }
    });
  }
  return withLock(input.id, async (client) => {
    const result = await client.query<Sandbox>("SELECT * FROM harbor_sandboxes WHERE id=$1 AND status <> 'deleted'", [input.id]);
    const sandbox = result.rows[0];
    if (!sandbox) throw new AppError("Sandbox no encontrado.", 404, "not_found");
    const adapter = override ?? provider(sandbox.provider);
    if (!sandbox.provider_id && sandbox.provider === "docker" && input.action === "delete") {
      const id = sandboxId(sandbox.id);
      await adapter.lifecycle(id, "delete");
      return update(client, sandbox.id, id, "deleted");
    }
    if (!sandbox.provider_id) throw new AppError("Creacion sin confirmar. Reintenta la solicitud original para recuperar la misma instancia.", 409, "create_pending");
    try {
      if (input.action === "inspect") {
        try {
          const instance = await adapter.inspect(sandbox.provider_id);
          return await update(client, sandbox.id, instance.id, instance.status);
        } catch (error) {
          if (error instanceof AppError && error.code === "provider_http_404") {
            return await update(client, sandbox.id, sandbox.provider_id, "deleted");
          }
          throw error;
        }
      }
      if (input.action === "preview") return { url: await adapter.preview(sandbox.provider_id, input.port) };
      if (input.action === "egress") return { allowed: sandbox.egress, events: await adapter.egress(sandbox.provider_id) };
      const active = await client.query("SELECT 1 FROM harbor_runs WHERE sandbox_id=$1 AND status IN ('running','unknown') LIMIT 1", [input.id]);
      if (active.rowCount && input.action !== "stop" && input.action !== "delete") {
        throw new AppError("Hay un comando activo o sin confirmar. Inspecciona la terminal o deten el sandbox antes de continuar.", 409, "run_pending");
      }
      if (input.action === "start" || input.action === "stop" || input.action === "delete") {
        const instance = await adapter.lifecycle(sandbox.provider_id, input.action);
        if (input.action !== "start") await client.query(
          "UPDATE harbor_runs SET status='interrupted',stderr=stderr || E'\\nSandbox detenido por el operador.' WHERE sandbox_id=$1 AND status IN ('running','unknown')", [input.id],
        );
        return await update(client, sandbox.id, instance.id, instance.status);
      }
      if (input.action !== "exec" && input.action !== "read" && input.action !== "write") {
        throw new AppError("Operacion no admitida.", 400, "invalid_action");
      }
      if (!["running", "sleeping"].includes(sandbox.status)) throw new AppError("Inicia el sandbox antes de ejecutar comandos.", 409, "not_running");
      const command = input.action === "exec" ? input.command : fileCommand(input.path, input.action === "write" ? input.content : undefined);
      const requestId = input.action === "exec" ? input.requestId : randomUUID();
      const previous = await client.query<Run>("SELECT * FROM harbor_runs WHERE id=$1", [requestId]);
      if (previous.rowCount) {
        const run = previous.rows[0];
        if (run.sandbox_id !== sandbox.id || run.command !== command) throw new AppError("Identificador de comando reutilizado.", 409, "idempotency_conflict");
        return run;
      }
      const started = Date.now();
      await client.query("INSERT INTO harbor_runs(id,sandbox_id,command) VALUES($1,$2,$3)", [requestId, sandbox.id, command]);
      try {
        const execution = await adapter.exec(sandbox.provider_id, command, requestId);
        const stdout = execution.stdout.slice(0, 65536);
        const stderr = execution.stderr.slice(0, 65536);
        const row = await client.query<Run>(
          "UPDATE harbor_runs SET status=$2,stdout=$3,stderr=$4,exit_code=$5,truncated=$6,duration_ms=$7 WHERE id=$1 RETURNING *",
          [requestId, execution.exit_code === 0 ? "completed" : "failed", stdout, stderr,
            execution.exit_code, execution.truncated || stdout.length !== execution.stdout.length || stderr.length !== execution.stderr.length, Date.now() - started],
        );
        await update(client, sandbox.id, sandbox.provider_id, "running");
        return row.rows[0];
      } catch (error) {
        const uncertain = !(error instanceof AppError) || error.code === "provider_uncertain";
        await client.query("UPDATE harbor_runs SET status=$2,stderr=$3,duration_ms=$4 WHERE id=$1", [
          requestId, uncertain ? "unknown" : "failed", error instanceof AppError ? error.message : "Resultado sin confirmar.", Date.now() - started,
        ]);
        throw error;
      }
    } catch (error) {
      await rememberError(client, sandbox.id, error);
      throw error;
    }
  });
}
