import http from "node:http";
import type { CreateAction, EgressEvent } from "./contracts";
import { AppError } from "./errors";
import type { ExecResult, Instance, SandboxProvider } from "./provider";

const IMAGE = "agent-harbor-runtime:latest";
const UPLINK = "harbor-uplink";
const OUTPUT_LIMIT = 65536;
const EXEC_TIMEOUT_MS = 150_000;
export const dockerResources = { cpu: 2, memory: 2 };

type Reply = { status: number; body: Buffer };
type Json = Record<string, unknown>;
type ContainerState = { State: { Status: string }; Config: { Labels: Record<string, string> | null } };

export function sandboxId(requestId: string): string {
  return `harbor-${requestId}`;
}

// Docker multiplexes stdout and stderr as frames: [stream, 0, 0, 0, uint32 length][payload].
export class FrameReader {
  private pending: Buffer = Buffer.alloc(0);
  private stream = 0;
  private remaining = 0;
  private chunks: Record<number, Buffer[]> = { 1: [], 2: [] };
  private sizes: Record<number, number> = { 1: 0, 2: 0 };
  truncated = false;

  constructor(private limit = OUTPUT_LIMIT) {}

  push(chunk: Buffer): void {
    this.pending = Buffer.concat([this.pending, chunk]);
    while (this.pending.length) {
      if (!this.remaining) {
        if (this.pending.length < 8) return;
        this.stream = this.pending[0] === 2 ? 2 : 1;
        this.remaining = this.pending.readUInt32BE(4);
        this.pending = this.pending.subarray(8);
        continue;
      }
      const part = this.pending.subarray(0, this.remaining);
      this.pending = this.pending.subarray(part.length);
      this.remaining -= part.length;
      const kept = part.subarray(0, this.limit - this.sizes[this.stream]);
      if (kept.length < part.length) this.truncated = true;
      if (kept.length) this.chunks[this.stream].push(Buffer.from(kept));
      this.sizes[this.stream] += kept.length;
    }
  }

  // PostgreSQL text columns reject NUL, which arbitrary command output can contain.
  text(stream: 1 | 2): string {
    return Buffer.concat(this.chunks[stream]).toString("utf8").replaceAll("\0", "\uFFFD");
  }
}

export class DockerProvider implements SandboxProvider {
  readonly name = "docker" as const;

  constructor(
    private socketPath = process.env.DOCKER_SOCKET || "/var/run/docker.sock",
    private runtime = process.env.HARBOR_DOCKER_RUNTIME || undefined,
  ) {}

