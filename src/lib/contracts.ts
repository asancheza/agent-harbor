import { z } from "zod";

export const templates = [
  { id: "agent37-base", name: "Linux", detail: "Node, Python, git y terminal", mark: ">_" },
  { id: "agent37-claude-code", name: "Claude Code", detail: "Configura tu cuenta en la terminal", mark: "C" },
  { id: "agent37-codex", name: "Codex", detail: "Configura tu cuenta en la terminal", mark: "O" },
] as const;

export const templateSchema = z.enum(["agent37-base", "agent37-claude-code", "agent37-codex"]);
const hostSchema = z.string().trim().toLowerCase().max(253).regex(
  /^(?=.*[a-z])([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/,
  "Usa dominios exactos, sin protocolo, puerto, IP ni comodines.",
);
export const createSchema = z.object({
  action: z.literal("create"),
  requestId: z.uuid(),
  name: z.string().trim().min(1).max(60),
  project: z.string().trim().min(1).max(60),
  template: templateSchema,
  egress: z.array(hostSchema).max(20).transform((hosts) => [...new Set(hosts)].sort()).optional(),
}).strict();
const instanceId = z.uuid();
const pathSchema = z.string().min(1).max(240).refine(
  (value) => !value.startsWith("/") && value.split("/").every(
    (segment) => segment.length > 0 && segment !== "." && segment !== ".." && !segment.includes("\0"),
  ),
  "Usa una ruta relativa dentro del workspace, sin segmentos . o ..",
);
export const actionSchema = z.discriminatedUnion("action", [
  createSchema,
  z.object({ action: z.enum(["start", "stop", "delete", "inspect", "egress"]), id: instanceId }).strict(),
  z.object({
    action: z.literal("exec"), id: instanceId, requestId: z.uuid(),
    command: z.string().trim().min(1).max(8192).refine((value) => !value.includes("\0")),
  }).strict(),
  z.object({
    action: z.literal("preview"), id: instanceId,
    port: z.number().int().min(1).max(65535).refine((value) => ![22022, 22023].includes(value)),
  }).strict(),
  z.object({ action: z.literal("read"), id: instanceId, path: pathSchema }).strict(),
  z.object({
    action: z.literal("write"), id: instanceId, path: pathSchema,
    content: z.string().refine((value) => Buffer.byteLength(value, "utf8") <= 65536, "Maximo 64 KiB"),
  }).strict(),
]);
export type Action = z.infer<typeof actionSchema>;
export type CreateAction = z.infer<typeof createSchema>;

export type ProviderName = "agent37" | "docker";
export type EgressEvent = { time: string; decision: "allow" | "deny"; host: string; port: number; reason: string };
export type Sandbox = {
  id: string;
  provider: ProviderName;
  egress: string[];
  provider_id: string | null;
  name: string;
  project: string;
  template: string;
  status: string;
  created_at: string;
  updated_at: string;
  error: string | null;
};
export type Run = {
  id: string;
  sandbox_id: string;
  command: string;
  status: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  truncated: boolean;
  duration_ms: number | null;
  created_at: string;
};
export type DashboardData = {
  configured: boolean;
  authenticated: boolean;
  missing: string[];
  provider: ProviderName;
  providerReady: boolean;
  sandboxes: Sandbox[];
  runs: Run[];
  limit: number;
};
