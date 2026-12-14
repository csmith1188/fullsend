/**
 * Formbar 3 inventory REST client (server API_KEY).
 *
 * GET    /user/:id/inventory          -> any API key whose owner has global.exchanges.create
 * POST   /user/:id/inventory/:itemId  -> API key owner needs global.users.manage (Manager)
 * DELETE /user/:id/inventory/:itemId  -> API key owner needs global.users.manage (Manager)
 * GET    /item/:id                    -> any authenticated caller
 */
const config = require('./config');
const { formbarFetch } = require('./formbar-http');

const TIMEOUT_MS = 8000;

function errorFrom(result, fallback) {
  const json = result && result.payload;
  const msg = (json && (json.error?.message || json.error || json.message)) || fallback;
  return String(msg);
}

function requireApiKey() {
  const key = String(config.apiKey || '').trim();
  if (!key || key === 'change-me') {
    const err = new Error('Formbar API_KEY is not configured on the Full Send server.');
    err.code = 'FORMBAR_UNCONFIGURED';
    throw err;
  }
  return key;
}

function validId(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    const err = new Error(`Invalid ${label}.`);
    err.code = 'FORMBAR_BAD_ID';
    throw err;
  }
  return n;
}

async function call(pathName, options, fallbackError) {
  const apiKey = requireApiKey();
  const result = await formbarFetch(pathName, options, { apiKey, timeoutMs: TIMEOUT_MS });
  if (!result.ok) {
    const err = new Error(errorFrom(result, `${fallbackError} (Formbar ${result.status})`));
    err.status = result.status;
    err.code = 'FORMBAR_HTTP';
    throw err;
  }
  const payload = result.payload;
  return payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload;
}

/** @returns {Promise<Array<{id:number,name:string,quantity:number}>>} */
async function getInventory(formbarUserId) {
  const uid = validId(formbarUserId, 'Formbar user id');
  const data = await call(`/user/${uid}/inventory`, { method: 'GET' }, 'Could not read Formbar inventory');
  const rows = Array.isArray(data) ? data : [];
  return rows
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      id: Number(r.id),
      name: String(r.name || ''),
      quantity: Math.max(0, Math.round(Number(r.quantity) || 0)),
    }));
}

async function getItem(itemId) {
  const id = validId(itemId, 'Formbar item id');
  const data = await call(`/item/${id}`, { method: 'GET' }, 'Could not read Formbar item');
  const item = data && typeof data === 'object' && data.item && typeof data.item === 'object' ? data.item : data;
  return item && typeof item === 'object' ? { id: Number(item.id) || id, name: String(item.name || '') } : null;
}

async function giveItem(formbarUserId, itemId, quantity) {
  const uid = validId(formbarUserId, 'Formbar user id');
  const id = validId(itemId, 'Formbar item id');
  const qty = validId(quantity, 'quantity');
  await call(`/user/${uid}/inventory/${id}`, { method: 'POST', body: { quantity: qty } }, 'Could not add Formbar item');
}

async function takeItem(formbarUserId, itemId, quantity) {
  const uid = validId(formbarUserId, 'Formbar user id');
  const id = validId(itemId, 'Formbar item id');
  const qty = validId(quantity, 'quantity');
  await call(`/user/${uid}/inventory/${id}`, { method: 'DELETE', body: { quantity: qty } }, 'Could not remove Formbar item');
}

function isConfigured() {
  const key = String(config.apiKey || '').trim();
  return Boolean(key && key !== 'change-me');
}

module.exports = {
  isConfigured,
  getInventory,
  getItem,
  giveItem,
  takeItem,
};
