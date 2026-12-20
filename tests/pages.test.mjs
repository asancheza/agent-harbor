import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access, readdir } from "node:fs/promises";

const html = await readFile("static-site/index.html", "utf8");

test("all relative assets and local anchors resolve under a repository Pages path", async () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (href.startsWith("#")) {
      assert.ok(ids.has(href.slice(1)), `Missing anchor ${href}`);
    } else if (!href.startsWith("https://") && href !== "./") {
      assert.ok(href.startsWith("./"), `Root-relative asset breaks repository Pages: ${href}`);
      await access(`static-site/${href.slice(2)}`);
    }
  }
});

test("static page does not call the backend, load third-party assets or expose credentials", async () => {
  const script = await readFile("static-site/site.js", "utf8");
  const files = await readdir("static-site");
  assert.deepEqual(files.sort(), ["index.html", "mark.svg", "site.js", "styles.css"]);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket)\s*\(/);
  assert.doesNotMatch(html, /(?:src|href)="https?:\/\/[^"]+"[^>]*(?:rel="stylesheet"|<script)/);
  assert.doesNotMatch(html, /(?:src)="https?:\/\//);
  assert.doesNotMatch(html + script, /sk_live_[a-zA-Z0-9]+|ghp_[a-zA-Z0-9]+/);
  assert.match(html, /VISTA ILUSTRATIVA/);
  assert.match(html, /no se incluyen secretos/i);
  assert.match(html, /https:\/\/github.com\/asancheza\/agent-harbor/);
});

test("copy interaction provides a visible error fallback and accessible status", async () => {
  const script = await readFile("static-site/site.js", "utf8");
  assert.match(html, /id="copy-status"[^>]*role="status"/);
  assert.match(script, /navigator\.clipboard\.writeText/);
  assert.match(script, /No se pudo copiar/);
  assert.match(script, /selectNodeContents/);
});
