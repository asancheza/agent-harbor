import { cp, mkdir, writeFile } from "node:fs/promises";

await mkdir("dist-pages", { recursive: true });
await cp("static-site", "dist-pages", { recursive: true });
await writeFile("dist-pages/.nojekyll", "");
console.log("Static site ready in dist-pages/. No backend or secrets included.");
