const crypto = require('crypto');
const {
  getFormbarClientUrl,
  getFormbarApiUrl,
  getFormbarApiBase,
} = require('./formbar-http');

function normalizeUrlBase(url, fallback) {
  const raw = String(url || '').trim();
  if (!raw) return fallback;
  return raw.replace(/\/+$/, '');
}

function normalizeThisUrlBase(url, port) {
  const base = normalizeUrlBase(url, `http://localhost:${port}`);
  return base.replace(/\/login$/i, '');
}

const port = Number(process.env.PORT) || 3001;
let sessionSecret = String(process.env.SESSION_SECRET || '').trim();
if (!sessionSecret || sessionSecret === 'your_secret_key') {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[FullSend] WARNING: SESSION_SECRET not set (or using insecure default). Generated an ephemeral random secret for this process.');
}

const formbarClientUrl = getFormbarClientUrl();
const formbarApiUrl = getFormbarApiUrl();
const formbarApiBase = getFormbarApiBase();
// Legacy alias: AUTH_URL historically meant the OAuth host (now FORMBAR_CLIENT_URL).
const authUrl = formbarClientUrl;

const thisUrl = normalizeThisUrlBase(process.env.THIS_URL, port);
const loginRedirectUrl = `${thisUrl}/login`;
const apiKey = String(process.env.API_KEY || '').trim();
const rawDigipogRewardPercent = process.env.DIGIPOG_REWARD_PERCENT;
const parsedDigipogRewardPercent =
  rawDigipogRewardPercent === undefined || String(rawDigipogRewardPercent).trim() === ''
    ? 10
    : Number(rawDigipogRewardPercent);
const digipogRewardPercent =
  Number.isFinite(parsedDigipogRewardPercent) && parsedDigipogRewardPercent > 0
    ? parsedDigipogRewardPercent
    : 0;
const quizbankUrl = normalizeUrlBase(process.env.QUIZBANK_URL, 'http://localhost:3000');
const defaultUrlPick = String(process.env.DEFAULT_URL_PICK || '').trim();
// First Formbar item_registry id of the 36 crated-chassis items (db/formbar-crated-chassis.sql).
const rawCrateStartId = Number(String(process.env.FORMBAR_CRATE_ITEM_START_ID || '').trim());
const crateItemStartId = Number.isInteger(rawCrateStartId) && rawCrateStartId > 0 ? rawCrateStartId : null;

module.exports = {
  port,
  sessionSecret,
  formbarClientUrl,
  formbarApiUrl,
  formbarApiBase,
  authUrl,
  thisUrl,
  loginRedirectUrl,
  apiKey,
  digipogRewardPercent,
  quizbankUrl,
  defaultUrlPick,
  crateItemStartId,
};