  private send(method: string, path: string, body?: unknown, onData?: (chunk: Buffer) => void, timeout = 60_000): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const request = http.request({
        socketPath: this.socketPath, method, path, signal: AbortSignal.timeout(timeout),
        headers: payload === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
      }, (response) => {
        const chunks: Buffer[] = [];
        const ok = (response.statusCode ?? 500) < 300;
        response.on("data", (chunk: Buffer) => { if (ok && onData) onData(chunk); else chunks.push(chunk); });
        response.on("end", () => resolve({ status: response.statusCode ?? 500, body: Buffer.concat(chunks) }));
        response.on("error", reject);
      });
      request.on("error", reject);
      request.end(payload);
    });
  }

  private async call(method: string, path: string, body?: unknown, accepted: number[] = []): Promise<Reply> {
    let reply: Reply;
    try {
      reply = await this.send(method, path, body);
    } catch {
      throw new AppError("No se pudo confirmar la operacion con Docker. Comprueba que esta activo y consulta el estado.", 502, "provider_uncertain");
    }
    if (reply.status < 300 || reply.status === 304 || accepted.includes(reply.status)) return reply;
    if (reply.status >= 500) throw new AppError("Docker no pudo completar la operacion. Consulta los logs del daemon.", 502, "provider_uncertain");
    throw new AppError(`Docker rechazo la operacion (HTTP ${reply.status}).`, reply.status, `provider_http_${reply.status}`);
  }

  async ready(): Promise<boolean> {
    try {
      return (await this.send("GET", "/_ping", undefined, undefined, 2_000)).status === 200;
    } catch {
      return false;
    }
  }

  private hardened(memoryMb: number, pids: number): Json {
    return {
      ReadonlyRootfs: true, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges:true"], Init: true,
      PidsLimit: pids, Memory: memoryMb * 1024 ** 2, MemorySwap: memoryMb * 1024 ** 2,
      RestartPolicy: { Name: "no" },
      Ulimits: [{ Name: "nofile", Soft: 4096, Hard: 4096 }, { Name: "core", Soft: 0, Hard: 0 }],
    };
  }

  private async createContainer(id: string, spec: Json): Promise<void> {
    const reply = await this.call("POST", `/containers/create?name=${id}`, spec, [404, 409]);
    if (reply.status === 404) throw new AppError("Falta la imagen del sandbox. Ejecuta npm run sandbox:image.", 503, "image_missing");
  }

  private async createEgress(id: string, labels: Json, hosts: string[]): Promise<void> {
    const version = JSON.parse((await this.call("GET", "/version")).body.toString()) as { Version: string };
    // Older engines ignore gateway_mode, which would leave the host reachable from the "internal" network.
    if (Number.parseInt(version.Version, 10) < 28) throw new AppError("La allowlist de red requiere Docker Engine 28 o posterior.", 503, "docker_too_old");
    await this.call("POST", "/networks/create", {
      Name: UPLINK, Driver: "bridge", Labels: { "harbor.managed": "true" },
      Options: { "com.docker.network.bridge.enable_icc": "false" },
    }, [409]);
    await this.call("POST", "/networks/create", {
      Name: `${id}-net`, Driver: "bridge", Internal: true, Labels: labels,
      Options: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
    }, [409]);
    await this.createContainer(`${id}-egress`, {
      Image: IMAGE, User: "1000:1000", Cmd: ["node", "/opt/harbor/egress-proxy.mjs"], WorkingDir: "/",
      Env: [`HARBOR_EGRESS=${hosts.join(",")}`], Labels: labels,
      HostConfig: {
        ...this.hardened(128, 64), NetworkMode: UPLINK, NanoCpus: 5e8,
        LogConfig: { Type: "json-file", Config: { "max-size": "1m", "max-file": "2" } },
      },
    });
    const connected = await this.call("POST", `/networks/${id}-net/connect`, {
      Container: `${id}-egress`, EndpointConfig: { Aliases: ["egress"] },
    }, [403, 409]);
    if (connected.status === 403 && !connected.body.toString().includes("already exists")) {
      throw new AppError("Docker no pudo conectar el proxy de salida.", 502, "provider_uncertain");
    }
  }

  async create(input: CreateAction): Promise<Instance> {
    const id = sandboxId(input.requestId);
    const egress = input.egress ?? [];
    const labels = { "harbor.managed": "true", "harbor.id": input.requestId, "harbor.egress": egress.join(",") };
    if ((await this.call("GET", `/images/${IMAGE}/json`, undefined, [404])).status === 404) {
      throw new AppError("Falta la imagen del sandbox. Ejecuta npm run sandbox:image.", 503, "image_missing");
    }
    await this.call("POST", "/volumes/create", { Name: `${id}-home`, Labels: labels });
    if (egress.length) await this.createEgress(id, labels, egress);
    const proxy = "http://egress:3128";
    await this.createContainer(id, {
      Image: IMAGE, User: "1000:1000", Hostname: "sandbox", Labels: labels,
      Env: egress.length ? [
        `HTTPS_PROXY=${proxy}`, `https_proxy=${proxy}`, `HTTP_PROXY=${proxy}`, `http_proxy=${proxy}`,
        "NO_PROXY=localhost,127.0.0.1", "no_proxy=localhost,127.0.0.1", "NODE_USE_ENV_PROXY=1", "NODE_OPTIONS=--disable-warning=UNDICI-EHPA",
      ] : [],
      HostConfig: {
        ...this.hardened(dockerResources.memory * 1024, 256),
        NanoCpus: dockerResources.cpu * 1e9, NetworkMode: egress.length ? `${id}-net` : "none",
        Tmpfs: { "/tmp": "rw,nosuid,nodev,size=256m,mode=1777" },
        Mounts: [{ Type: "volume", Source: `${id}-home`, Target: "/home/agent" }],
        LogConfig: { Type: "none" }, Runtime: this.runtime,
      },
    });
    return this.lifecycle(id, "start");
  }

  private async state(id: string): Promise<ContainerState> {
    const reply = await this.call("GET", `/containers/${id}/json`);
    const state = JSON.parse(reply.body.toString()) as ContainerState;
    if (state.Config.Labels?.["harbor.managed"] !== "true") throw new AppError("El contenedor no pertenece a Harbor.", 409, "foreign_container");
    return state;
  }

  async inspect(id: string): Promise<Instance> {
    let State: ContainerState["State"];
    try {
      ({ State } = await this.state(id));
    } catch (error) {
      // The volume may outlive a pruned container, so do not report the sandbox as deleted.
      if (error instanceof AppError && error.code === "provider_http_404") return { id, status: "failed" };
      throw error;
    }
    const statuses: Record<string, Instance["status"]> = {
      running: "running", restarting: "restarting", removing: "deleting", created: "stopped", exited: "stopped", paused: "stopped",
    };
    return { id, status: statuses[State.Status] ?? "failed" };
  }

  async lifecycle(id: string, action: "start" | "stop" | "delete"): Promise<Instance> {
    if (action === "delete") {
      await this.call("DELETE", `/containers/${id}?force=true`, undefined, [404]);
      await this.call("DELETE", `/containers/${id}-egress?force=true`, undefined, [404]);
      await this.call("DELETE", `/networks/${id}-net`, undefined, [404]);
      await this.call("DELETE", `/volumes/${id}-home`, undefined, [404]);
      return { id, status: "deleted" };
    }
    const { Config } = await this.state(id);
    const filtered = Boolean(Config.Labels?.["harbor.egress"]);
    if (action === "start") {
      if (filtered) await this.call("POST", `/containers/${id}-egress/start`);
      await this.call("POST", `/containers/${id}/start`);
    } else {
      await this.call("POST", `/containers/${id}/stop?t=5`);
      if (filtered) await this.call("POST", `/containers/${id}-egress/stop?t=2`);
    }
    return this.inspect(id);
  }

  async exec(id: string, command: string): Promise<ExecResult> {
    const created = await this.call("POST", `/containers/${id}/exec`, {
      AttachStdout: true, AttachStderr: true, User: "1000:1000", WorkingDir: "/home/agent/workspace",
      Cmd: ["timeout", "--signal=TERM", "--kill-after=5s", "120s", "sh", "-c", command],
    });
    const { Id } = JSON.parse(created.body.toString()) as { Id: string };
    const frames = new FrameReader();
    let interrupted = false;
    try {
      const reply = await this.send("POST", `/exec/${Id}/start`, { Detach: false, Tty: false }, (chunk) => frames.push(chunk), EXEC_TIMEOUT_MS);
      if (reply.status >= 300) throw new AppError(`Docker rechazo el comando (HTTP ${reply.status}).`, 502, "provider_uncertain");
    } catch (error) {
      if (error instanceof AppError) throw error;
      // A detached child can hold the stream open after the command itself has exited.
      interrupted = true;
    }
    const result = JSON.parse((await this.call("GET", `/exec/${Id}/json`)).body.toString()) as { Running: boolean; ExitCode: number | null };
    if (result.Running || result.ExitCode === null) throw new AppError("El comando sigue activo o sin confirmar. Deten el sandbox para interrumpirlo.", 502, "provider_uncertain");
    return { exit_code: result.ExitCode, stdout: frames.text(1), stderr: frames.text(2), truncated: frames.truncated || interrupted };
  }

  async preview(): Promise<string> {
    throw new AppError("El runtime Docker no expone puertos ni terminal web.", 409, "preview_unsupported");
  }

  async egress(id: string): Promise<EgressEvent[]> {
    const { Config } = await this.state(id);
    if (!Config.Labels?.["harbor.egress"]) return [];
    const reply = await this.call("GET", `/containers/${id}-egress/logs?stdout=true&tail=100`);
    const frames = new FrameReader(1024 ** 2);
    frames.push(reply.body);
    return frames.text(1).split("\n").filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line) as EgressEvent]; } catch { return []; }
    }).reverse();
  }
}
