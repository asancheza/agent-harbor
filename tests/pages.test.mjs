import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access, readdir } from "node:fs/promises";

const html = await readFile("static-site/index.html", "utf8");
function assetPath(relative) {
  if (relative === "theme.css") return "src/styles/theme.css";
  if (relative.startsWith("design/")) return `public/${relative}`;
  return `static-site/${relative}`;
}

test("all relative assets and local anchors resolve under a repository Pages path", async () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (href.startsWith("#")) {
      assert.ok(ids.has(href.slice(1)), `Missing anchor ${href}`);
    } else if (!href.startsWith("https://") && href !== "./") {
      assert.ok(href.startsWith("./"), `Root-relative asset breaks repository Pages: ${href}`);
      await access(assetPath(href.slice(2)));
    }
  }
});

test("static page does not call the backend, load third-party assets or expose credentials", async () => {
  const script = await readFile("static-site/site.js", "utf8");
  const files = await readdir("static-site");
  assert.deepEqual(files.sort(), ["index.html", "pricing.mjs", "site.js", "styles.css"]);
  const theme = await readFile("public/design/theme-init.js", "utf8");
  assert.doesNotMatch(theme, /\b(fetch|XMLHttpRequest|WebSocket)\s*\(/);
  assert.doesNotMatch(script, /\b(fetch|XMLHttpRequest|WebSocket)\s*\(/);
  assert.doesNotMatch(html, /(?:src|href)="https?:\/\/[^"]+"[^>]*(?:rel="stylesheet"|<script)/);
  assert.doesNotMatch(html, /(?:src)="https?:\/\//);
  assert.doesNotMatch(html + script, /sk_live_[a-zA-Z0-9]+|ghp_[a-zA-Z0-9]+/);
  assert.match(html, /VISTA ILUSTRATIVA/);
  assert.match(html, /no se incluyen secretos/i);
  assert.match(html, /https:\/\/github.com\/asancheza\/agent-harbor/);
});

test("self-hosted fonts, shared palette and theme controls resolve without external requests", async () => {
  const css = await readFile("static-site/styles.css", "utf8");
  for (const [, path] of css.matchAll(/url\("([^"]+)"\)/g)) {
    assert.ok(path.startsWith("./"));
    await access(assetPath(path.slice(2)));
  }
  await access("public/design/Inter-LICENSE.txt");
  assert.match(html, /data-theme-toggle/);
  assert.match(html, /aria-label="Cambiar a tema claro"/);
  assert.match(html, /href="\.\/theme\.css"/);
  assert.match(html, /data-theme="dark"/);
});

test("copy interaction provides a visible error fallback and accessible status", async () => {
  const script = await readFile("static-site/site.js", "utf8");
  assert.match(html, /id="copy-status"[^>]*role="status"/);
  assert.match(script, /navigator\.clipboard\.writeText/);
  assert.match(script, /No se pudo copiar/);
  assert.match(script, /selectNodeContents/);
});
