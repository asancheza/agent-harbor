import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, schema } from "../src/lib/db";
import { act, dashboard } from "../src/lib/service";
import { AppError } from "../src/lib/errors";
import { type SandboxProvider } from "../src/lib/provider";
import { type CreateAction } from "../src/lib/contracts";
import { GET, POST } from "../src/app/api/control/route";
import { POST as login, DELETE as logout } from "../src/app/api/session/route";

test("PostgreSQL integration: persistence, quotas, recovery and HTTP access", { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.MAX_SANDBOXES = "1";
  process.env.ADMIN_PASSWORD = "integration-test-password";
  process.env.AUTH_SECRET = "integration-test-secret-not-for-deployment".repeat(2);
  process.env.APP_ORIGIN = "http://localhost:3000";
  process.env.CONTROL_API_KEY = "integration-test-control-key";
  const ids: string[] = [];
  const input = (): CreateAction => {
    const requestId = randomUUID();
    ids.push(requestId);
    return { action: "create", requestId, name: `test-${requestId.slice(0, 8)}`, project: "harbor-integration", template: "agent37-base" };
  };
  const adapter: SandboxProvider = {
    name: "agent37",
    async ready() { return true; },
    async egress() { return []; },
    async create(request) { return { id: request.requestId.replaceAll("-", "").slice(0, 10), status: "running" }; },
    async inspect(id) { return { id, status: "running" }; },
    async lifecycle(id, action) { return { id, status: action === "delete" ? "deleted" : action === "stop" ? "stopped" : "running" }; },
    async exec() { return { exit_code: 0, stdout: "hello\n", stderr: "", truncated: false }; },
    async preview() { return "https://ab12cd34ef-3000.agent37.app/?a37_token=test"; },
  };
  const cleanup = async () => {
    await db().query("DELETE FROM harbor_runs WHERE sandbox_id=ANY($1::uuid[])", [ids]);
    await db().query("DELETE FROM harbor_sandboxes WHERE id=ANY($1::uuid[])", [ids]);
  };
  t.afterEach(cleanup);
  try {
    await db().query(schema);
    const baseline = await db().query("SELECT 1 FROM harbor_sandboxes LIMIT 1");
    assert.equal(baseline.rowCount, 0, "Use an empty, dedicated test database.");

    await t.test("creation and completed command replay do not duplicate provider work", async () => {
      const create = input();
      let creates = 0;
      let executions = 0;
      const counted = { ...adapter, async create() { creates++; return adapter.create(create); }, async exec() { executions++; return adapter.exec("ab12cd34ef", "printf hello", randomUUID()); } };
      await act(create, counted);
      await act(create, counted);
      const run = { action: "exec" as const, id: create.requestId, requestId: randomUUID(), command: "printf hello" };
      await act(run, counted);
      const replay = await act(run, counted);
      assert.equal(creates, 1);
      assert.equal(executions, 1);
      assert.deepEqual(replay, (await dashboard()).runs[0]);
      assert.equal((await dashboard()).runs[0].stdout, "hello\n");
      await assert.rejects(act({ ...run, command: "different command" }, counted), (error: unknown) => error instanceof AppError && error.code === "idempotency_conflict");
      await cleanup();
    });

    await t.test("simultaneous creates respect the quota atomically; stop retains and delete releases it", async () => {
      const first = input();
      const second = input();
      const results = await Promise.allSettled([act(first, adapter), act(second, adapter)]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      const rejected = results.find((result) => result.status === "rejected");
      assert.ok(rejected?.status === "rejected" && rejected.reason instanceof AppError && rejected.reason.code === "quota_exceeded");
      const sandbox = (await dashboard()).sandboxes[0];
      await act({ action: "stop", id: sandbox.id }, adapter);
      await assert.rejects(act(input(), adapter), (error: unknown) => error instanceof AppError && error.code === "quota_exceeded");
      await act({ action: "start", id: sandbox.id }, adapter);
      await act({ action: "delete", id: sandbox.id }, adapter);
      assert.equal((await dashboard()).sandboxes.length, 0);
      await act(input(), adapter);
      await cleanup();
    });

    await t.test("an uncertain create keeps its reservation and recovers using the original key", async () => {
      const create = input();
      const keys: string[] = [];
      const recovering = { ...adapter, async create(request: CreateAction) {
        keys.push(request.requestId);
        if (keys.length === 1) throw new AppError("Outcome unknown", 502, "provider_uncertain");
        return adapter.create(request);
      } };
      await assert.rejects(act(create, recovering), AppError);
      assert.equal((await dashboard()).sandboxes[0].provider_id, null);
      await assert.rejects(act(input(), adapter), (error: unknown) => error instanceof AppError && error.code === "quota_exceeded");
      await act(create, recovering);
      assert.deepEqual(keys, [create.requestId, create.requestId]);
      assert.equal((await dashboard()).sandboxes.length, 1);
      await cleanup();
    });

    await t.test("unknown commands block new work until the operator stops the sandbox", async () => {
      const create = input();
      await act(create, adapter);
      const uncertain = { ...adapter, async exec() { throw new AppError("Outcome unknown", 502, "provider_uncertain"); } };
      await assert.rejects(act({ action: "exec", id: create.requestId, requestId: randomUUID(), command: "work" }, uncertain), AppError);
      assert.equal((await dashboard()).runs[0].status, "unknown");
      await assert.rejects(act({ action: "exec", id: create.requestId, requestId: randomUUID(), command: "new work" }, adapter), (error: unknown) => error instanceof AppError && error.code === "run_pending");
      await act({ action: "stop", id: create.requestId }, adapter);
      assert.equal((await dashboard()).runs[0].status, "interrupted");
      await act({ action: "start", id: create.requestId }, adapter);
      await act({ action: "exec", id: create.requestId, requestId: randomUUID(), command: "new work" }, adapter);
      assert.equal((await dashboard()).runs[0].status, "completed");
      await cleanup();
    });

    await t.test("same-sandbox operations serialize while output is capped and nonzero exits persist", async () => {
      const create = input();
      await act(create, adapter);
      let release!: () => void;
      let started!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const active = new Promise<void>((resolve) => { started = resolve; });
      const slow = { ...adapter, async exec() { started(); await gate; return { exit_code: 7, stdout: "x".repeat(70000), stderr: "failure", truncated: false }; } };
      const first = act({ action: "exec", id: create.requestId, requestId: randomUUID(), command: "work" }, slow);
      await active;
      try {
        await assert.rejects(act({ action: "stop", id: create.requestId }, adapter), (error: unknown) => error instanceof AppError && error.code === "busy");
      } finally { release(); }
      await first;
      const run = (await dashboard()).runs[0];
      assert.equal(run.exit_code, 7);
      assert.equal(run.status, "failed");
      assert.equal(run.stdout.length, 65536);
      assert.equal(run.truncated, true);
      await cleanup();
    });

    await t.test("missing remote resources reconcile; expired create keys cannot create duplicates", async () => {
      const create = input();
      await act(create, adapter);
      await act({ action: "inspect", id: create.requestId }, { ...adapter, async inspect() { throw new AppError("Missing", 404, "provider_http_404"); } });
      assert.equal((await dashboard()).sandboxes.length, 0);
      await cleanup();
      const stale = input();
      await assert.rejects(act(stale, { ...adapter, async create() { throw new AppError("Unknown", 502, "provider_uncertain"); } }), AppError);
      await db().query("UPDATE harbor_sandboxes SET created_at=now()-interval '24 hours' WHERE id=$1", [stale.requestId]);
      await assert.rejects(act(stale, adapter), (error: unknown) => error instanceof AppError && error.code === "create_expired");
      await cleanup();
    });

    await t.test("the stored provider and egress policy survive retries; pending Docker creates can be discarded", async () => {
      const create = { ...input(), egress: ["example.com"] };
      const removed: string[] = [];
      const docker: SandboxProvider = {
        ...adapter, name: "docker",
        async create() { throw new AppError("Outcome unknown", 502, "provider_uncertain"); },
        async lifecycle(id, action) { removed.push(`${action}:${id}`); return { id, status: "deleted" }; },
      };
      await assert.rejects(act(create, docker), AppError);
      const pending = (await dashboard()).sandboxes[0];
      assert.equal(pending.provider, "docker");
      assert.deepEqual(pending.egress, ["example.com"]);
      await assert.rejects(act({ ...create, egress: ["example.com", "github.com"] }, docker), (error: unknown) => error instanceof AppError && error.code === "idempotency_conflict");
      await act({ action: "delete", id: create.requestId }, docker);
      assert.deepEqual(removed, [`delete:harbor-${create.requestId}`]);
      assert.equal((await dashboard()).sandboxes.length, 0);
      await cleanup();
    });

    await t.test("requests a provider cannot fulfil do not consume quota", async () => {
      const unused = { ...adapter, async create() { throw new Error("must not be called"); } };
      await assert.rejects(act({ ...input(), egress: ["example.com"] }, unused), (error: unknown) => error instanceof AppError && error.code === "egress_unsupported");
      await assert.rejects(act({ ...input(), template: "agent37-codex" }, { ...unused, name: "docker" }), (error: unknown) => error instanceof AppError && error.code === "template_unsupported");
      assert.equal((await dashboard()).sandboxes.length, 0);
    });

    await t.test("HTTP login, cookie, logout, bearer access and origin enforcement use the real schema", async () => {
      const create = input();
      await act(create, adapter);
      const url = "http://localhost:3000/api/control";
      const publicResponse = await GET(new Request(url));
      assert.deepEqual((await publicResponse.json()).sandboxes, []);
      assert.equal((await POST(new Request(url, { method: "POST", body: "{}" }))).status, 401);
      const auth = await login(new Request("http://localhost:3000/api/session", {
        method: "POST", headers: { origin: "http://localhost:3000" },
        body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
      }));
      assert.equal(auth.status, 200);
      const cookie = auth.headers.get("set-cookie")!;
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      const privateResponse = await GET(new Request(url, { headers: { cookie } }));
      assert.equal((await privateResponse.json()).sandboxes.length, 1);
      assert.equal((await POST(new Request(url, { method: "POST", headers: { cookie }, body: "{}" }))).status, 403);
      const apiResponse = await GET(new Request(url, { headers: { authorization: `Bearer ${process.env.CONTROL_API_KEY}` } }));
      assert.equal((await apiResponse.json()).sandboxes.length, 1);
      const signedOut = await logout(new Request("http://localhost:3000/api/session", { method: "DELETE", headers: { origin: "http://localhost:3000" } }));
      assert.match(signedOut.headers.get("set-cookie")!, /Max-Age=0/);
      await cleanup();
    });

    await t.test("login throttling is persistent and cannot be bypassed by spoofing IP headers", async () => {
      for (let i = 0; i < 5; i++) {
        const response = await login(new Request("http://localhost:3000/api/session", { method: "POST", headers: { origin: "http://localhost:3000", "x-forwarded-for": `192.0.2.${i}` }, body: '{"password":"wrong"}' }));
        assert.equal(response.status, 401);
      }
      const blocked = await login(new Request("http://localhost:3000/api/session", { method: "POST", headers: { origin: "http://localhost:3000", "x-forwarded-for": "192.0.2.99" }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) }));
      assert.equal(blocked.status, 429);
      await db().query("DELETE FROM harbor_login_attempts WHERE identity='operator'");
    });
  } finally {
    await cleanup();
    await db().end();
  }
});
