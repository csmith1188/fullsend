// Serve Full Send's isomorphic game modules as native ESM for the VitePress site.
// The parts registry and vehicle templates fetch origin-absolute URLs
// (`/parts-manifest.json`, `/data/vehicle-templates.json`) and dynamically import
// part files relative to `parts-registry.js`. Vite must not bundle those modules.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(PLUGIN_DIR, '../../..');
const SRC_DIR = path.join(ROOT, 'public', 'src');
const DATA_DIR = path.join(ROOT, 'public', 'data');
const PARTS_ROOT = path.join(SRC_DIR, 'parts');

const MIME = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
};

function docsBase() {
  const raw = process.env.DOCS_BASE || '/';
  if (raw === '/') return '/';
  return raw.endsWith('/') ? raw : `${raw}/`;
}

function stripBase(urlPath) {
  const base = docsBase();
  if (base !== '/' && urlPath.startsWith(base)) return `/${urlPath.slice(base.length)}`;
  return urlPath;
}

async function listPartFiles() {
  const files = [];
  async function walk(dir) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && entry.name.endsWith('.js')) {
        files.push(path.relative(SRC_DIR, full).split(path.sep).join('/'));
      }
    }
  }
  await walk(PARTS_ROOT);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

function safeJoin(root, rel) {
  const resolved = path.resolve(root, rel);
  const rootResolved = path.resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) return null;
  return resolved;
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-store');
  fs.createReadStream(filePath).pipe(res);
}

async function handleGameRequest(req, res) {
  const raw = decodeURIComponent((req.url || '').split('?')[0] || '');
  const urlPath = stripBase(raw);

  if (urlPath === '/parts-manifest.json') {
    const files = await listPartFiles();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ files }));
    return true;
  }

  if (urlPath.startsWith('/src/')) {
    const filePath = safeJoin(SRC_DIR, urlPath.slice('/src/'.length));
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.statusCode = 404;
      res.end('Not found');
      return true;
    }
    sendFile(res, filePath);
    return true;
  }

  if (urlPath.startsWith('/data/')) {
    const filePath = safeJoin(DATA_DIR, urlPath.slice('/data/'.length));
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.statusCode = 404;
      res.end('Not found');
      return true;
    }
    sendFile(res, filePath);
    return true;
  }

  return false;
}

function attach(middlewares) {
  middlewares.use(async (req, res, next) => {
    try {
      if (await handleGameRequest(req, res)) return;
    } catch (err) {
      res.statusCode = 500;
      res.end(String(err && err.message ? err.message : err));
      return;
    }
    next();
  });
}

async function copyDir(src, dest) {
  await fs.promises.mkdir(dest, { recursive: true });
  const entries = await fs.promises.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) await copyDir(from, to);
    else if (entry.isFile()) await fs.promises.copyFile(from, to);
  }
}

export function serveGameEsm() {
  return {
    name: 'fullsend-serve-game-esm',
    configureServer(server) {
      attach(server.middlewares);
    },
    configurePreviewServer(server) {
      attach(server.middlewares);
    },
    async closeBundle() {
      const outDir = path.resolve(PLUGIN_DIR, '../dist');
      if (!fs.existsSync(outDir)) return;
      await copyDir(SRC_DIR, path.join(outDir, 'src'));
      await copyDir(DATA_DIR, path.join(outDir, 'data'));
      const files = await listPartFiles();
      await fs.promises.writeFile(
        path.join(outDir, 'parts-manifest.json'),
        `${JSON.stringify({ files }, null, 2)}\n`,
        'utf8'
      );
    },
  };
}
