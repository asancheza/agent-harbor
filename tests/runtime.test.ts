import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { test } from "node:test";
import { createProxy, publicAddress } from "../runtime/egress-proxy.mjs";
import { createSchema } from "../src/lib/contracts";
import { FrameReader } from "../src/lib/docker-provider";

const base = { action: "create" as const, requestId: randomUUID(), name: "a", project: "b", template: "agent37-base" as const };
function frame(stream: number, text: string): Buffer {
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(Buffer.byteLength(text), 4);
  return Buffer.concat([header, Buffer.from(text)]);
}

test("egress policy accepts only exact hostnames and normalizes order", () => {
  assert.deepEqual(createSchema.parse({ ...base, egress: ["B.example.com", "a.example.com", "b.example.com"] }).egress, ["a.example.com", "b.example.com"]);
  for (const host of ["*.example.com", "https://example.com", "example.com:443", "127.0.0.1", "localhost", "a,b.com", "2130706433", "0x7f.1", "example.com."]) {
    assert.equal(createSchema.safeParse({ ...base, egress: [host] }).success, false, host);
  }
});

test("Docker frames survive arbitrary chunk boundaries and are capped per stream", () => {
  const bytes = Buffer.concat([frame(1, "hello "), frame(2, "error"), frame(1, "w\0rld!")]);
  const reader = new FrameReader(10);
  for (const byte of bytes) reader.push(Buffer.from([byte]));
  assert.equal(reader.text(1), "hello w\uFFFDrl");
  assert.equal(reader.text(2), "error");
  assert.equal(reader.truncated, true);
});

test("private, reserved and IPv6 addresses are never public", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.65.254", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    assert.equal(publicAddress(address), false, address);
  }
  assert.equal(publicAddress("1.1.1.1"), true);
});

test("an allowed name that resolves to a private address is refused without connecting", async () => {
  let connections = 0;
  const proxy = createProxy(new Set(["rebind.example.com"]), {
    resolve: async () => ({ address: "169.254.169.254", family: 4 }),
    connect: () => { connections++; throw new Error("must not connect"); },
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  try {
    const reply = await new Promise<string>((resolve, reject) => {
      const client = net.connect((proxy.address() as net.AddressInfo).port, "127.0.0.1", () => client.write("CONNECT rebind.example.com:443 HTTP/1.1\r\nHost: rebind.example.com\r\n\r\n"));
      let text = "";
      client.on("data", (chunk) => { text += chunk; }).on("end", () => resolve(text)).on("error", reject);
    });
    assert.match(reply, /^HTTP\/1\.1 403/);
    assert.equal(connections, 0);
  } finally {
    proxy.close();
  }
});
