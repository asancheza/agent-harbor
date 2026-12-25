import http from "node:http";
import net from "node:net";
import { lookup } from "node:dns/promises";
import { pathToFileURL } from "node:url";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blocked.addSubnet(address, prefix, "ipv4");

export function publicAddress(address) {
  return net.isIPv4(address) && !blocked.check(address, "ipv4");
}

export function parseTarget(authority) {
  const match = /^([a-z0-9.-]{1,253}):(\d{1,5})$/i.exec(authority ?? "");
  return match ? { host: match[1].toLowerCase(), port: Number(match[2]) } : null;
}

function record(decision, host, port, reason) {
  console.log(JSON.stringify({ time: new Date().toISOString(), decision, host, port, reason }));
}

/**
 * @param {Set<string>} allowed
 * @param {{ resolve?: (host: string, options: { family: 4 }) => Promise<{ address: string }>, connect?: (options: net.NetConnectOpts) => net.Socket }} [options]
 */
export function createProxy(allowed, { resolve = lookup, connect = net.connect } = {}) {
  const server = http.createServer((request, response) => {
    let host = "";
    try { host = new URL(request.url ?? "").hostname; } catch { /* Not an absolute proxy URL. */ }
    record("deny", host.slice(0, 253), 80, "https_only");
    response.writeHead(403, { Connection: "close" }).end("Harbor: solo se permite HTTPS mediante CONNECT.\n");
  });
  server.maxConnections = 64;
  server.on("connect", async (request, client, head) => {
    client.on("error", () => client.destroy());
    const target = parseTarget(request.url);
    const deny = (reason) => {
      record("deny", target?.host ?? "", target?.port ?? 0, reason);
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    };
    if (!target) return deny("invalid_target");
    if (!allowed.has(target.host)) return deny("host_not_allowed");
    if (target.port !== 443) return deny("port_not_allowed");
    let address;
    try {
      ({ address } = await resolve(target.host, { family: 4 }));
    } catch {
      return deny("dns_failed");
    }
    // Connect to the address that was checked: a second lookup would allow DNS rebinding.
    if (!publicAddress(address)) return deny("private_address");
    if (client.destroyed) return;
    const upstream = connect({ host: address, port: target.port });
    let connected = false;
    upstream.setTimeout(300_000, () => upstream.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    upstream.on("error", () => { if (!connected) deny("connect_failed"); else client.destroy(); });
    upstream.once("connect", () => {
      connected = true;
      record("allow", target.host, target.port, "allowlist");
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const allowed = new Set((process.env.HARBOR_EGRESS ?? "").split(",").filter(Boolean));
  const server = createProxy(allowed);
  server.listen(3128, "0.0.0.0");
  process.on("SIGTERM", () => process.exit(0));
}
