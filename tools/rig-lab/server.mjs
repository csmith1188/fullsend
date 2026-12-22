// Rig Lab: read-only prototype that shows what parts do to a rig.
// Run via: npm run rig-lab (default http://127.0.0.1:3005)
//   - side view and body-off top view of the build, driven by the real spec
//   - rig parameter readout with override sliders
//   - click-to-install parts catalogue
//   - scripted scenarios run through the real stepWorld on an in-memory test strip

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_SRC_DIR = path.join(ROOT, 'public', 'src');
const PARTS_ROOT_DIR = path.join(PUBLIC_SRC_DIR, 'parts');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const GAME_ASSETS_DIR = path.join(ROOT, 'public', 'assets');
const LAB_PUBLIC_DIR = path.join(import.meta.dirname, 'public');

const PORT = Number(process.env.RIG_LAB_PORT) || 3005;
const HOST = process.env.RIG_LAB_HOST || '127.0.0.1';

async function listPartFiles() {
  const files = [];
  async function walk(dir) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        files.push(path.relative(PUBLIC_SRC_DIR, full).split(path.sep).join('/'));
      }
    }
  }
  await walk(PARTS_ROOT_DIR);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return files;
}

const app = express();

app.use((req, res, next) => {
  if (req.path.startsWith('/shared/') || req.path.startsWith('/data/') || req.path.endsWith('.js')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use('/shared', express.static(PUBLIC_SRC_DIR));
app.use('/data', express.static(PUBLIC_DATA_DIR));
app.use('/game-assets', express.static(GAME_ASSETS_DIR));
app.use('/', express.static(LAB_PUBLIC_DIR));

app.get('/parts-manifest.json', async (req, res) => {
  try {
    const files = await listPartFiles();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`Full Send Rig Lab running at http://${HOST}:${PORT}`);
});
