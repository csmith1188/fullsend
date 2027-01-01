// Client-Side Player State View backed by Server-Authoritative Express + SQLite3 APIs.
// All economic, inventory, garage, and race-consequence mutations are executed on the server;
// this store holds the latest server snapshot and provides read helpers + intent requests.

import {
  PARTS_CATALOG,
  REQUIRED_SLOTS,
  getPartsForSlot,
  getChassisColorIdx,
  isBuildBare,
  GARAGE_BAY_CAPACITY,
  CHASSIS_GARAGE_SPACE,
  PART_GARAGE_SPACE,
  STARTING_GARAGE_BAYS,
  MAX_GARAGE_BAYS,
  garageLoosePartCount,
  garageUsedSpace,
} from './parts-data.js';

import { openFormbarLogin } from './auth-client.js';
import { makeDefaultCareer, sanitizeCareer } from './career-calendar.js';

export const MAX_BUILDS = 5;
export const STARTING_CASH = 2500;

/** Told when a career call gets no answer, so the connection check runs (see server-link.js). */
let onNoAnswer = null;
export function setNoAnswerHandler(fn) {
  onNoAnswer = fn;
}

/** Connection checks give up on a silent server after this long. */
const LINK_TIMEOUT_MS = 8000;

async function apiJson(url, { timeoutMs = 0, linkCall = false, ...options } = {}) {
  const ctrl = timeoutMs > 0 ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let resp;
  try {
    resp = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...(ctrl ? { signal: ctrl.signal } : {}),
      ...options,
    });
  } catch (err) {
    if (!linkCall && onNoAnswer) onNoAnswer();
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (resp.status === 401) {
    // The connection check has its own way out: the start screen.
    if (!linkCall) openFormbarLogin({ fallbackToRedirect: false });
    const err = new Error('Session expired. Please log in with Formbar.');
    err.status = 401;
    throw err;
  }
  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }
  if (!resp.ok) {
    const err = new Error((data && data.error) || `HTTP ${resp.status}`);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

function makeFallbackStarterBuild() {
  const parts = {};
  for (const slot of REQUIRED_SLOTS) {
    const candidates = getPartsForSlot(slot.key);
    if (candidates.length === 0) continue;
    const cheapest = candidates.reduce(
      (best, p) => (p.baseCost < best.baseCost ? p : best),
      candidates[0]
    );
    parts[slot.key] = {
      uid: `guest_${slot.key}`,
      partId: cheapest.id,
      quality: 'LOW',
      broken: false,
    };
  }
  return {
    id: 'starter_placeholder',
    name: 'JEEP CHEROKEE',
    chassisId: 'suv_4dr',
    chassisQuality: 'LOW',
    colorIdx: getChassisColorIdx('suv_4dr'),
    drivetrainMigrated: true,
    drivetrainSlotMigrated: true,
    parts,
  };
}

export class PlayerStore {
  constructor(onChange) {
    this.onChange = onChange;
    this.money = STARTING_CASH;
    this.garageBays = STARTING_GARAGE_BAYS;
    this.builds = [makeFallbackStarterBuild()];
    this.activeBuildIdx = 0;
    this.inventory = [];
    this.cupClears = {};
    this.hasJob = true;
    this.jobRaiseLevel = 0;
    this.career = makeDefaultCareer();
    this.saveRevision = 0;
    this._hydrated = false;
    this.pendingReconnectPenalty = null;
  }

  applyServerState(data, { force = false } = {}) {
    if (!data || typeof data !== 'object') return;
    const incomingRev = Number(data.saveRevision);
    if (!force && Number.isFinite(incomingRev) && incomingRev > 0 && this.saveRevision > 0 && incomingRev < this.saveRevision) {
      return;
    }
    if (Number.isFinite(incomingRev) && incomingRev >= 0) {
      this.saveRevision = force ? incomingRev : Math.max(this.saveRevision, incomingRev);
    }
    if (Number.isFinite(Number(data.money))) {
      this.money = Math.max(0, Math.round(Number(data.money)));
    }
    if (Number.isFinite(Number(data.garageBays))) {
      this.garageBays = Math.min(MAX_GARAGE_BAYS, Math.max(1, Math.round(Number(data.garageBays))));
    }
    if (Array.isArray(data.builds) && data.builds.length > 0) {
      this.builds = data.builds.slice(0, MAX_BUILDS);
    }
    if (Number.isFinite(Number(data.activeBuildIdx))) {
      this.activeBuildIdx = Math.max(0, Math.min(Number(data.activeBuildIdx), Math.max(0, this.builds.length - 1)));
    } else {
      this.activeBuildIdx = Math.max(0, Math.min(this.activeBuildIdx, Math.max(0, this.builds.length - 1)));
    }
    if (Array.isArray(data.inventory)) {
      this.inventory = data.inventory;
    }
    if (data.cupClears && typeof data.cupClears === 'object') {
      this.cupClears = data.cupClears;
    }
    if (typeof data.hasJob === 'boolean') {
      this.hasJob = data.hasJob;
    }
    if (Number.isFinite(Number(data.jobRaiseLevel))) {
      this.jobRaiseLevel = Math.max(0, Math.floor(Number(data.jobRaiseLevel)));
    }
    if (data.career && typeof data.career === 'object') {
      this.career = sanitizeCareer(data.career);
    } else if (!this.career) {
      this.career = makeDefaultCareer();
    }
    this._hydrated = true;
    if (this.onChange) this.onChange();
  }

  resetToGuest() {
    this.money = 0;
    this.garageBays = STARTING_GARAGE_BAYS;
    this.builds = [makeFallbackStarterBuild()];
    this.activeBuildIdx = 0;
    this.inventory = [];
    this.cupClears = {};
    this.hasJob = true;
    this.jobRaiseLevel = 0;
    this.career = makeDefaultCareer();
    this.saveRevision = 0;
    this._hydrated = true;
    if (this.onChange) this.onChange();
  }

  getCareer() {
    return this.career || makeDefaultCareer();
  }

  async ackSponsor() {
    const data = await apiJson('/api/career/ack-sponsor', { method: 'POST', body: '{}' });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  async advanceDay() {
    const data = await apiJson('/api/career/advance-day', { method: 'POST', body: '{}' });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  /** Clear the Morning Report locally right away, then on the server. */
  async ackMorningReport() {
    if (this.career) this.career.morningReport = null;
    const data = await apiJson('/api/career/ack-morning', { method: 'POST', body: '{}' });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  /** Clear the Gazette locally right away, then on the server. */
  async ackGazette() {
    if (this.career) this.career.gazette = null;
    const data = await apiJson('/api/career/ack-gazette', { method: 'POST', body: '{}' });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  /**
   * Tow home from the open world. `passTime` runs the clock to 9:00 PM, or to the next day after
   * that; `damage` is saved with it. `opId` identifies this tow, so it is safe to send again.
   */
  async towHome({ inTown, passTime, opId, damage }) {
    const data = await apiJson('/api/career/tow', {
      method: 'POST',
      body: JSON.stringify({ inTown, passTime, opId, damage }),
      timeoutMs: LINK_TIMEOUT_MS,
      linkCall: true,
    });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  /** Log quitting a tournament between/during rounds (for tomorrow's Morning Report). */
  async abandonTournament(tournamentId) {
    if (!tournamentId) return null;
    const data = await apiJson('/api/races/tournament/abandon', {
      method: 'POST',
      body: JSON.stringify({ tournamentId }),
    });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  async resetCareer() {
    const data = await apiJson('/api/career/reset', { method: 'POST', body: '{}' });
    if (data && data.player) this.applyServerState(data.player, { force: true });
    return data;
  }

  /**
   * First career load of this page session: the server charges the refresh / disconnect
   * penalty if the save was still out in Cedar Valley. The result waits in
   * `pendingReconnectPenalty` for the hub to show.
   */
  async resumeSessionOnce() {
    const userId = typeof window !== 'undefined' && window.FULL_SEND_USER
      ? String(window.FULL_SEND_USER.userId ?? '')
      : '';
    if (this._resumedUserId === userId && this._resumePromise) return this._resumePromise;
    this._resumedUserId = userId;
    this._resumePromise = apiJson('/api/career/resume', { method: 'POST', body: '{}' })
      .then((data) => {
        if (data && data.penalty) this.pendingReconnectPenalty = data.penalty;
      })
      .catch((err) => {
        console.error('Career resume failed', err);
      });
    return this._resumePromise;
  }

  /** Connection check: throws when the server does not answer or the session is gone. */
  async ping() {
    await apiJson('/api/ping', { method: 'GET', cache: 'no-store', timeoutMs: LINK_TIMEOUT_MS, linkCall: true });
  }

  /** Tell the server where the player is and what broke (reportCareerLocation). Safe to repeat. */
  async reportLocation(report) {
    const data = await apiJson('/api/career/location', {
      method: 'POST',
      body: JSON.stringify(report),
      // A report already on its way still arrives when the page is closed or refreshed.
      keepalive: true,
      timeoutMs: LINK_TIMEOUT_MS,
      linkCall: true,
    });
    if (data && data.player) this.applyServerState(data.player);
    return data;
  }

  /** Coming back after a lost connection: the server finishes the outing, as after a page reload. */
  async resyncSession() {
    const opts = { timeoutMs: LINK_TIMEOUT_MS, linkCall: true };
    const resumed = await apiJson('/api/career/resume', { method: 'POST', body: '{}', ...opts });
    if (resumed && resumed.penalty) this.pendingReconnectPenalty = resumed.penalty;
    this.applyServerState(await apiJson('/api/player', { method: 'GET', ...opts }), { force: true });
  }

  async loadFromServer() {
    if (typeof window !== 'undefined' && window.FULL_SEND_USER && !window.FULL_SEND_USER.isLoggedIn) {
      this.resetToGuest();
      return;
    }
    try {
      await this.resumeSessionOnce();
      const data = await apiJson('/api/player', { method: 'GET' });
      this.applyServerState(data);
      if (data && typeof window !== 'undefined' && window.FULL_SEND_USER) {
        if (typeof data.onlineClassOnly === 'boolean') {
          window.FULL_SEND_USER.onlineClassOnly = data.onlineClassOnly;
        }
        if (typeof data.quizBypassEnabled === 'boolean') {
          window.FULL_SEND_USER.quizBypassEnabled = data.quizBypassEnabled;
        }
        if (typeof data.allPlayersQuizBypass === 'boolean') {
          window.FULL_SEND_USER.allPlayersQuizBypass = data.allPlayersQuizBypass;
        }
        if (Number.isFinite(Number(data.complexityMultiplier)) && Number(data.complexityMultiplier) > 0) {
          window.FULL_SEND_USER.complexityMultiplier = Number(data.complexityMultiplier);
        }
        if (Number.isFinite(Number(data.jobReward)) && Number(data.jobReward) >= 0) {
          window.FULL_SEND_USER.jobReward = Math.floor(Number(data.jobReward));
        }
        if (Number.isFinite(Number(data.jobRaiseBonus)) && Number(data.jobRaiseBonus) >= 0) {
          window.FULL_SEND_USER.jobRaiseBonus = Math.floor(Number(data.jobRaiseBonus));
        }
        if (Number.isFinite(Number(data.effectiveJobReward)) && Number(data.effectiveJobReward) >= 0) {
          window.FULL_SEND_USER.effectiveJobReward = Math.floor(Number(data.effectiveJobReward));
        }
      }
    } catch (err) {
      console.error('Failed to load player save from server:', err);
      this._hydrated = true;
    }
  }

  getMoney() {
    return this.money;
  }

  getCupClears() {
    return this.cupClears || {};
  }

  setMoneyFromServer(amount) {
    if (!Number.isFinite(Number(amount))) return;
    this.money = Math.max(0, Math.round(Number(amount)));
    if (this.onChange) this.onChange();
  }

  setHasJobFromServer(hasJob) {
    this.hasJob = Boolean(hasJob);
    if (this.onChange) this.onChange();
  }

  setJobRaiseLevelFromServer(level) {
    if (!Number.isFinite(Number(level))) return;
    this.jobRaiseLevel = Math.max(0, Math.floor(Number(level)));
    if (this.onChange) this.onChange();
  }

  getGarageBays() {
    return this.garageBays;
  }

  getGarageCapacity() {
    return this.garageBays * GARAGE_BAY_CAPACITY;
  }

  getGarageUsedSpace() {
    return garageUsedSpace(this.builds, this.inventory);
  }

  getGarageFreeSpace() {
    return Math.max(0, this.getGarageCapacity() - this.getGarageUsedSpace());
  }

  hasGarageSpace(requiredSpace) {
    return this.getGarageUsedSpace() + requiredSpace <= this.getGarageCapacity();
  }

  canRemovePart() {
    if (this.hasGarageSpace(PART_GARAGE_SPACE)) return true;
    return garageLoosePartCount(this.inventory) === 0 && this.getGarageUsedSpace() <= this.getGarageCapacity();
  }

  getGarageSpaceInfo() {
    const bays = this.getGarageBays();
    const capacity = this.getGarageCapacity();
    const chassisCount = this.builds.length;
    const chassisSpace = chassisCount * CHASSIS_GARAGE_SPACE;
    const partCount = garageLoosePartCount(this.inventory);
    const partSpace = partCount * PART_GARAGE_SPACE;
    const used = chassisSpace + partSpace;
    const free = Math.max(0, capacity - used);
    const canRemovePart = this.canRemovePart();
    return { bays, maxBays: MAX_GARAGE_BAYS, capacity, used, free, chassisCount, chassisSpace, partCount, partSpace, canRemovePart };
  }

  getBuilds() {
    return this.builds;
  }

  getActiveIndex() {
    return this.activeBuildIdx;
  }

  getActiveBuild() {
    return this.builds[this.activeBuildIdx] || this.builds[0] || null;
  }

  selectBuild(idx) {
    if (this.builds.length === 0) return Promise.resolve(null);
    const clamped = Math.max(0, Math.min(idx, this.builds.length - 1));
    this.activeBuildIdx = clamped;
    if (this.onChange) this.onChange();
    return apiJson('/api/player/active-build', {
      method: 'PATCH',
      body: JSON.stringify({ activeBuildIdx: clamped }),
    })
      .then((res) => {
        if (res && res.player) this.applyServerState(res.player);
        return res;
      })
      .catch((err) => {
        console.error('Failed to sync active build:', err);
        return null;
      });
  }

  setActiveBuildName(name) {
    const b = this.getActiveBuild();
    if (!b) return;
    const clean = String(name || 'CUSTOM RIG').toUpperCase().slice(0, 18);
    b.name = clean;
    if (this.onChange) this.onChange();
    apiJson(`/api/player/builds/${encodeURIComponent(b.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: clean }),
    })
      .then((res) => {
        if (res && res.player) this.applyServerState(res.player);
      })
      .catch((err) => console.error('Failed to sync build name:', err));
  }

  getInventory() {
    return this.inventory.filter((inst) => inst && !inst.listedForSale && !inst.stowedIn);
  }

  /** Inventory including parts loaded as cargo (Dock, weight, Heavy Metal). */
  getCargoInventory() {
    return this.inventory.filter((inst) => inst && !inst.listedForSale);
  }

  getListedParts() {
    return this.inventory.filter((inst) => Boolean(inst.listedForSale));
  }

  getInventoryForSlot(slotKey) {
    return this.inventory.filter((inst) => {
      if (!inst || inst.listedForSale || inst.stowedIn) return false;
      const def = PARTS_CATALOG[inst.partId];
      return def && def.slot === slotKey;
    });
  }

  getListedBuilds() {
    return this.builds.filter((b) => Boolean(b.listedForSale));
  }

  getBareUnlistedBuilds() {
    return this.builds.filter((b) => !b.listedForSale && isBuildBare(b));
  }

  canQueueBuildForSale(buildId) {
    const b = this.builds.find((x) => x.id === buildId);
    if (!b) return { ok: false, reason: 'Build not found.' };
    if (b.listedForSale) return { ok: false, reason: 'Chassis is already listed on FaceSpace.' };
    if (!isBuildBare(b)) return { ok: false, reason: 'Remove all attached parts before selling this chassis.' };
    const unlistedCount = this.builds.filter((x) => !x.listedForSale).length;
    if (unlistedCount <= 1) return { ok: false, reason: 'You must keep at least 1 build in your garage.' };
    return { ok: true, build: b };
  }

  async breakDownBuild(buildId) {
    try {
      const res = await apiJson('/api/garage/breakdown', {
        method: 'POST',
        body: JSON.stringify({ buildId }),
      });
      if (res && res.player) this.applyServerState(res.player);
      return { ok: true, count: res.count || 0 };
    } catch (err) {
      return { ok: false, count: 0, reason: err.message };
    }
  }

  async queuePartForSale(partUid) {
    try {
      const res = await apiJson('/api/shop/facespace/list-part', {
        method: 'POST',
        body: JSON.stringify({ partUid }),
      });
      if (res && res.player) this.applyServerState(res.player);
      return { ok: true, price: res.price || 0 };
    } catch (err) {
      return { ok: false, price: 0, reason: err.message };
    }
  }

  async cancelPartSale(partUid) {
    try {
      const res = await apiJson('/api/shop/facespace/cancel-part', {
        method: 'POST',
        body: JSON.stringify({ partUid }),
      });
      if (res && res.player) this.applyServerState(res.player);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  async queueBuildForSale(buildId) {
    try {
      const res = await apiJson('/api/shop/facespace/list-build', {
        method: 'POST',
        body: JSON.stringify({ buildId }),
      });
      if (res && res.player) this.applyServerState(res.player);
      return { ok: true, price: res.price || 0, build: res.build };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  async cancelBuildSale(buildId) {
    try {
      const res = await apiJson('/api/shop/facespace/cancel-build', {
        method: 'POST',
        body: JSON.stringify({ buildId }),
      });
      if (res && res.player) this.applyServerState(res.player);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }
}
