// Cedar Valley world stops. Coordinates are master-map pixels, origin top-left.

export const TIME_STOP_SIZE = 1024;
export const WORLD_TRAFFIC_COUNT = 8;
export const WORLD_LANE_OFFSET = 20;
export const WORLD_SPEED_CAP_MPH = 40;
export const WORLD_POI_RADIUS = 24;
export const WORLD_POI_ENTER_MPH = 1;

export const WORLD_POIS = Object.freeze([
  { id: 'garage', name: 'CEDAR VALLEY GARAGE', kind: 'garage', x: 800, y: 1052, radius: WORLD_POI_RADIUS },
  { id: 'inn', name: 'THE INN', kind: 'inn', x: 1861, y: 1516, radius: WORLD_POI_RADIUS },
  { id: 'job', name: 'THE JOB', kind: 'job', x: 760, y: 960, radius: WORLD_POI_RADIUS },
  { id: 'gravel', name: 'HEAVY METAL MACHINE SHOPS', kind: 'gravel', x: 1375, y: 1568, radius: WORLD_POI_RADIUS },
  { id: 'dusty', name: "DUSTY'S DIRTPILE", kind: 'dusty', x: 2590, y: 1184, radius: WORLD_POI_RADIUS },
  { id: 'mark', name: "MARK'S PRECISION PARTS", kind: 'mark', x: 1950, y: 862, radius: WORLD_POI_RADIUS },
  { id: 'ace', name: "ACE'S HARDWARE", kind: 'ace', x: 2272, y: 1632, radius: WORLD_POI_RADIUS },
  { id: 'trails', name: 'CEDAR VALLEY TRAILS', kind: 'track', cupId: 'green-circle', x: 2854, y: 360, radius: WORLD_POI_RADIUS },
  { id: 'valley', name: 'VALLEY BOTTOM TRACKS', kind: 'track', cupId: 'blue-square', x: 2756, y: 2928, radius: WORLD_POI_RADIUS },
  { id: 'teeth', name: "DEVIL'S TEETH OFFROAD", kind: 'track', cupId: 'black-diamond', x: 287, y: 2848, radius: WORLD_POI_RADIUS },
]);

const BUSINESS_POI_KINDS = Object.freeze(['gravel', 'dusty', 'mark', 'ace']);

/** Storefronts that keep business hours (see isBusinessOpen in career-calendar.js). */
export function isBusinessPoi(poi) {
  return Boolean(poi) && BUSINESS_POI_KINDS.includes(poi.kind);
}

export const SHOP_PROFILES = Object.freeze({
  rainforest: {
    id: 'rainforest',
    title: 'RAINFOREST.COM',
    qualities: ['LOW', 'STANDARD'],
    priceMult: 1,
    instant: false,
    sellsCrates: true,
    sellsBays: true,
    sellsTools: true,
  },
  mark: {
    id: 'mark',
    title: "MARK'S PRECISION PARTS",
    qualities: ['HIGH'],
    priceMult: 1,
    instant: true,
    sellsCrates: false,
    sellsBays: false,
    sellsTools: true,
  },
  ace: {
    id: 'ace',
    title: "ACE'S HARDWARE",
    qualities: ['LOW', 'STANDARD'],
    priceMult: 1.25,
    instant: true,
    sellsCrates: true,
    sellsBays: false,
    sellsTools: true,
  },
});

export function getShopProfile(shopId) {
  return SHOP_PROFILES[shopId] || SHOP_PROFILES.rainforest;
}

export function isInTimeStop(x, y) {
  return x >= 0 && y >= 0 && x < TIME_STOP_SIZE && y < TIME_STOP_SIZE;
}

export function findPoiAt(x, y, pois = WORLD_POIS) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  for (let i = 0; i < pois.length; i++) {
    const poi = pois[i];
    const dx = x - poi.x;
    const dy = y - poi.y;
    const r = poi.radius || WORLD_POI_RADIUS;
    if (dx * dx + dy * dy <= r * r) return poi;
  }
  return null;
}
