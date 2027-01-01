// Cedar Valley world stops. Coordinates are master-map pixels, origin top-left.
// POI_PLACES is what a stop can open; where the stops are comes from mapDef.poiZones, edited in
// the map editor (Props > POI Zones). Shared by the game, the map editor and Node.

export const TIME_STOP_SIZE = 1024;
export const WORLD_TRAFFIC_COUNT = 8;
export const WORLD_LANE_OFFSET = 20;
export const WORLD_SPEED_CAP_MPH = 40;
export const WORLD_POI_RADIUS = 24;
export const POI_MIN_RADIUS = 8;
export const POI_MAX_RADIUS = 200;
export const WORLD_POI_ENTER_MPH = 1;

/** Every place a POI zone can open. `color` is its ground marker unless the zone sets its own. */
export const POI_PLACES = Object.freeze([
  { id: 'garage', name: 'CEDAR VALLEY GARAGE', kind: 'garage', color: '#4db8ff' },
  { id: 'inn', name: 'THE INN', kind: 'inn', color: '#ff8ad8' },
  { id: 'job', name: 'THE JOB', kind: 'job', color: '#ffffff' },
  { id: 'gravel', name: 'HEAVY METAL MACHINE SHOPS', kind: 'gravel', color: '#ffb02e' },
  { id: 'dusty', name: "DUSTY'S DIRTPILE", kind: 'dusty', color: '#ffb02e' },
  { id: 'mark', name: "MARK'S PRECISION PARTS", kind: 'mark', color: '#ffb02e' },
  { id: 'ace', name: "ACE'S HARDWARE", kind: 'ace', color: '#ffb02e' },
  { id: 'trails', name: 'CEDAR VALLEY TRAILS', kind: 'track', cupId: 'green-circle', color: '#7dff5a' },
  { id: 'valley', name: 'VALLEY BOTTOM TRACKS', kind: 'track', cupId: 'blue-square', color: '#7dff5a' },
  { id: 'teeth', name: "DEVIL'S TEETH OFFROAD", kind: 'track', cupId: 'black-diamond', color: '#7dff5a' },
]);

/** Places the player spawns at or is sent home to: a map always has a stop for each. */
export const REQUIRED_POI_PLACES = Object.freeze(['garage', 'inn']);

export function getPoiPlace(placeId) {
  return POI_PLACES.find((p) => p.id === placeId) || null;
}

export const POI_ZONE_DEFAULTS = Object.freeze({
  place: 'garage',
  radius: WORLD_POI_RADIUS,
  marker: true, // draw the ring on the ground
  color: '', // '#rrggbb', or '' for the place's own colour
});

const COLOR_RE = /^#[0-9a-f]{6}$/i;

/** One clean entry of mapDef.poiZones. The id may be '' (ensureMapDoodads then assigns one). */
export function normalizePoiZone(def) {
  const d = def && typeof def === 'object' ? def : {};
  const num = (v, fallback) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fallback);
  const r1 = (v) => Math.round(v * 10) / 10;
  return {
    id: typeof d.id === 'string' ? d.id.trim().slice(0, 40) : '',
    place: getPoiPlace(d.place) ? d.place : POI_ZONE_DEFAULTS.place,
    x: r1(num(d.x, 0)),
    y: r1(num(d.y, 0)),
    radius: r1(Math.min(POI_MAX_RADIUS, Math.max(POI_MIN_RADIUS, num(d.radius, POI_ZONE_DEFAULTS.radius)))),
    marker: d.marker !== false,
    color: COLOR_RE.test(d.color || '') ? d.color.toLowerCase() : '',
  };
}

/** A zone joined with the place it opens: the POI object the game works with. */
export function poiFromZone(def) {
  const zone = normalizePoiZone(def);
  const place = getPoiPlace(zone.place);
  return Object.freeze({
    id: zone.id,
    placeId: place.id,
    name: place.name,
    kind: place.kind,
    ...(place.cupId ? { cupId: place.cupId } : {}),
    x: zone.x,
    y: zone.y,
    radius: zone.radius,
    marker: zone.marker,
    color: zone.color || place.color,
  });
}

/** The original layout, used for a map without zones of its own. */
export const WORLD_POIS = Object.freeze([
  ['garage', 800, 1052],
  ['inn', 1861, 1516],
  ['job', 760, 960],
  ['gravel', 1375, 1568],
  ['dusty', 2590, 1184],
  ['mark', 1950, 862],
  ['ace', 2272, 1632],
  ['trails', 2854, 360],
  ['valley', 2756, 2928],
  ['teeth', 287, 2848],
].map(([place, x, y]) => poiFromZone({ id: place, place, x, y })));

/**
 * The stops of a map. Without zones it is the original layout; a missing garage or Inn is put
 * back at its original spot, because the player spawns there and has to be able to get home.
 * Returns new objects on every call: keep the list for a whole drive, stops are compared by identity.
 */
export function resolveWorldPois(mapDef) {
  const zones = mapDef && Array.isArray(mapDef.poiZones) ? mapDef.poiZones : [];
  if (zones.length === 0) return WORLD_POIS;
  const used = new Set();
  const uniqueId = (wanted) => {
    let id = wanted;
    for (let n = 2; used.has(id); n++) id = `${wanted}-${n}`;
    used.add(id);
    return id;
  };
  const pois = zones.map((z) => {
    const zone = normalizePoiZone(z);
    return poiFromZone({ ...zone, id: uniqueId(zone.id || 'poi') });
  });
  for (const placeId of REQUIRED_POI_PLACES) {
    if (pois.some((p) => p.placeId === placeId)) continue;
    const original = WORLD_POIS.find((p) => p.placeId === placeId);
    pois.push(Object.freeze({ ...original, id: uniqueId(placeId) }));
  }
  return pois;
}

/** The stop for a place; with several, the first in the list is where the player spawns. */
export function findPoiForPlace(placeId, pois = WORLD_POIS) {
  return pois.find((p) => p.placeId === placeId) || null;
}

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
