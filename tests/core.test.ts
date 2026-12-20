import test from "node:test";
import assert from "node:assert/strict";
import { Agent37Provider, fileCommand, shellQuote } from "../src/lib/provider";
import { actionSchema } from "../src/lib/contracts";
import { authenticated, requireAccess, sessionToken, validSession } from "../src/lib/auth";
import { AppError } from "../src/lib/errors";

const id = "773118e6-df7b-42cc-873a-a4bc887d3b40";
const instance = { id: "ab12cd34ef", status: "running" };
const input = { action: "create" as const, requestId: id, name: "test", project: "test", template: "agent37-base" as const };

test("create uses provider idempotency and efficient defaults without managed model spend", async () => {
  const adapter = new Agent37Provider("test-only", async (url, options) => {
    assert.equal(url, "https://api.agent37.com/v1/instances");
    const headers = new Headers(options?.headers);
    assert.equal(headers.get("Authorization"), "Bearer test-only");
    assert.equal(headers.get("Idempotency-Key"), id);
    const body = JSON.parse(String(options?.body));
    assert.deepEqual(body.resources, { cpu: 2, memory: 4, disk: 4 });
    assert.equal(body.auto_sleep, true);
    assert.equal(body.idle_timeout_seconds, 300);
    assert.deepEqual(body.budget, { monthly_cap_micros: 0, credit_micros: 0 });
    return Response.json(instance);
  });
  assert.deepEqual(await adapter.create(input), instance);
});

test("exec is bounded, quoted, named, and preserves nonzero exits", async () => {
  const adapter = new Agent37Provider("test-only", async (url, options) => {
    assert.equal(url, "https://sandbox.agent37.app/v1/instances/ab12cd34ef/exec");
    assert.equal(new Headers(options?.headers).get("X-Agent37-Key"), "test-only");
    const body = JSON.parse(String(options?.body));
    assert.equal(body.name, id);
    assert.equal(body.command, "timeout --signal=TERM --kill-after=5s 120s sh -c 'printf '\\''hello'\\''; exit 7'");
    return Response.json({ exit_code: 7, stdout: "hello", stderr: "", truncated: false });
  });
  assert.equal((await adapter.exec(instance.id, "printf 'hello'; exit 7", id)).exit_code, 7);
});

test("network uncertainty, malformed responses and unexpected preview hosts fail explicitly", async () => {
  const uncertain = new Agent37Provider("test-only", async () => { throw new TypeError("network"); });
  await assert.rejects(uncertain.create(input), (error: unknown) => error instanceof AppError && error.code === "provider_uncertain");
  const malformed = new Agent37Provider("test-only", async () => Response.json({ id: "other", status: "ok" }));
  await assert.rejects(malformed.create(input), AppError);
  const badUrl = new Agent37Provider("test-only", async () => Response.json({ url: "https://example.com/?token=bad" }));
  await assert.rejects(badUrl.preview(instance.id, 3000), AppError);
  const validUrl = `https://${instance.id}-3000.agent37.app/?a37_token=test`;
  const valid = new Agent37Provider("test-only", async () => Response.json({ url: validUrl }));
  assert.equal(await valid.preview(instance.id, 3000), validUrl);
});

test("delete accepts missing instances, while inspect surfaces missing resources", async () => {
  const adapter = new Agent37Provider("test-only", async () => new Response("", { status: 404 }));
  assert.deepEqual(await adapter.lifecycle(instance.id, "delete"), { id: instance.id, status: "deleted" });
  await assert.rejects(adapter.inspect(instance.id), (error: unknown) => error instanceof AppError && error.code === "provider_http_404");
});

test("write validation rejects traversal and oversized files; payload does not interpolate file contents", () => {
  const base = { action: "write", id, content: "hello" };
  for (const path of ["../x", "/etc/passwd", "x/../y", "x//y", "."]) {
    assert.equal(actionSchema.safeParse({ ...base, path }).success, false);
  }
  assert.equal(actionSchema.safeParse({ ...base, path: "notes/a.txt", content: "é".repeat(40000) }).success, false);
  assert.equal(actionSchema.safeParse({ ...base, path: "notes/a.txt" }).success, true);
  const command = fileCommand("notes/a.txt", "'; touch /tmp/never; #");
  assert.ok(command.includes("is_relative_to(root)"));
  assert.ok(!command.includes("touch /tmp/never"));
  assert.equal(shellQuote("a'b"), "'a'\\''b'");
});

test("signed sessions expire, tampering fails, mutations require origin, and API keys are distinct", () => {
  const previous = { ...process.env };
  Object.assign(process.env, {
    DATABASE_URL: "postgresql://test", AUTH_SECRET: "test-only-secret-not-for-deployment".repeat(2),
    ADMIN_PASSWORD: "test-only-password", APP_ORIGIN: "http://localhost:3000", CONTROL_API_KEY: "test-only-api-key",
  });
  try {
    const now = Date.now();
    const token = sessionToken(now);
    assert.ok(validSession(token, now));
    assert.ok(!validSession(`${token}tampered`, now));
    assert.ok(!validSession(token, now + 8 * 60 * 60 * 1000));
    const session = new Request("http://localhost:3000/api/control", { headers: { cookie: `harbor_session=${token}` } });
    assert.ok(authenticated(session));
    assert.throws(() => requireAccess(session, true), AppError);
    assert.doesNotThrow(() => requireAccess(new Request(session, { headers: { cookie: `harbor_session=${token}`, origin: "http://localhost:3000" } }), true));
    assert.ok(!authenticated(new Request(session.url, { headers: { authorization: "Bearer test-only-password" } })));
    assert.doesNotThrow(() => requireAccess(new Request(session.url, { headers: { authorization: "Bearer test-only-api-key" } }), true));
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});
