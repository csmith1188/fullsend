// Marketplaces (Server-Authoritative):
//   1. FacePlace: Rotating used builds generated on the server (refreshed after verified races).
//   2. Rainforest.com: Individual parts, bare chassis, and garage tools validated and priced on the server.

import { openFormbarLogin } from './auth-client.js';

async function shopPost(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body || {}),
  });
  if (resp.status === 401) {
    openFormbarLogin({ fallbackToRedirect: false });
    return { ok: false, reason: 'Session expired. Please log in with Formbar.' };
  }
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  if (!resp.ok || !data || !data.ok) {
    return { ok: false, reason: (data && data.error) || `Purchase failed (HTTP ${resp.status}).` };
  }
  return data;
}

export class MarketplaceManager {
  constructor() {
    this.facePlaceListings = [];
  }

  applyServerListings(listings) {
    if (Array.isArray(listings)) {
      this.facePlaceListings = listings;
    }
  }

  async loadFacePlaceFromServer() {
    if (typeof window !== 'undefined' && window.FULL_SEND_USER && !window.FULL_SEND_USER.isLoggedIn) {
      this.facePlaceListings = [];
      return;
    }
    try {
      const resp = await fetch('/api/shop/faceplace', { credentials: 'same-origin' });
      if (resp.status === 401) {
        openFormbarLogin({ fallbackToRedirect: false });
        return;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (data && Array.isArray(data.listings)) {
        this.facePlaceListings = data.listings;
      }
    } catch (err) {
      console.error('Failed to load FacePlace listings from server:', err);
    }
  }

  getFacePlaceListings() {
    return this.facePlaceListings;
  }

  async buyFacePlaceListing(listingId, playerStore) {
    const res = await shopPost('/api/shop/faceplace/buy', { listingId });
    if (!res.ok) return res;
    if (Array.isArray(res.listings)) this.facePlaceListings = res.listings;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return { ok: true, listing: res.listing };
  }

  async buyRainforestPart(partId, qualityId, playerStore) {
    const res = await shopPost('/api/shop/rainforest/part', { partId, qualityId });
    if (!res.ok) return res;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return { ok: true, price: res.price, part: res.part };
  }

  async buyRainforestChassis(chassisId, qualityId, playerStore, colorIdx = null) {
    const res = await shopPost('/api/shop/rainforest/chassis', { chassisId, qualityId, colorIdx });
    if (!res.ok) return res;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return { ok: true, price: res.price, colorIdx: res.colorIdx };
  }

  async buyRainforestTool(toolId, playerStore) {
    const res = await shopPost('/api/shop/rainforest/tool', { toolId });
    if (!res.ok) return res;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return { ok: true, price: res.price, tool: res.tool, garageBays: res.garageBays };
  }
}
