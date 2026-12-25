import { Pool, type PoolClient } from "pg";
import { AppError } from "./errors";

const globalDb = globalThis as typeof globalThis & { harborPool?: Pool };
export function db(): Pool {
  if (!process.env.DATABASE_URL) throw new AppError("Configura DATABASE_URL.", 503, "setup_required");
  if (!globalDb.harborPool) {
    globalDb.harborPool = new Pool({
      connectionString: process.env.DATABASE_URL, max: 5,
      idleTimeoutMillis: 10_000, connectionTimeoutMillis: 5_000,
    });
    globalDb.harborPool.on("error", () => console.error("Harbor PostgreSQL connection failed"));
  }
  return globalDb.harborPool;
}

export const schema = `
CREATE TABLE IF NOT EXISTS harbor_sandboxes (
  id uuid PRIMARY KEY,
  provider_id text UNIQUE,
  name text NOT NULL,
  project text NOT NULL,
  template text NOT NULL,
  status text NOT NULL DEFAULT 'provisioning',
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE harbor_sandboxes ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'agent37';
ALTER TABLE harbor_sandboxes ADD COLUMN IF NOT EXISTS egress text[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS harbor_runs (
  id uuid PRIMARY KEY,
  sandbox_id uuid NOT NULL REFERENCES harbor_sandboxes(id),
  command text NOT NULL,
  status text NOT NULL DEFAULT 'running',
  stdout text NOT NULL DEFAULT '',
  stderr text NOT NULL DEFAULT '',
  exit_code integer,
  truncated boolean NOT NULL DEFAULT false,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS harbor_runs_recent ON harbor_runs(created_at DESC);
CREATE INDEX IF NOT EXISTS harbor_runs_active ON harbor_runs(sandbox_id) WHERE status IN ('running','unknown');
CREATE TABLE IF NOT EXISTS harbor_login_attempts (
  identity text PRIMARY KEY,
  failures integer NOT NULL,
  retry_at timestamptz NOT NULL
);
`;

export async function withLock<T>(key: string, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  let locked = false;
  try {
    const result = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked", [key]);
    locked = result.rows[0].locked;
    if (!locked) throw new AppError("Ya hay una operacion en curso para este sandbox.", 409, "busy");
    return await operation(client);
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [key]);
      } catch {
        client.release(true);
        throw new AppError("Conexion perdida al cerrar la operacion; consulta su estado.", 503, "database_uncertain");
      }
    }
    client.release();
  }
}

export function sandboxLimit(): number {
  const value = Number(process.env.MAX_SANDBOXES ?? 3);
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new AppError("MAX_SANDBOXES debe estar entre 1 y 100.", 503, "setup_required");
  return value;
}
