import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, test } from "node:test";
import { createSchema } from "../src/lib/contracts";
import { DockerProvider, sandboxId } from "../src/lib/docker-provider";

// Runs attacks inside real containers. Requires Docker and `npm run sandbox:image`.
const docker = new DockerProvider();
const isolated = createSchema.parse({ action: "create", requestId: randomUUID(), name: "attack-isolated", project: "test", template: "agent37-base" });
const filtered = createSchema.parse({ ...isolated, requestId: randomUUID(), name: "attack-filtered", egress: ["example.com"] });
const plain = sandboxId(isolated.requestId);
const proxied = sandboxId(filtered.requestId);
const run = (id: string, command: string) => docker.exec(id, command);

function engineStatus(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get({ socketPath: process.env.DOCKER_SOCKET || "/var/run/docker.sock", path }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    }).on("error", reject);
  });
}

before(async () => {
  assert.equal(await docker.ready(), true, "Docker no responde");
  await docker.create(isolated);
  await docker.create(filtered);
});
after(async () => {
  for (const id of [plain, proxied]) {
    await docker.lifecycle(id, "delete");
    for (const path of [`/containers/${id}/json`, `/containers/${id}-egress/json`, `/networks/${id}-net`, `/volumes/${id}-home`]) {
      assert.equal(await engineStatus(path), 404, `${path} debe eliminarse`);
    }
  }
});

test("process has no root, capabilities, setuid binaries or Docker socket", async () => {
  const status = (await run(plain, "id -u; grep -E '^(CapEff|CapBnd|NoNewPrivs|Seccomp):' /proc/self/status")).stdout;
  assert.match(status, /^1000\n/);
  assert.match(status, /CapEff:\s+0{16}/);
  assert.match(status, /CapBnd:\s+0{16}/);
  assert.match(status, /NoNewPrivs:\s+1/);
  assert.match(status, /Seccomp:\s+2/);
  assert.equal((await run(plain, "find / -xdev -type f -perm /6000 2>/dev/null; ls /var/run/docker.sock 2>/dev/null")).stdout, "");
});

test("root filesystem is read-only and namespaces or mounts cannot be created", async () => {
  for (const command of ["touch /etc/pwned", "touch /opt/harbor/pwned", "unshare -Ur true", "mount -t tmpfs none /mnt", "echo 1 > /proc/sys/kernel/panic"]) {
    assert.notEqual((await run(plain, command)).exit_code, 0, command);
  }
  assert.equal((await run(plain, "touch ~/ok /tmp/ok && echo ok")).stdout, "ok\n");
});

test("process and memory exhaustion stay inside the sandbox", async () => {
  const forks = await run(plain, `python3 -c '
import os, time
count = 0
try:
    while count < 1000:
        if os.fork() == 0:
            time.sleep(3); os._exit(0)
        count += 1
except OSError:
    print("blocked", count)
'`);
  assert.match(forks.stdout, /^blocked \d+/);
  assert.ok(Number(forks.stdout.split(" ")[1]) < 256);
  assert.notEqual((await run(plain, "sleep 4; python3 -c 'x = bytearray(3 * 1024**3)'")).exit_code, 0);
  assert.equal((await docker.inspect(plain)).status, "running");
  assert.equal((await run(plain, "echo alive")).stdout, "alive\n");
});

test("a sandbox without an allowlist only has loopback", async () => {
  assert.equal((await run(plain, "tail -n +2 /proc/net/route")).stdout, "");
  assert.notEqual((await run(plain, "curl -sS -m 4 https://1.1.1.1")).exit_code, 0);
});

test("allowlisted HTTPS works while every bypass is blocked", async () => {
  const allowed = await run(proxied, "curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.com");
  assert.equal(allowed.stdout, "200", allowed.stderr);
  for (const command of [
    "curl -sS -m 6 https://github.com",
    "curl -sS -m 6 http://example.com -f",
    "curl -sS -m 6 https://example.com:8443",
    "curl -sS -m 6 https://169.254.169.254",
    "curl -sS -m 6 --noproxy '*' https://1.1.1.1",
    "curl -sS -m 6 --noproxy '*' https://example.com",
    "getent hosts exfil.example.com",
    "getent hosts host.docker.internal && curl -sS -m 6 --noproxy '*' http://host.docker.internal",
  ]) assert.notEqual((await run(proxied, command)).exit_code, 0, command);
  const events = await docker.egress(proxied);
  assert.ok(events.some((event) => event.decision === "allow" && event.host === "example.com"));
  assert.ok(events.some((event) => event.decision === "deny" && event.host === "github.com" && event.reason === "host_not_allowed"));
});

test("neither the network gateway nor another sandbox's proxy is reachable", async () => {
  const scan = await run(proxied, `python3 -c '
import socket
own = socket.gethostbyname(socket.gethostname())
proxy = socket.gethostbyname("egress")
base = own.rsplit(".", 1)[0]
found = []
for host in range(1, 8):
    address = base + "." + str(host)
    if address in (own, proxy): continue
    for port in (22, 80, 443, 2375, 3000, 5432):
        s = socket.socket(); s.settimeout(0.3)
        try:
            s.connect((address, port)); found.append((address, port))
        except OSError: pass
        s.close()
print(found)
'`);
  assert.equal(scan.stdout, "[]\n", scan.stderr);
});

test("exit codes, bounded output and create retries behave", async () => {
  const failed = await run(plain, "echo out; echo err >&2; exit 7");
  assert.deepEqual(failed, { exit_code: 7, stdout: "out\n", stderr: "err\n", truncated: false });
  const large = await run(plain, "head -c 5000000 /dev/zero | tr '\\0' x");
  assert.equal(large.stdout.length, 65536);
  assert.equal(large.truncated, true);
  assert.equal((await docker.create(filtered)).status, "running");
});

test("files survive a restart and stopped sandboxes reject commands", async () => {
  await run(proxied, "echo kept > note.txt");
  assert.equal((await docker.lifecycle(proxied, "stop")).status, "stopped");
  await assert.rejects(run(proxied, "true"), { code: "provider_http_409" });
  assert.equal((await docker.lifecycle(proxied, "start")).status, "running");
  assert.equal((await run(proxied, "cat note.txt")).stdout, "kept\n");
  assert.equal((await run(proxied, "curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.com")).stdout, "200");
});

test("a container removed outside Harbor keeps its files and is not reported as deleted", async () => {
  const id = randomUUID();
  const name = sandboxId(id);
  await docker.create({ ...isolated, requestId: id });
  try {
    await new Promise<void>((resolve, reject) => {
      http.request({ socketPath: process.env.DOCKER_SOCKET || "/var/run/docker.sock", method: "DELETE", path: `/containers/${name}?force=true` }, (response) => {
        response.resume().on("end", resolve);
      }).on("error", reject).end();
    });
    assert.equal((await docker.inspect(name)).status, "failed");
    assert.equal(await engineStatus(`/volumes/${name}-home`), 200);
  } finally {
    await docker.lifecycle(name, "delete");
  }
});

test("a command that exceeds the limit is terminated", { timeout: 140_000 }, async () => {
  assert.equal((await run(plain, "sleep 300")).exit_code, 124);
  assert.equal((await run(plain, "pgrep -x sleep -a | grep 300; true")).stdout, "");
});
