import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".json": "application/json",
};

function parseArgs(argv) {
  const out = { concurrency: 3 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") out.config = argv[++i];
    else if (a === "--assets-dir") out.assetsDir = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--concurrency") out.concurrency = Math.max(1, parseInt(argv[++i], 10) || 3);
  }
  if (!out.config || !out.assetsDir || !out.out) {
    throw new Error("Usage: node render.mjs --config <json> --assets-dir <dir> --out <mp4> [--concurrency 3]");
  }
  return out;
}

function startAssetServer(assetsDir) {
  const root = path.resolve(assetsDir);
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, "");
    const target = path.resolve(root, urlPath);
    if (!target.startsWith(root) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const stat = fs.statSync(target);
    const total = stat.size;
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME[ext] || "application/octet-stream";

    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
      "Accept-Ranges": "bytes",
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=3600",
    };

    if (req.method === "OPTIONS") {
      res.writeHead(204, headers);
      res.end();
      return;
    }

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!m) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const start = parseInt(m[1], 10);
      const end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
      if (start >= total || end < start) {
        res.writeHead(416, { ...headers, "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...headers,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": end - start + 1,
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(target, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, { ...headers, "Content-Length": total });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(target).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function ensureBundle() {
  const buildDir = path.join(__dirname, "build");
  if (fs.existsSync(path.join(buildDir, "index.html"))) {
    return buildDir;
  }
  const entryPoint = path.join(__dirname, "src", "index.ts");
  return bundle({ entryPoint, outDir: buildDir });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = JSON.parse(fs.readFileSync(args.config, "utf-8"));
  const { server, baseUrl } = await startAssetServer(args.assetsDir);

  try {
    const serveUrl = await ensureBundle();
    const inputProps = { config, assetBaseUrl: baseUrl };

    const composition = await selectComposition({
      serveUrl,
      id: "FestivalEdit",
      inputProps,
      chromiumOptions: { gl: "angle" },
    });

    let lastEmitted = -1;
    await renderMedia({
      composition,
      serveUrl,
      codec: "h264",
      outputLocation: path.resolve(args.out),
      inputProps,
      imageFormat: "jpeg",
      jpegQuality: 92,
      pixelFormat: "yuv420p",
      hardwareAcceleration: "if-possible",
      chromiumOptions: { gl: "angle" },
      concurrency: args.concurrency,
      onProgress: ({ progress }) => {
        if (progress - lastEmitted >= 0.02 || progress >= 1) {
          lastEmitted = progress;
          process.stdout.write(`${JSON.stringify({ type: "progress", progress: Number(progress.toFixed(4)) })}\n`);
        }
      },
    });
    process.stdout.write(`${JSON.stringify({ type: "done", out: path.resolve(args.out) })}\n`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

main().catch((err) => {
  console.error(err?.stack || String(err));
  process.exit(1);
});
