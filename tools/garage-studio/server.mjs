// Standalone Advanced Garage Studio Server for Full Send
// Run via: npm run garage-studio (default http://127.0.0.1:3004)
// Provides live editing of:
//   1. Shared Vehicle Templates (public/data/vehicle-templates.json)
//   2. Individual Part Plugin Modules (public/src/parts/<category>/<id>.js)

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import {
  VALID_PART_SLOT_SET,
  PART_CATEGORIES,
  SLOT_TO_CATEGORY,
  EFFECT_KEYS,
  validatePartDefinition,
} from '../../public/src/parts-registry.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PUBLIC_SRC_DIR = path.join(ROOT, 'public', 'src');
const PARTS_ROOT_DIR = path.join(PUBLIC_SRC_DIR, 'parts');
const PUBLIC_DATA_DIR = path.join(ROOT, 'public', 'data');
const TEMPLATES_JSON_PATH = path.join(PUBLIC_DATA_DIR, 'vehicle-templates.json');
const GAME_ASSETS_DIR = path.join(ROOT, 'public', 'assets');
const STUDIO_PUBLIC_DIR = path.join(import.meta.dirname, 'public');

const PORT = Number(process.env.GARAGE_STUDIO_PORT) || 3004;
const HOST = process.env.GARAGE_STUDIO_HOST || '127.0.0.1';

const PART_ID_RE = /^[a-z0-9_]+$/;
const CATEGORY_RE = /^[a-z0-9_-]+$/;
const VALID_GROUPS = new Set(['ai', 'stock', 'custom']);
const VALID_CHASSIS = new Set(['cars', 'compact_2dr', 'suv_4dr', 'truck']);
const VALID_QUALITIES = new Set(['LOW', 'STANDARD', 'HIGH']);

/** Legality problems for templates, judged by the shared build rules with a fresh parts catalog. */
async function templateLegalityWarnings(templates) {
  const parts = await import(pathToFileURL(path.join(PUBLIC_SRC_DIR, 'parts-data.js')).href);
  const { instantiateTemplateBuild } = await import(pathToFileURL(path.join(PUBLIC_SRC_DIR, 'vehicle-templates.js')).href);
  const { buildLegalityProblems } = await import(pathToFileURL(path.join(PUBLIC_SRC_DIR, 'build-readout.js')).href);
  await parts.reloadPartsCatalog(String(Date.now()));
  const out = [];
  for (const tpl of templates) {
    for (const problem of buildLegalityProblems(instantiateTemplateBuild(tpl), tpl.quality)) {
      out.push(`${tpl.id}: ${problem}`);
    }
  }
  return out;
}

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

/**
 * Extract the verbatim `hooks: { ... }` property block from a part module source file
 * using a brace-balanced scanner (ignoring strings & comments) so saving metadata edits
 * from Garage Studio never clobbers hand-written plugin hook functions.
 */
function extractHooksBlock(sourceText) {
  if (!sourceText) return null;
  const match = /(^|\n)([ \t]*)hooks\s*:\s*\{/m.exec(sourceText);
  if (!match) return null;

  const openBraceIdx = match.index + match[0].length - 1;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openBraceIdx; i < sourceText.length; i++) {
    const ch = sourceText[i];
    const next = sourceText[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }

    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }

    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return sourceText.slice(openBraceIdx, i + 1);
      }
    }
  }
  return null;
}

/**
 * Serialize a validated part definition back into a clean ES module file,
 * re-attaching any preserved `hooks` block verbatim.
 */
function serializePartModule(partData, preservedHooksBlock = null) {
  const ordered = {
    id: partData.id,
    slot: partData.slot,
    category: partData.category,
    required: Boolean(partData.required),
    name: partData.name,
    baseCost: Number(partData.baseCost),
    weight: Number(partData.weight),
    complexity: Number(partData.complexity),
    effects: {},
  };

  for (const key of EFFECT_KEYS) {
    const v = Number(partData.effects && partData.effects[key]);
    if (Number.isFinite(v) && v !== 0) {
      ordered.effects[key] = v;
    }
  }

  if (partData.intrinsic === true || (Array.isArray(partData.intrinsic) && partData.intrinsic.length > 0)) {
    ordered.intrinsic = partData.intrinsic;
  }
  // Mechanical profile (sim/mech-profile.js): finite numbers only, keys sorted for stable diffs.
  if (partData.mech && typeof partData.mech === 'object') {
    const mech = {};
    for (const key of Object.keys(partData.mech).sort()) {
      const v = Number(partData.mech[key]);
      if (Number.isFinite(v)) mech[key] = v;
    }
    if (Object.keys(mech).length > 0) ordered.mech = mech;
  }
  if (partData.meta && Object.keys(partData.meta).length > 0) {
    ordered.meta = partData.meta;
  }
  if (Array.isArray(partData.featureLabels) && partData.featureLabels.length > 0) {
    ordered.featureLabels = partData.featureLabels;
  }
  if (partData.capabilities && Object.keys(partData.capabilities).length > 0) {
    ordered.capabilities = partData.capabilities;
  }
  if (partData.requirements && Object.keys(partData.requirements).length > 0) {
    ordered.requirements = partData.requirements;
  }

  const jsonBody = JSON.stringify(ordered, null, 2);
  if (!preservedHooksBlock) {
    return `export default ${jsonBody};\n`;
  }

  // Insert `hooks: { ... }` right before the final closing brace
  const trimmed = jsonBody.replace(/\n\}$/, '');
  return `export default ${trimmed},\n  hooks: ${preservedHooksBlock},\n};\n`;
}

