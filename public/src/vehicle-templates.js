// Shared Isomorphic Vehicle Templates Store (Browser + Node.js).
// Single source of truth consumed by the main game (AI_BUILD_TEMPLATES, teacher test builds),
// Balance Simulator (PREMADE_TEMPLATES), headless balance tests, and Garage Studio.

import { normalizeQualityId, optionSlotCount } from './parts-data.js';

async function loadTemplatesJson(cacheBust = '') {
  const isNode = import.meta.url.startsWith('file:');
  if (isNode) {
    const { readFile } = await import('node:fs/promises');
    const jsonUrl = new URL('../data/vehicle-templates.json', import.meta.url);
    const text = await readFile(jsonUrl, 'utf8');
    return JSON.parse(text);
  }
  const url = new URL('/data/vehicle-templates.json', import.meta.url);
  if (cacheBust) {
    url.searchParams.set('v', cacheBust);
  }
  const resp = await fetch(url, { cache: 'no-cache' });
  if (!resp.ok) {
    throw new Error(`[VehicleTemplates] Failed to load ${url}: HTTP ${resp.status}`);
  }
  return resp.json();
}

const initialPayload = await loadTemplatesJson();

export const VEHICLE_TEMPLATES = Array.isArray(initialPayload && initialPayload.templates)
  ? [...initialPayload.templates]
  : [];

export async function reloadVehicleTemplates(cacheBust = String(Date.now())) {
  const next = await loadTemplatesJson(cacheBust);
  const arr = Array.isArray(next && next.templates) ? next.templates : [];
  VEHICLE_TEMPLATES.length = 0;
  VEHICLE_TEMPLATES.push(...arr);
  return VEHICLE_TEMPLATES;
}

export function getAllTemplates() {
  return VEHICLE_TEMPLATES;
}

export function getTemplatesByGroup(group) {
  return VEHICLE_TEMPLATES.filter((t) => t && t.group === group);
}

export function getTemplateById(id) {
  return VEHICLE_TEMPLATES.find((t) => t && t.id === id) || null;
}

/**
 * Build the AI_BUILD_TEMPLATES map keyed by AI vehicle ID (ai_crimson, ai_gold, ...).
 */
export function buildAiTemplatesMap() {
  const map = {};
  for (const tpl of VEHICLE_TEMPLATES) {
    if (!tpl || tpl.group !== 'ai') continue;
    map[tpl.id] = {
      chassisId: tpl.chassisId,
      required: { ...(tpl.required || {}) },
      options: [...(tpl.options || [])],
    };
  }
  return map;
}

/**
 * Build the PREMADE_TEMPLATES matrix: { [chassisId]: { LOW, STANDARD, HIGH } }.
 */
export function buildPremadeTemplatesMatrix() {
  const matrix = {};
  for (const tpl of VEHICLE_TEMPLATES) {
    if (!tpl || tpl.group !== 'premade') continue;
    const ch = tpl.chassisId;
    const q = normalizeQualityId(tpl.quality || 'STANDARD');
    if (!matrix[ch]) matrix[ch] = {};
    matrix[ch][q] = {
      id: tpl.id,
      name: tpl.name,
      required: { ...(tpl.required || {}) },
      options: [...(tpl.options || [])],
    };
  }
  return matrix;
}

/**
 * Instantiate a live Full Send build object from a template definition. At an overridden quality
 * the options are cut to the slots that chassis quality has (they are listed in priority order);
 * at its own quality the template is used as written, so legality checks see any excess.
 */
export function instantiateTemplateBuild(tpl, qualityOverride = null) {
  const quality = normalizeQualityId(qualityOverride || (tpl && tpl.quality) || 'STANDARD');
  const parts = {};
  for (const [slotKey, partId] of Object.entries((tpl && tpl.required) || {})) {
    if (partId) {
      parts[slotKey] = { partId, quality, broken: false };
    }
  }
  const slots = qualityOverride ? optionSlotCount(tpl.chassisId, quality) : Infinity;
  parts.options = ((tpl && tpl.options) || [])
    .filter(Boolean)
    .slice(0, slots)
    .map((partId) => ({ partId, quality, broken: false }));

  return {
    id: `tpl_${tpl.id}_${quality}`,
    name: tpl.name || tpl.id,
    chassisId: tpl.chassisId || 'suv_4dr',
    chassisQuality: quality,
    colorIdx: Number.isInteger(tpl.colorIdx) ? tpl.colorIdx : undefined,
    parts,
  };
}
