// Marketplaces (Server-Authoritative):
//   1. FaceSpace: Rotating used builds generated on the server (refreshed after verified races).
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

  async loadFaceSpaceFromServer() {
    if (typeof window !== 'undefined' && window.FULL_SEND_USER && !window.FULL_SEND_USER.isLoggedIn) {
      this.facePlaceListings = [];
      return;
    }
    try {
      const resp = await fetch('/api/shop/facespace', { credentials: 'same-origin' });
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
      console.error('Failed to load FaceSpace listings from server:', err);
    }
  }

  getFaceSpaceListings() {
    return this.facePlaceListings;
  }

  async buyFaceSpaceListing(listingId, playerStore) {
    const res = await shopPost('/api/shop/facespace/buy', { listingId });
    if (!res.ok) return res;
    if (Array.isArray(res.listings)) this.facePlaceListings = res.listings;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return { ok: true, listing: res.listing };
  }

  async buyRainforestPart(partId, qualityId, playerStore, shopId = 'rainforest') {
    const res = await shopPost('/api/shop/rainforest/part', { partId, qualityId, shopId });
    if (!res.ok) return res;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return {
      ok: true,
      price: res.price,
      part: res.part,
      pending: Boolean(res.pending),
      shipment: res.shipment || null,
    };
  }

  async buyRainforestChassis(chassisId, qualityId, playerStore, colorIdx = null, shopId = 'rainforest') {
    const res = await shopPost('/api/shop/rainforest/chassis', { chassisId, qualityId, colorIdx, shopId });
    if (!res.ok) return res;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return {
      ok: true,
      price: res.price,
      colorIdx: res.colorIdx,
      pending: Boolean(res.pending),
      shipment: res.shipment || null,
    };
  }

  async buyRainforestTool(toolId, playerStore) {
    const res = await shopPost('/api/shop/rainforest/tool', { toolId });
    if (!res.ok) return res;
    if (res.player && playerStore) playerStore.applyServerState(res.player);
    return { ok: true, price: res.price, tool: res.tool, garageBays: res.garageBays };
  }
}
