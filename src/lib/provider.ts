import { z } from "zod";
import { AppError } from "./errors";
import { DockerProvider } from "./docker-provider";
import type { CreateAction, EgressEvent, ProviderName } from "./contracts";

const instanceSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{10}$/),
  status: z.enum(["provisioning", "running", "stopping", "stopped", "starting", "restarting", "updating", "sleeping", "waking", "failed", "deleting", "deleted"]),
});
const resultSchema = z.object({
  exit_code: z.number().int(), stdout: z.string(), stderr: z.string(), truncated: z.boolean(),
});
export type Instance = z.infer<typeof instanceSchema>;
export type ExecResult = z.infer<typeof resultSchema>;
export interface SandboxProvider {
  readonly name: ProviderName;
  ready(): Promise<boolean>;
  create(input: CreateAction): Promise<Instance>;
  inspect(id: string): Promise<Instance>;
  lifecycle(id: string, action: "start" | "stop" | "delete"): Promise<Instance>;
  exec(id: string, command: string, name: string): Promise<ExecResult>;
  preview(id: string, port: number): Promise<string>;
  egress(id: string): Promise<EgressEvent[]>;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export class Agent37Provider implements SandboxProvider {
  readonly name = "agent37" as const;

  constructor(private key: string, private transport: typeof fetch = fetch) {
    if (!key) throw new AppError("Configura AGENT37_API_KEY en el servidor.", 503, "provider_not_configured");
  }

  private async request(path: string, method: string, body?: unknown, execution = false, idempotencyKey?: string): Promise<unknown> {
    const headers: Record<string, string> = execution
      ? { "X-Agent37-Key": this.key }
      : { Authorization: `Bearer ${this.key}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response: Response;
    try {
      response = await this.transport(`${execution ? "https://sandbox.agent37.app" : "https://api.agent37.com"}/v1/instances${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(execution ? 150_000 : 120_000), cache: "no-store",
      });
    } catch {
      throw new AppError("No se pudo confirmar la operacion con el proveedor. Puede seguir ejecutandose; no repitas el comando a ciegas.", 502, "provider_uncertain");
    }
    if (method === "DELETE" && response.status === 404) return null;
    if (!response.ok) {
      const status = response.status;
      const code = status >= 500 ? "provider_uncertain" : `provider_http_${status}`;
      const message = status === 402 ? "Saldo insuficiente o sandbox suspendido en Agent37."
        : status === 409 ? "El proveedor esta cambiando el estado. Espera y vuelve a consultar."
        : status === 401 ? "La credencial de Agent37 no es valida."
        : `Agent37 rechazo la operacion (HTTP ${status}).`;
      throw new AppError(message, status === 401 ? 502 : status, code);
    }
    if (response.status === 204) return null;
    try {
      return await response.json();
    } catch {
      throw new AppError("Respuesta no valida del proveedor; consulta el estado antes de repetir.", 502, "provider_uncertain");
    }
  }

  private parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (!result.success) throw new AppError("El proveedor devolvio un contrato inesperado. Consulta el estado.", 502, "provider_uncertain");
    return result.data;
  }

  async ready(): Promise<boolean> {
    return true;
  }

  async egress(): Promise<EgressEvent[]> {
    throw new AppError("Agent37 no expone el registro de red a Harbor.", 409, "egress_unsupported");
  }

  async create(input: CreateAction): Promise<Instance> {
    return this.parse(instanceSchema, await this.request("", "POST", {
      name: input.name, template: input.template, type: "default", region: "us",
      resources: { cpu: 2, memory: 4, disk: 4 },
      auto_sleep: true, idle_timeout_seconds: 300,
      metadata: { harbor_id: input.requestId, project: input.project },
      budget: { monthly_cap_micros: 0, credit_micros: 0 },
    }, false, input.requestId));
  }

  async inspect(id: string): Promise<Instance> {
    return this.parse(instanceSchema, await this.request(`/${id}`, "GET"));
  }

  async lifecycle(id: string, action: "start" | "stop" | "delete"): Promise<Instance> {
    if (action === "delete") {
      await this.request(`/${id}`, "DELETE");
      return { id, status: "deleted" };
    }
    return this.parse(instanceSchema, await this.request(`/${id}/${action}`, "POST"));
  }

  async exec(id: string, command: string, name: string): Promise<ExecResult> {
    return this.parse(resultSchema, await this.request(`/${id}/exec`, "POST", {
      command: `timeout --signal=TERM --kill-after=5s 120s sh -c ${shellQuote(command)}`,
      name,
    }, true));
  }

  async preview(id: string, port: number): Promise<string> {
    const value = this.parse(z.object({ url: z.url() }), await this.request(`/${id}/signed-url`, "POST", { port, ttl_seconds: 300 }));
    const url = new URL(value.url);
    if (url.protocol !== "https:" || url.hostname !== `${id}-${port}.agent37.app` || url.username || url.password) {
      throw new AppError("URL de preview inesperada.", 502, "provider_contract");
    }
    return value.url;
  }
}

export function providerName(): ProviderName {
  const value = process.env.HARBOR_PROVIDER || "agent37";
  if (value !== "agent37" && value !== "docker") throw new AppError("HARBOR_PROVIDER debe ser agent37 o docker.", 503, "setup_required");
  return value;
}

// Checked before reserving quota: a request the provider can never fulfil must not leave a pending row.
export function assertSupported(input: CreateAction, name: ProviderName): void {
  if (name === "agent37" && input.egress?.length) throw new AppError("La allowlist de red solo esta disponible con el runtime Docker.", 400, "egress_unsupported");
  if (name === "docker" && input.template !== "agent37-base") throw new AppError("El runtime Docker solo admite la plantilla Linux.", 400, "template_unsupported");
}

export function provider(name: ProviderName = providerName()): SandboxProvider {
  return name === "docker" ? new DockerProvider() : new Agent37Provider(process.env.AGENT37_API_KEY ?? "");
}

export async function providerReady(): Promise<boolean> {
  try {
    return await provider().ready();
  } catch {
    return false;
  }
}

export function fileCommand(path: string, content?: string): string {
  const payload = Buffer.from(JSON.stringify({ path, content }), "utf8").toString("base64");
  const script = `
import base64,json,pathlib,sys
data=json.loads(base64.b64decode(sys.argv[1]))
root=(pathlib.Path.home()/"workspace").resolve()
root.mkdir(parents=True,exist_ok=True)
path=(root/data["path"]).resolve()
if not path.is_relative_to(root) or path==root:
    raise ValueError("Path outside workspace")
if "content" in data:
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(data["content"],encoding="utf-8")
    print("Archivo guardado")
else:
    if path.stat().st_size>65536:
        raise ValueError("File exceeds 64 KiB")
    sys.stdout.write(path.read_text(encoding="utf-8"))
`;
  return `python3 -c ${shellQuote(script)} ${shellQuote(payload)}`;
}
