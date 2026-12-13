// Cedar Valley world stops. Coordinates are master-map pixels, origin top-left.

export const TIME_STOP_SIZE = 1024;
export const WORLD_TRAFFIC_COUNT = 8;
export const WORLD_LANE_OFFSET = 20;
export const WORLD_SPEED_CAP_MPH = 40;

export const WORLD_POIS = Object.freeze([
  { id: 'garage', name: 'CEDAR VALLEY GARAGE', kind: 'garage', x: 220, y: 820, radius: 78 },
  { id: 'job', name: 'THE JOB', kind: 'job', x: 760, y: 960, radius: 90 },
  { id: 'gravel', name: "GRAVEL'S MACHINE SHOP", kind: 'gravel', x: 1210, y: 500, radius: 100 },
  { id: 'dusty', name: "DUSTY'S YARD", kind: 'dusty', x: 1680, y: 1320, radius: 100 },
  { id: 'mark', name: "MARK'S PRESTIGE PARTS", kind: 'mark', x: 2160, y: 1040, radius: 100 },
  { id: 'ace', name: "ACE'S HARDWARE", kind: 'ace', x: 2520, y: 2140, radius: 100 },
  { id: 'trails', name: 'CEDAR VALLEY TRAILS', kind: 'track', cupId: 'green-circle', x: 500, y: 1868, radius: 110 },
  { id: 'valley', name: 'VALLEY BOTTOM TRACKS', kind: 'track', cupId: 'blue-square', x: 1944, y: 1580, radius: 110 },
  { id: 'teeth', name: "DEVIL'S TEETH OFFROAD", kind: 'track', cupId: 'black-diamond', x: 2712, y: 780, radius: 110 },
]);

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
    title: "MARK'S PRESTIGE PARTS",
    qualities: ['HIGH'],
    priceMult: 1,
    instant: true,
    sellsCrates: false,
    sellsBays: false,
    sellsTools: false,
  },
  ace: {
    id: 'ace',
    title: "ACE'S HARDWARE",
    qualities: ['LOW', 'STANDARD'],
    priceMult: 1.5,
    instant: true,
    sellsCrates: true,
    sellsBays: false,
    sellsTools: false,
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
    const r = poi.radius || 90;
    if (dx * dx + dy * dy <= r * r) return poi;
  }
  return null;
}
