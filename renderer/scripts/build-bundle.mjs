import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const entryPoint = path.join(root, "src", "index.ts");
const outDir = path.join(root, "build");

console.log(`Bundling Remotion composition from ${entryPoint} -> ${outDir}`);
await bundle({
  entryPoint,
  outDir,
});
console.log("Remotion bundle ready.");
