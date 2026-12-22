import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { zipSync } from "fflate";

const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "generated", "hosted");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const [name, entry] of [
  ["api", "src/hosted/api-handler.ts"],
  ["worker", "src/hosted/worker-handler.ts"],
]) {
  const result = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["@aws-sdk/*"],
    write: false,
    logLevel: "silent",
  });
  const code = result.outputFiles[0]?.contents;
  if (code === undefined) throw new Error(`No bundle generated for ${name}`);
  const zip = zipSync({
    "index.js": [code, { mtime: new Date(1980, 0, 1) }],
  }, { level: 9 });
  await writeFile(resolve(output, `${name}.zip`), zip);
}

const template = await readFile(
  resolve(root, "infrastructure", "hosted-mvp.yaml"),
  "utf8",
);
await writeFile(resolve(output, "hosted-mvp.yaml"), template, "utf8");
console.log(`Hosted packages written to ${output}`);