async function loadFreshPartFile(relPath) {
  const fullPath = path.join(PUBLIC_SRC_DIR, relPath);
  const rawSource = await fs.promises.readFile(fullPath, 'utf8');
  const url = `${pathToFileURL(fullPath).href}?v=${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const mod = await import(url);
  const fileStem = path.basename(relPath, '.js');
  const def = validatePartDefinition(mod.default ?? mod.part, relPath, fileStem);

  const simHooks = def.hooks && def.hooks.sim ? Object.keys(def.hooks.sim) : [];
  const cosmeticHooks = def.hooks && def.hooks.cosmetic ? Object.keys(def.hooks.cosmetic) : [];
  const hooksBlock = extractHooksBlock(rawSource);

  return {
    id: def.id,
    slot: def.slot,
    category: def.category,
    required: def.required,
    name: def.name,
    baseCost: def.baseCost,
    weight: def.weight,
    complexity: def.complexity,
    effects: def.effects,
    intrinsic: def.intrinsic ?? null,
    mech: def.mech ?? null,
    meta: def.meta || {},
    featureLabels: def.featureLabels || [],
    capabilities: def.capabilities || {},
    requirements: def.requirements || null,
    icon: def.icon,
    modulePath: relPath,
    hasHooks: simHooks.length > 0 || cosmeticHooks.length > 0 || Boolean(hooksBlock),
    simHooks,
    cosmeticHooks,
    hooksSource: hooksBlock,
  };
}

async function findExistingPartPath(partId) {
  const files = await listPartFiles();
  for (const rel of files) {
    if (path.basename(rel, '.js') === partId) {
      return rel;
    }
  }
  return null;
}

async function writeAndVerifyPartModule(targetAbsPath, sourceText, expectedId) {
  const dir = path.dirname(targetAbsPath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.__tmp_${expectedId}_${Date.now()}.mjs`);
  await fs.promises.writeFile(tmpPath, sourceText, 'utf8');
  try {
    const testUrl = `${pathToFileURL(tmpPath).href}?v=${Date.now()}`;
    const mod = await import(testUrl);
    validatePartDefinition(mod.default ?? mod.part, tmpPath, expectedId);
    await fs.promises.rename(tmpPath, targetAbsPath);
  } catch (err) {
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

const app = express();
app.use(express.json({ limit: '2mb' }));

// Prevent browser caching so live edits reload immediately
app.use((req, res, next) => {
  if (req.path.startsWith('/shared/') || req.path.startsWith('/data/') || req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

app.use('/shared', express.static(PUBLIC_SRC_DIR));
app.use('/data', express.static(PUBLIC_DATA_DIR));
app.use('/game-assets', express.static(GAME_ASSETS_DIR));
app.use('/', express.static(STUDIO_PUBLIC_DIR));

app.get('/parts-manifest.json', async (req, res) => {
  try {
    const files = await listPartFiles();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List all parts with metadata + hook inspection info
app.get('/api/parts', async (req, res) => {
  try {
    const files = await listPartFiles();
    const parts = [];
    for (const rel of files) {
      parts.push(await loadFreshPartFile(rel));
    }
    res.json({
      parts,
      categories: PART_CATEGORIES,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update an existing part module on disk (preserving custom hooks verbatim)
app.put('/api/parts/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!PART_ID_RE.test(id)) {
      return res.status(400).json({ error: 'Invalid part id' });
    }
    const existingRel = await findExistingPartPath(id);
    if (!existingRel) {
      return res.status(404).json({ error: `Part "${id}" not found` });
    }

    const body = req.body || {};
    const slot = String(body.slot || '').trim();
    if (!VALID_PART_SLOT_SET.has(slot)) {
      return res.status(400).json({ error: `Invalid slot "${slot}"` });
    }
    const category = String(body.category || SLOT_TO_CATEGORY[slot] || '').trim();
    if (!CATEGORY_RE.test(category)) {
      return res.status(400).json({ error: `Invalid category "${category}"` });
    }

    const existingAbs = path.join(PUBLIC_SRC_DIR, existingRel);
    const existingSource = await fs.promises.readFile(existingAbs, 'utf8');
    if (/\btirePart\(/.test(existingSource)) {
      // Saving would freeze one variant's numbers and detach it from the shared tire profiles.
      return res.status(409).json({ error: 'Tires come from the shared size and tread profiles: edit public/src/parts/tires/_tire-catalog.js' });
    }
    const preservedHooks = extractHooksBlock(existingSource);
    // The validated module as it stands: intrinsic drawbacks, mechanical profile and meta keys the
    // editor does not show (tool actions, ...) are kept unless the editor sends its own value.
    const existingDef = await loadFreshPartFile(existingRel);
    const existingIntrinsic = existingDef.intrinsic ?? null;
    const existingMech = existingDef.mech ?? null;

    const cleanMeta = { ...(existingDef.meta || {}) };
    if (body.meta && typeof body.meta === 'object') {
      // The three slot fields the editor shows: what it sends replaces them (blank clears).
      delete cleanMeta.transmissionMode;
      delete cleanMeta.maxGears;
      delete cleanMeta.drivetrainMode;
      if (body.meta.transmissionMode) cleanMeta.transmissionMode = String(body.meta.transmissionMode).trim();
      if (body.meta.maxGears !== undefined && body.meta.maxGears !== '' && body.meta.maxGears !== null) {
        cleanMeta.maxGears = Number(body.meta.maxGears);
      }
      if (body.meta.drivetrainMode) cleanMeta.drivetrainMode = String(body.meta.drivetrainMode).trim();
    }

    const cleanPart = {
      id,
      slot,
      category,
      required: slot !== 'options' && slot !== 'tool', // options and tools are never required
      name: String(body.name || id).trim(),
      baseCost: Number(body.baseCost),
      weight: Number(body.weight),
      complexity: Number(body.complexity),
      effects: body.effects || {},
      intrinsic: body.intrinsic !== undefined ? body.intrinsic : existingIntrinsic,
      mech: body.mech !== undefined ? body.mech : existingMech,
      meta: cleanMeta,
      featureLabels: Array.isArray(body.featureLabels)
        ? body.featureLabels.map((s) => String(s).trim()).filter(Boolean)
        : [],
      capabilities: body.capabilities && typeof body.capabilities === 'object' ? body.capabilities : {},
      requirements: body.requirements && typeof body.requirements === 'object' && Object.keys(body.requirements).length > 0
        ? body.requirements
        : null,
    };

    const nextSource = serializePartModule(cleanPart, preservedHooks);
    const targetRel = `parts/${category}/${id}.js`;
    const targetAbs = path.join(PUBLIC_SRC_DIR, targetRel);

    await writeAndVerifyPartModule(targetAbs, nextSource, id);

    if (targetRel !== existingRel && fs.existsSync(existingAbs)) {
      await fs.promises.unlink(existingAbs);
    }

    const saved = await loadFreshPartFile(targetRel);
    res.json({ ok: true, part: saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Create a brand-new part module in public/src/parts/<category>/<id>.js
app.post('/api/parts', async (req, res) => {
  try {
    const body = req.body || {};
    const id = String(body.id || '').trim().toLowerCase();
    if (!PART_ID_RE.test(id)) {
      return res.status(400).json({ error: 'Part id must match /^[a-z0-9_]+$/' });
    }
    const existing = await findExistingPartPath(id);
    if (existing) {
      return res.status(409).json({ error: `Part "${id}" already exists at ${existing}` });
    }

    const slot = String(body.slot || '').trim();
    if (!VALID_PART_SLOT_SET.has(slot)) {
      return res.status(400).json({ error: `Invalid slot "${slot}"` });
    }
    const category = String(body.category || SLOT_TO_CATEGORY[slot] || '').trim();
    if (!CATEGORY_RE.test(category)) {
      return res.status(400).json({ error: `Invalid category "${category}"` });
    }

    const cleanPart = {
      id,
      slot,
      category,
      required: slot !== 'options' && slot !== 'tool', // options and tools are never required
      name: String(body.name || id).trim(),
      baseCost: Number(body.baseCost ?? 400),
      weight: Number(body.weight ?? 50),
      complexity: Number(body.complexity ?? 1),
      effects: body.effects || {},
      intrinsic: body.intrinsic ?? null,
      mech: body.mech ?? null,
      meta: body.meta || {},
      featureLabels: Array.isArray(body.featureLabels) ? body.featureLabels : [],
      capabilities: body.capabilities || {},
      requirements: body.requirements || null,
    };

    const source = serializePartModule(cleanPart, null);
    const targetRel = `parts/${category}/${id}.js`;
    const targetAbs = path.join(PUBLIC_SRC_DIR, targetRel);

    await writeAndVerifyPartModule(targetAbs, source, id);
    const saved = await loadFreshPartFile(targetRel);
    res.status(201).json({ ok: true, part: saved });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Read shared vehicle templates JSON
app.get('/api/templates', async (req, res) => {
  try {
    const raw = await fs.promises.readFile(TEMPLATES_JSON_PATH, 'utf8');
    res.json(JSON.parse(raw));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Validate and atomically save shared vehicle templates JSON
app.put('/api/templates', async (req, res) => {
  try {
    const payload = req.body || {};
    const templates = Array.isArray(payload.templates) ? payload.templates : null;
    if (!templates) {
      return res.status(400).json({ error: 'Payload must include a "templates" array' });
    }

    const files = await listPartFiles();
    const validPartIds = new Set(files.map((f) => path.basename(f, '.js')));
    // Each part's slot, so a template cannot put a part in a slot it does not fit.
    const partSlot = new Map();
    for (const rel of files) {
      const def = await loadFreshPartFile(rel);
      partSlot.set(def.id, def.slot);
    }
    const seenIds = new Set();
    const sanitized = [];

    for (const tpl of templates) {
      if (!tpl || typeof tpl !== 'object') {
        return res.status(400).json({ error: 'Each template must be an object' });
      }
      const id = String(tpl.id || '').trim();
      if (!PART_ID_RE.test(id)) {
        return res.status(400).json({ error: `Invalid template id "${id}" (use lowercase letters, digits, underscores)` });
      }
      if (seenIds.has(id)) {
        return res.status(400).json({ error: `Duplicate template id "${id}"` });
      }
      seenIds.add(id);

      const group = VALID_GROUPS.has(tpl.group) ? tpl.group : 'custom';
      const chassisId = String(tpl.chassisId || 'suv_4dr').trim();
      if (!VALID_CHASSIS.has(chassisId)) {
        return res.status(400).json({ error: `Invalid chassisId "${chassisId}" on template "${id}"` });
      }

      const quality = String(tpl.quality || 'STANDARD').toUpperCase();
      if (!VALID_QUALITIES.has(quality)) {
        return res.status(400).json({ error: `Invalid quality "${quality}" on template "${id}"` });
      }

      const required = {};
      for (const [slotKey, partId] of Object.entries(tpl.required || {})) {
        if (!partId) continue;
        if (!validPartIds.has(partId)) {
          return res.status(400).json({ error: `Unknown required part "${partId}" on template "${id}"` });
        }
        if (slotKey === 'options' || !VALID_PART_SLOT_SET.has(slotKey) || partSlot.get(partId) !== slotKey) {
          return res.status(400).json({ error: `Part "${partId}" (slot ${partSlot.get(partId)}) cannot go in slot "${slotKey}" on template "${id}"` });
        }
        required[slotKey] = partId;
      }

      const options = [];
      for (const partId of (tpl.options || [])) {
        if (!partId) continue;
        if (!validPartIds.has(partId)) {
          return res.status(400).json({ error: `Unknown optional part "${partId}" on template "${id}"` });
        }
        if (partSlot.get(partId) !== 'options') {
          return res.status(400).json({ error: `Part "${partId}" is not an optional part (slot ${partSlot.get(partId)}) on template "${id}"` });
        }
        options.push(partId);
      }

      const out = {
        id,
        group,
        name: String(tpl.name || id).trim(),
        desc: String(tpl.desc || '').trim(),
        chassisId,
        quality,
        colorIdx: Number.isInteger(tpl.colorIdx) ? tpl.colorIdx : 0,
        required,
        options,
      };
      // Which of the chassis' shipped builds this is (teacher panel, balance tools).
      if (group === 'ai' && (tpl.role === 'max' || tpl.role === 'min')) out.role = tpl.role;
      if (group === 'stock') out.role = 'stock';
      if (tpl.label) out.label = String(tpl.label).trim();
      sanitized.push(out);
    }

    const outJson = JSON.stringify({ version: 1, templates: sanitized }, null, 2) + '\n';
    const tmpPath = `${TEMPLATES_JSON_PATH}.tmp_${Date.now()}`;
    await fs.promises.writeFile(tmpPath, outJson, 'utf8');
    await fs.promises.rename(tmpPath, TEMPLATES_JSON_PATH);

    // Shipped builds must stay legal (tools/test-build-legality.mjs):
    // report what would fail so the designer sees it at save time.
    const warnings = await templateLegalityWarnings(sanitized.filter((t) => t.group !== 'custom'));
    res.json({ ok: true, count: sanitized.length, warnings });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.listen(PORT, HOST, () => {
  console.log(`Full Send Advanced Garage Studio running at http://${HOST}:${PORT}`);
});
