// Shared rallycross track definitions used by both the PNG asset generator
// and the runtime game (AI waypoints, lap progress, start grid, 6 maps).

export const TRACK_SIZE = 1024;
export const TRACK_HALF_WIDTH = 46;
export const WALL_OFFSET = 76; // Distance from centerline to outer barrier
export const WALL_THICKNESS = 9; // Width of the physical car-height barrier wall
export const WALL_HEIGHT = 7.5;  // Roughly as tall as the lifted offroad SUV
export const MAX_TERRAIN_HEIGHT = 44; // World units for white (255) in track-height.png

// Default map control points (kept exported for compatibility)
export const TRACK_CONTROL_POINTS = [
  { x: 220, y: 660 },
  { x: 220, y: 420 },
  { x: 235, y: 215 },
  { x: 380, y: 135 },
  { x: 600, y: 150 },
  { x: 785, y: 210 },
  { x: 855, y: 365 },
  { x: 735, y: 475 },
  { x: 840, y: 615 },
  { x: 830, y: 805 },
  { x: 660, y: 880 },
  { x: 515, y: 765 },
  { x: 405, y: 870 },
  { x: 255, y: 825 },
];

export const BOOST_PAD_SPOTS = [
  { t: 0.09, lateral: 0 },
  { t: 0.25, lateral: -14 },
  { t: 0.42, lateral: 10 },
  { t: 0.62, lateral: 0 },
  { t: 0.80, lateral: -12 },
  { t: 0.94, lateral: 8 },
];

export const ROCK_PATCH_SPOTS = [
  { t: 0.55, lateral: -24, radius: 18 },
  { t: 0.58, lateral: 22, radius: 16 },
  { t: 0.69, lateral: -20, radius: 20 },
  { t: 0.74, lateral: 24, radius: 18 },
  { t: 0.86, lateral: -22, radius: 19 },
  { t: 0.90, lateral: 20, radius: 17 },
];

export const DIRT_CREST_SPOTS = [
  { t: 0.645, span: 0.044, height: 6.2 },
  { t: 0.835, span: 0.042, height: 5.5 },
];

export const PIT_STRIP_SPOTS = [
  { tStart: 0.015, tEnd: 0.115, lateral: 29, halfWid: 9 },
  { tStart: 0.675, tEnd: 0.745, lateral: -27, halfWid: 9 },
];

// ---------------------------------------------------------------------------
// Cup / Tournament Classes (Low / Std / High)
// ---------------------------------------------------------------------------
export const CUP_CLASSES = {
  LOW: {
    id: 'LOW',
    label: 'LOW',
    fullLabel: 'LOW CLASS',
    quality: 'LOW',
    color: '#ff8a65',
    feeMult: 0.60,
    payoutMult: 1.00,
    botDesc: 'All bots run LOW quality parts',
  },
  STANDARD: {
    id: 'STANDARD',
    label: 'STD',
    fullLabel: 'STD CLASS',
    quality: 'STANDARD',
    color: '#9ecbff',
    feeMult: 1.00,
    payoutMult: 1.62,
    botDesc: 'All bots run STD quality parts',
  },
  HIGH: {
    id: 'HIGH',
    label: 'HIGH',
    fullLabel: 'HIGH CLASS',
    quality: 'HIGH',
    color: '#ffe047',
    feeMult: 1.70,
    payoutMult: 2.04,
    botDesc: 'All bots run HIGH quality parts',
  },
};

export const CUP_CLASS_LIST = [CUP_CLASSES.LOW, CUP_CLASSES.STANDARD, CUP_CLASSES.HIGH];

export function getCupClassById(id) {
  if (!id) return CUP_CLASSES.STANDARD;
  const key = String(id).toUpperCase();
  if (key === 'STD') return CUP_CLASSES.STANDARD;
  return CUP_CLASSES[key] || CUP_CLASSES.STANDARD;
}

// Trophy shown for a cup (Tournament cup cards and Trophy Room), by the highest
// class the player has won. Low -> bronze, Std -> silver, High -> gold.
export const CLASS_TROPHY_METAL = {
  LOW: 'bronze',
  STANDARD: 'silver',
  HIGH: 'gold',
};

const CUP_CLASS_CLEAR_RANK = {
  LOW: 1,
  STANDARD: 2,
  HIGH: 3,
};

function exactCupClass(id) {
  const key = String(id || '').toUpperCase();
  if (key === 'STD') return CUP_CLASSES.STANDARD;
  return CUP_CLASSES[key] || null;
}

export function sanitizeCupClears(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const cup of CUPS) {
    const src = raw[cup.id];
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    const entry = {};
    for (const cls of CUP_CLASS_LIST) {
      const n = Math.floor(Number(src[cls.id]));
      if (Number.isFinite(n) && n > 0) entry[cls.id] = Math.min(9999, n);
    }
    if (Object.keys(entry).length > 0) out[cup.id] = entry;
  }
  return out;
}

export function getHighestClearedClassId(clears, cupId) {
  const entry = clears && clears[cupId];
  if (!entry || typeof entry !== 'object') return null;
  let bestId = null;
  let bestRank = 0;
  for (const cls of CUP_CLASS_LIST) {
    const n = Math.floor(Number(entry[cls.id]));
    const rank = CUP_CLASS_CLEAR_RANK[cls.id] || 0;
    if (Number.isFinite(n) && n > 0 && rank > bestRank) {
      bestRank = rank;
      bestId = cls.id;
    }
  }
  return bestId;
}

export function addCupClear(clears, cupId, classId) {
  const cup = CUPS.find((c) => c.id === cupId);
  const cls = exactCupClass(classId);
  const next = sanitizeCupClears(clears);
  if (!cup || !cls) return next;
  const entry = { ...(next[cup.id] || {}) };
  entry[cls.id] = Math.min(9999, (Number(entry[cls.id]) || 0) + 1);
  next[cup.id] = entry;
  return next;
}

// ---------------------------------------------------------------------------
// Cup / Tournament Categories
// ---------------------------------------------------------------------------
export const BASE_CUP_ENTRY_FEE = 250;
export const BASE_CUP_PAYOUTS = [1500, 900, 500];
export const BASE_CONTEST_ENTRY_FEE = 50;
export const BASE_CONTEST_PRIZE = BASE_CONTEST_ENTRY_FEE * 3;

export const CUPS = [
  {
    id: 'green-circle',
    name: 'GREEN CIRCLE CUP',
    shortName: 'GREEN CIRCLE',
    symbol: 'CIRCLE',
    color: '#38d86b',
    badge: '7 LAPS',
    subtitle: 'All 6 original rallycross circuits — balanced terrain & classic lines (7 laps/round).',
    tournamentLaps: 7,
    cashMult: 1.0,
    aiDifficulty: 1.0,
    entryFee: BASE_CUP_ENTRY_FEE * 1,
    payouts: BASE_CUP_PAYOUTS.map((p) => p * 1),
  },
  {
    id: 'blue-square',
    name: 'BLUE SQUARE CUP',
    shortName: 'BLUE SQUARE',
    symbol: 'SQUARE',
    color: '#4da2ff',
    badge: '1.5X PRO',
    subtitle: '1.5x larger pro circuits: steep hills, rapid asphalt turns & winding low dirt lines.',
    cashMult: 2.0,
    aiDifficulty: 1.05,
    entryFee: BASE_CUP_ENTRY_FEE * 2,
    payouts: BASE_CUP_PAYOUTS.map((p) => p * 2),
  },
  {
    id: 'black-diamond',
    name: 'BLACK DIAMOND CUP',
    shortName: 'BLACK DIAMOND',
    symbol: 'DIAMOND',
    color: '#ff4d6d',
    badge: '2X EXTREME',
    subtitle: '2x scale extreme endurance & boulder-choked summits built for max-spec high-quality rigs.',
    cashMult: 4.0,
    aiDifficulty: 1.10,
    entryFee: BASE_CUP_ENTRY_FEE * 4,
    payouts: BASE_CUP_PAYOUTS.map((p) => p * 4),
  },
];

export function getCupById(id) {
  return CUPS.find((c) => c.id === id) || CUPS[0];
}

export function getTournamentLaps(cup, mapDef = null) {
  const c = typeof cup === 'string'
    ? getCupById(cup)
    : (cup || (mapDef && mapDef.cup ? getCupById(mapDef.cup) : CUPS[0]));
  if (c && Number.isFinite(c.tournamentLaps) && c.tournamentLaps > 0) {
    return c.tournamentLaps;
  }
  return (mapDef && mapDef.laps) || 3;
}

export function getCupEntryFee(cup, classId = 'STANDARD') {
  const c = typeof cup === 'string' ? getCupById(cup) : (cup || CUPS[0]);
  const cls = getCupClassById(classId);
  const base = c.entryFee || 0;
  if (cls.id === 'STANDARD') return base;
  return Math.round((base * cls.feeMult) / 25) * 25;
}

export function getCupPayouts(cup, classId = 'STANDARD') {
  const c = typeof cup === 'string' ? getCupById(cup) : (cup || CUPS[0]);
  const cls = getCupClassById(classId);
  const basePayouts = Array.isArray(c.payouts) ? c.payouts : [1500, 900, 500];
  return basePayouts.map((p) => Math.round((p * cls.payoutMult) / 5) * 5);
}

export function getTournamentPayout(cup, overallRank, classId = 'STANDARD') {
  const c = typeof cup === 'string' ? getCupById(cup) : (cup || CUPS[0]);
  const rank = Math.max(1, Number(overallRank) || 6);
  const payouts = getCupPayouts(c, classId);
  if (rank <= 3 && Number.isFinite(payouts[rank - 1])) {
    return payouts[rank - 1];
  }
  return Math.round(getCupEntryFee(c, classId) / 2);
}

export function getContestEntryFee(cup, classId = 'STANDARD') {
  const c = typeof cup === 'string' ? getCupById(cup) : (cup || CUPS[0]);
  const cls = getCupClassById(classId);
  const mult = Number(c.cashMult) || 1;
  return Math.round((BASE_CONTEST_ENTRY_FEE * mult * cls.feeMult) / 5) * 5;
}

export function getContestPrize(cup, classId = 'STANDARD') {
  const c = typeof cup === 'string' ? getCupById(cup) : (cup || CUPS[0]);
  const cls = getCupClassById(classId);
  const mult = Number(c.cashMult) || 1;
  return Math.round((BASE_CONTEST_PRIZE * mult * cls.payoutMult) / 5) * 5;
}

// ---------------------------------------------------------------------------
// Complete 11-Map Roster (6 Green Circle Cup + 5 Blue Square Cup)
// ---------------------------------------------------------------------------
export const MAPS = [
  {
    id: 'canyon-rally',
    cup: 'green-circle',
    name: 'CANYON RALLYCROSS',
    badge: 'BALANCED 50/50',
    subtitle: 'Classic half asphalt, half canyon dirt & rocks.',
    size: 1024,
    laps: 3,
    trackHalfWidth: 45,
    wallOffset: 74,
    assets: {
      map: 'assets/track-map.png',
      surface: 'assets/track-surface.png',
      height: 'assets/track-height.png',
    },
    controlPoints: [
      { x: 220, y: 660 },
      { x: 220, y: 420 },
      { x: 235, y: 215 },
      { x: 380, y: 135 },
      { x: 600, y: 150 },
      { x: 785, y: 210 },
      { x: 855, y: 365 },
      { x: 735, y: 475 },
      { x: 840, y: 615 },
      { x: 830, y: 805 },
      { x: 660, y: 880 },
      { x: 515, y: 765 },
      { x: 405, y: 870 },
      { x: 255, y: 825 },
    ],
    dirtRanges: [[0.48, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: ROCK_PATCH_SPOTS,
    dirtCrests: DIRT_CREST_SPOTS,
    pitStrips: [
      { tStart: 0.015, tEnd: 0.115, lateral: 29, halfWid: 9 },
      { tStart: 0.675, tEnd: 0.745, lateral: -27, halfWid: 9 },
    ],
    parTime: 66,
    maxHeight: 88,
  },
  {
    id: 'shortcut-circuit',
    cup: 'green-circle',
    name: 'APEX SHORTCUTS',
    badge: 'ASPHALT + DIRT CUTS',
    subtitle: 'Mostly asphalt with tough rocky dirt shortcuts.',
    size: 1024,
    laps: 3,
    trackHalfWidth: 44,
    wallOffset: 74,
    assets: {
      map: 'assets/maps/shortcut-circuit-map.png',
      surface: 'assets/maps/shortcut-circuit-surface.png',
      height: 'assets/maps/shortcut-circuit-height.png',
    },
    controlPoints: [
      { x: 185, y: 700 },
      { x: 185, y: 420 },
      { x: 210, y: 170 },
      { x: 460, y: 120 },
      { x: 775, y: 145 },
      { x: 880, y: 315 },
      { x: 760, y: 460 },
      { x: 870, y: 650 },
      { x: 830, y: 865 },
      { x: 585, y: 890 },
      { x: 370, y: 865 },
      { x: 210, y: 835 },
    ],
    dirtRanges: [[0.73, 0.92]],
    branches: [
      {
        terrainMix: 0.9,
        surface: 'DIRT',
        halfWidth: 25,
        wallOffset: 44,
        rocky: true,
        crestHeight: 6.5,
        points: [
          { x: 295, y: 165, terrainMix: 0.5 },
          { x: 373.3, y: 224.9, terrainMix: 1 },
          { x: 460, y: 275, terrainMix: 1 },
          { x: 645, y: 345, terrainMix: 1 },
          { x: 740.8, y: 420.2, terrainMix: 0.5 },
        ],
      },
      {
        terrainMix: 0.9,
        surface: 'DIRT',
        halfWidth: 25,
        wallOffset: 44,
        rocky: true,
        crestHeight: 6,
        points: [
          { x: 769.9, y: 570.2 },
          { x: 741.9, y: 622.8, terrainMix: 1 },
          { x: 675, y: 685, terrainMix: 1 },
          { x: 468.5, y: 814.8, terrainMix: 1 },
          { x: 285, y: 849.8, terrainMix: 0.51 },
        ],
      },
      {
        terrainMix: 0.75,
        surface: 'DIRT_TRACK',
        halfWidth: 12,
        wallOffset: 18,
        rocky: true,
        crestHeight: 5,
        points: [
          { x: 802.4, y: 876.1 },
          { x: 723, y: 893.4, terrainMix: 0.5 },
          { x: 586.4, y: 876.6, terrainMix: 0.5 },
          { x: 443.7, y: 891.7, terrainMix: 0.5 },
          { x: 275.2, y: 855.4 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.77, lateral: -18, radius: 16 },
      { t: 0.84, lateral: 18, radius: 17 },
    ],
    dirtCrests: [
      { t: 0.81, span: 0.04, height: 5.5 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.11, lateral: 28, halfWid: 9 },
      { tStart: 0.52, tEnd: 0.59, lateral: -26, halfWid: 9 },
      { tStart: 0.35, tEnd: 0, lateral: 0, halfWid: 9, branchIdx: 2 },
    ],
    parTime: 72,
    maxHeight: 44,
  },
  {
    id: 'baja-bypass',
    cup: 'green-circle',
    name: 'BAJA BYPASS',
    badge: 'DIRT + FAST BYPASSES',
    subtitle: 'Mostly rough dirt with long high-speed asphalt bypasses.',
    size: 1024,
    laps: 3,
    trackHalfWidth: 44,
    wallOffset: 72,
    assets: {
      map: 'assets/maps/baja-bypass-map.png',
      surface: 'assets/maps/baja-bypass-surface.png',
      height: 'assets/maps/baja-bypass-height.png',
    },
    controlPoints: [
      { x: 255, y: 660 },
      { x: 255, y: 420 },
      { x: 325, y: 245, terrainMix: 1 },
      { x: 545, y: 270, terrainMix: 1 },
      { x: 670, y: 400, terrainMix: 1 },
      { x: 685, y: 585, terrainMix: 0.5 },
      { x: 565, y: 710, terrainMix: 0.5 },
      { x: 390, y: 745, terrainMix: 1 },
      { x: 265, y: 785 },
    ],
    dirtRanges: [[0.14, 0.93]],
    branches: [
      {
        terrainMix: 0,
        surface: 'PAVEMENT',
        halfWidth: 32,
        wallOffset: 54,
        points: [
          { x: 310, y: 250 },
          { x: 430, y: 110 },
          { x: 720, y: 115 },
          { x: 905, y: 265 },
          { x: 905, y: 545 },
          { x: 806.4, y: 685.6 },
          { x: 670.9, y: 643.4 },
        ],
      },
      {
        terrainMix: 0,
        surface: 'PAVEMENT',
        halfWidth: 30,
        wallOffset: 52,
        points: [
          { x: 630.2, y: 709 },
          { x: 660, y: 875 },
          { x: 440, y: 910 },
          { x: 225, y: 880 },
          { x: 241.3, y: 770.1 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.22, lateral: -16, radius: 18 },
      { t: 0.30, lateral: 18, radius: 19 },
      { t: 0.40, lateral: -14, radius: 18 },
      { t: 0.54, lateral: 16, radius: 20 },
      { t: 0.64, lateral: -18, radius: 19 },
      { t: 0.76, lateral: 14, radius: 18 },
      { t: 0.84, lateral: -16, radius: 17 },
    ],
    dirtCrests: [
      { t: 0.35, span: 0.045, height: 6.4 },
      { t: 0.60, span: 0.045, height: 6.2 },
      { t: 0.80, span: 0.04, height: 5.5 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.105, lateral: 27, halfWid: 9 },
      { tStart: 0.64, tEnd: 0.71, lateral: -26, halfWid: 9 },
    ],
    parTime: 64,
    maxHeight: 44,
  },
  {
    id: 'switchback-gorge',
    cup: 'green-circle',
    name: 'SWITCHBACK GORGE',
    badge: 'HAIRPIN HEAVEN',
    subtitle: 'Relentless hairpin turns, balanced dirt & asphalt.',
    size: 1024,
    maxHeight: 44,
    laps: 3,
    trackHalfWidth: 40,
    wallOffset: 65,
    assets: {
      map: 'assets/maps/switchback-gorge-map.png',
      surface: 'assets/maps/switchback-gorge-surface.png',
      height: 'assets/maps/switchback-gorge-height.png',
    },
    controlPoints: [
      // Start straight (west)
      { x: 155, y: 740 },
      { x: 155, y: 450 },
      { x: 160, y: 175 },
      // Hairpin 1 (north-west)
      { x: 315, y: 130 },
      { x: 350, y: 345 },
      // Hairpin 2 (mid-north)
      { x: 515, y: 375 },
      { x: 550, y: 145 },
      // Hairpin 3 (north-east)
      { x: 845, y: 150 },
      { x: 870, y: 345 },
      // Hairpin 4 (east-center — enters dirt)
      { x: 645, y: 495 },
      { x: 865, y: 635 },
      // Hairpin 5 (south-east)
      { x: 845, y: 865 },
      { x: 615, y: 865 },
      // Hairpin 6 (south-center)
      { x: 560, y: 645 },
      { x: 385, y: 645 },
      // Hairpin 7 (south-west back to start)
      { x: 355, y: 875 },
      { x: 175, y: 865 },
    ],
    dirtRanges: [[0.48, 0.95]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.56, lateral: -16, radius: 15 },
      { t: 0.68, lateral: 16, radius: 16 },
      { t: 0.80, lateral: -16, radius: 15 },
      { t: 0.88, lateral: 16, radius: 15 },
    ],
    dirtCrests: [
      { t: 0.60, span: 0.032, height: 5.2 },
      { t: 0.84, span: 0.032, height: 5.0 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.085, lateral: 25, halfWid: 8 },
      { tStart: 0.72, tEnd: 0.77, lateral: -24, halfWid: 8 },
    ],
    parTime: 84,
  },
  {
    id: 'velocity-flats',
    cup: 'green-circle',
    name: 'VELOCITY FLATS',
    badge: 'TOP-SPEED STRAIGHTS',
    subtitle: 'Long high-speed straightaways, balanced dirt & asphalt.',
    size: 1024,
    maxHeight: 44,
    laps: 3,
    trackHalfWidth: 48,
    wallOffset: 78,
    assets: {
      map: 'assets/maps/velocity-flats-map.png',
      surface: 'assets/maps/velocity-flats-surface.png',
      height: 'assets/maps/velocity-flats-height.png',
    },
    controlPoints: [
      // Massive West Asphalt Straight
      { x: 155, y: 780 },
      { x: 155, y: 480 },
      { x: 155, y: 190 },
      // Fast North Asphalt Straight
      { x: 260, y: 135 },
      { x: 530, y: 135 },
      { x: 820, y: 140 },
      // Sweeping East Corner into Fast Canyon Straight
      { x: 880, y: 260 },
      { x: 880, y: 520 },
      { x: 880, y: 790 },
      // Long South Canyon Straight back to West
      { x: 760, y: 880 },
      { x: 500, y: 880 },
      { x: 245, y: 875 },
    ],
    dirtRanges: [[0.48, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.54, lateral: 22, radius: 17 },
      { t: 0.65, lateral: -22, radius: 18 },
      { t: 0.77, lateral: 22, radius: 18 },
      { t: 0.87, lateral: -22, radius: 17 },
    ],
    dirtCrests: [
      { t: 0.61, span: 0.04, height: 5.4 },
      { t: 0.83, span: 0.04, height: 5.4 },
    ],
    pitStrips: [
      { tStart: 0.02, tEnd: 0.12, lateral: 30, halfWid: 9 },
      { tStart: 0.71, tEnd: 0.79, lateral: -30, halfWid: 9 },
    ],
    parTime: 64,
  },
  {
    id: 'endurance-ring',
    cup: 'green-circle',
    name: 'GRAND ENDURANCE',
    badge: 'LARGE ENDURANCE',
    subtitle: 'Massive 1.5x circuit built to test pit strategy & stamina.',
    size: 1536,
    maxHeight: 44,
    laps: 3,
    trackHalfWidth: 48,
    wallOffset: 78,
    assets: {
      map: 'assets/maps/endurance-ring-map.png',
      surface: 'assets/maps/endurance-ring-surface.png',
      height: 'assets/maps/endurance-ring-height.png',
    },
    controlPoints: [
      // Grand Start Straight (west-south heading north)
      { x: 210, y: 1120 },
      { x: 210, y: 740 },
      { x: 215, y: 340 },
      // North-west high-speed sweeper
      { x: 350, y: 165 },
      { x: 680, y: 175 },
      // Technical northern asphalt S-bends
      { x: 840, y: 345 },
      { x: 1050, y: 195 },
      { x: 1320, y: 240 },
      // East ridge plunge into dirt endurance half
      { x: 1365, y: 520 },
      { x: 1155, y: 680 },
      { x: 1350, y: 895 },
      // Southern canyon rock basin & wide switchbacks
      { x: 1320, y: 1245 },
      { x: 1040, y: 1360 },
      { x: 825, y: 1150 },
      { x: 640, y: 1355 },
      { x: 360, y: 1340 },
      { x: 225, y: 1260 },
    ],
    dirtRanges: [[0.48, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.52, lateral: -22, radius: 20 },
      { t: 0.59, lateral: 22, radius: 20 },
      { t: 0.66, lateral: -20, radius: 21 },
      { t: 0.73, lateral: 24, radius: 20 },
      { t: 0.80, lateral: -22, radius: 21 },
      { t: 0.87, lateral: 22, radius: 19 },
      { t: 0.92, lateral: -20, radius: 18 },
    ],
    dirtCrests: [
      { t: 0.55, span: 0.032, height: 6.4 },
      { t: 0.71, span: 0.032, height: 6.0 },
      { t: 0.86, span: 0.032, height: 5.8 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.085, lateral: 30, halfWid: 9 },
      { tStart: 0.45, tEnd: 0.50, lateral: -29, halfWid: 9 },
      { tStart: 0.75, tEnd: 0.805, lateral: 29, halfWid: 9 },
    ],
    parTime: 113,
  },

  // -------------------------------------------------------------------------
  // BLUE SQUARE CUP (5 Pro 1.5x Circuits — Steep Hills, Aggressive Turns,
  // Winding Low Dirt Channels, High-Speed Asphalt Straights & Rapid Turns)
  // -------------------------------------------------------------------------
  {
    id: 'razor-shortcuts',
    cup: 'blue-square',
    name: 'RAZOR SHORTCUTS',
    badge: '1.5X ASPHALT + DIRT CUTS',
    subtitle: '1.5x asphalt straights & sharp chicanes with steep rocky dirt shortcuts.',
    size: 1536,
    maxHeight: 68,
    laps: 3,
    trackHalfWidth: 46,
    wallOffset: 76,
    bankScale: 1.4,
    hillBase: 16,
    hills: [
      { t: 0.16, span: 0.12, height: 18 },
      { t: 0.36, span: 0.13, height: 22 },
      { t: 0.58, span: 0.12, height: 20 },
      { t: 0.82, span: 0.14, height: 19 },
    ],
    dirtLowChannel: { amp: 0.72, freq: 14, phase: 0.4, channelWidth: 0.25, moundHeight: 7.4 },
    assets: {
      map: 'assets/maps/razor-shortcuts-map.png',
      surface: 'assets/maps/razor-shortcuts-surface.png',
      height: 'assets/maps/razor-shortcuts-height.png',
    },
    controlPoints: [
      // Long west asphalt straightaway
      { x: 215, y: 1100 },
      { x: 215, y: 660 },
      { x: 230, y: 230 },
      // Rapid northern asphalt chicane & outer speed loop (Shortcut A cuts below!)
      { x: 520, y: 150 },
      { x: 740, y: 290 },
      { x: 960, y: 155 },
      { x: 1320, y: 195 },
      { x: 1365, y: 455 },
      { x: 1135, y: 615 },
      // Aggressive mid-east rapid bend into wide south-east loop (Shortcut B cuts across!)
      { x: 1365, y: 845 },
      { x: 1340, y: 1210 },
      { x: 1125, y: 1365 },
      // Southern dirt canyon with winding low channel
      { x: 845, y: 1370 },
      { x: 645, y: 1200 },
      { x: 430, y: 1365 },
      { x: 235, y: 1300 },
    ],
    dirtRanges: [[0.72, 0.92]],
    branches: [
      {
        // Steep rocky dirt shortcut across the northern asphalt chicane loop
        surface: 'DIRT',
        halfWidth: 28,
        wallOffset: 48,
        rocky: true,
        crestHeight: 13.5,
        windingLow: true,
        points: [
          { x: 375, y: 185 },
          { x: 635, y: 410 },
          { x: 895, y: 495 },
          { x: 1145, y: 610 },
        ],
      },
      {
        // Steep rocky dirt shortcut across the south-east hairpin
        surface: 'DIRT',
        halfWidth: 28,
        wallOffset: 48,
        rocky: true,
        crestHeight: 12.5,
        windingLow: true,
        points: [
          { x: 1230, y: 715 },
          { x: 1035, y: 945 },
          { x: 855, y: 1095 },
          { x: 655, y: 1205 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.76, lateral: -22, radius: 18 },
      { t: 0.81, lateral: 22, radius: 18 },
      { t: 0.87, lateral: -20, radius: 19 },
    ],
    dirtCrests: [
      { t: 0.79, span: 0.042, height: 10.5 },
      { t: 0.88, span: 0.038, height: 9.2 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.095, lateral: 29, halfWid: 9 },
      { tStart: 0.50, tEnd: 0.56, lateral: -28, halfWid: 9 },
    ],
    parTime: 97,
  },
  {
    id: 'diablo-bypass',
    cup: 'blue-square',
    name: 'DIABLO BYPASS',
    badge: '1.5X DIRT + PRO BYPASSES',
    subtitle: '1.5x brutal winding canyon dirt with steep hills & fast technical asphalt bypasses.',
    size: 1536,
    maxHeight: 68,
    laps: 3,
    trackHalfWidth: 46,
    wallOffset: 74,
    bankScale: 1.4,
    hillBase: 16,
    hills: [
      { t: 0.24, span: 0.13, height: 22 },
      { t: 0.46, span: 0.14, height: 25 },
      { t: 0.68, span: 0.13, height: 21 },
      { t: 0.85, span: 0.11, height: 17 },
    ],
    dirtLowChannel: { amp: 0.76, freq: 16, phase: 1.1, channelWidth: 0.24, moundHeight: 8.2 },
    assets: {
      map: 'assets/maps/diablo-bypass-map.png',
      surface: 'assets/maps/diablo-bypass-surface.png',
      height: 'assets/maps/diablo-bypass-height.png',
    },
    controlPoints: [
      { x: 350, y: 1040 },
      { x: 350, y: 630 },
      { x: 445, y: 375 },
      { x: 590, y: 337.6, halfWidth: 68, wallOffset: 74, terrainMix: 0.4 },
      { x: 749.9, y: 414.2, halfWidth: 84, wallOffset: 114, terrainMix: 1 },
      { x: 943.5, y: 598.9, halfWidth: 83, wallOffset: 128, terrainMix: 1 },
      { x: 1063.6, y: 911.6, halfWidth: 83, wallOffset: 111, terrainMix: 1 },
      { x: 964.7, y: 1018.5, halfWidth: 81, wallOffset: 103, terrainMix: 1 },
      { x: 751.1, y: 1039.8, terrainMix: 1 },
      { x: 545, y: 1085, terrainMix: 1 },
      { x: 402.1, y: 1128 },
    ],
    dirtRanges: [[0.14, 0.93]],
    branches: [
      {
        terrainMix: 0,
        surface: 'PAVEMENT',
        halfWidth: 34,
        wallOffset: 56,
        crestHeight: 14,
        points: [
          { x: 424.5, y: 356.6 },
          { x: 473.3, y: 215.5, bank: 6 },
          { x: 912.1, y: 188.2, bank: 6 },
          { x: 1141.7, y: 362.5 },
          { x: 1294.7, y: 584.6 },
          { x: 1275, y: 727.7, bank: 6 },
          { x: 1149.1, y: 799.6, bank: 3 },
        ],
      },
      {
        terrainMix: 0,
        surface: 'PAVEMENT',
        halfWidth: 34,
        wallOffset: 56,
        crestHeight: 14,
        points: [
          { x: 971.4, y: 747.7 },
          { x: 823.9, y: 723.3, bank: 6 },
          { x: 759.4, y: 872, bank: 6 },
          { x: 804.3, y: 975.6 },
        ],
      },
      {
        terrainMix: 0,
        surface: 'PAVEMENT',
        halfWidth: 34,
        wallOffset: 56,
        crestHeight: 14,
        points: [
          { x: 844.1, y: 1061 },
          { x: 851.7, y: 1188.2, bank: 6 },
          { x: 550.1, y: 1261.7 },
          { x: 373.7, y: 1232.7, bank: 6 },
          { x: 348.7, y: 1175.1 },
        ],
      },
      {
        terrainMix: 0.75,
        surface: 'DIRT_TRACK',
        halfWidth: 17,
        wallOffset: 29,
        rocky: true,
        crestHeight: 5,
        grade: { smooth: true, smoothStrength: 0.66 },
        stamped: { cutDepth: 0, smooth: true, smoothStrength: 0.66 },
        points: [
          { x: 499.8, y: 353.7, terrainMix: 0.4 },
          { x: 719, y: 331.8, terrainMix: 0.4 },
          { x: 803.2, y: 386.4, terrainMix: 0.4 },
          { x: 860.7, y: 520.3, terrainMix: 0.4 },
          { x: 923.5, y: 596.3, terrainMix: 0.4 },
          { x: 979, y: 704.4, terrainMix: 0.4 },
        ],
      },
      {
        terrainMix: 0.75,
        surface: 'DIRT_TRACK',
        halfWidth: 17,
        wallOffset: 30,
        rocky: true,
        crestHeight: 5,
        grade: { smooth: true, bank: true },
        stamped: { cutDepth: 0, smooth: true, smoothStrength: 0.5 },
        points: [
          { x: 1041.2, y: 849.8, terrainMix: 0.5 },
          { x: 987.7, y: 879.4, terrainMix: 0.5, bank: 3 },
          { x: 907.5, y: 958.3, terrainMix: 0.5, bank: 3 },
          { x: 874.5, y: 1029.3, terrainMix: 0.49 },
        ],
      },
      {
        terrainMix: 0.75,
        surface: 'DIRT_TRACK',
        halfWidth: 18,
        wallOffset: 27,
        rocky: true,
        crestHeight: 5,
        points: [
          { x: 761, y: 1016 },
          { x: 591, y: 1045.6 },
          { x: 403.6, y: 1124.5 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.21, lateral: -20, radius: 19 },
      { t: 0.29, lateral: 22, radius: 20 },
      { t: 0.39, lateral: -18, radius: 19 },
      { t: 0.52, lateral: 20, radius: 21 },
      { t: 0.63, lateral: -22, radius: 20 },
      { t: 0.75, lateral: 18, radius: 19 },
      { t: 0.84, lateral: -20, radius: 18 },
    ],
    dirtCrests: [
      { t: 0.34, span: 0.044, height: 11.5 },
      { t: 0.58, span: 0.044, height: 12.0 },
      { t: 0.79, span: 0.040, height: 10.2 },
    ],
    pitStrips: [
      { tStart: -0.015, tEnd: 0.08, lateral: 28, halfWid: 9 },
      { tStart: 0.48, tEnd: 0.55, lateral: -36, halfWid: 10 },
      { tStart: 0.35, tEnd: 0.75, lateral: -20, halfWid: 13, branchIdx: 1 },
    ],
    parTime: 118,
    structures: [],
    dummyCars: [],
    flagPoles: [],
  },
  {
    id: 'serpent-gorge',
    cup: 'blue-square',
    name: 'SERPENT GORGE',
    badge: '1.5X EXTREME HAIRPINS',
    subtitle: '1.5x relentless switchbacks, steep gorge climbs & winding low dirt lines.',
    size: 1536,
    maxHeight: 68,
    laps: 3,
    trackHalfWidth: 43,
    wallOffset: 68,
    bankScale: 1.5,
    hillBase: 15,
    hills: [
      { t: 0.14, span: 0.10, height: 19 },
      { t: 0.31, span: 0.11, height: 23 },
      { t: 0.52, span: 0.12, height: 24 },
      { t: 0.70, span: 0.11, height: 21 },
      { t: 0.87, span: 0.10, height: 18 },
    ],
    dirtLowChannel: { amp: 0.74, freq: 18, phase: 0.7, channelWidth: 0.25, moundHeight: 7.6 },
    assets: {
      map: 'assets/maps/serpent-gorge-map.png',
      surface: 'assets/maps/serpent-gorge-surface.png',
      height: 'assets/maps/serpent-gorge-height.png',
    },
    controlPoints: [
      // Explosive west asphalt straightaway
      { x: 195, y: 1160 },
      { x: 195, y: 680 },
      { x: 200, y: 215 },
      // Rapid Asphalt Hairpin 1
      { x: 420, y: 155 },
      { x: 455, y: 530 },
      // Rapid Asphalt Hairpin 2
      { x: 680, y: 565 },
      { x: 715, y: 180 },
      // Rapid Asphalt Hairpin 3
      { x: 985, y: 175 },
      { x: 1015, y: 505 },
      // Rapid Asphalt Hairpin 4 (north-east)
      { x: 1330, y: 195 },
      { x: 1365, y: 540 },
      // Dirt Half — Steep Gorge Switchbacks with winding low channel
      { x: 1015, y: 745 },
      { x: 1350, y: 945 },
      { x: 1320, y: 1330 },
      { x: 975, y: 1335 },
      { x: 910, y: 965 },
      { x: 660, y: 965 },
      { x: 605, y: 1345 },
      { x: 390, y: 1340 },
      { x: 210, y: 1320 },
    ],
    dirtRanges: [[0.48, 0.95]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.55, lateral: -18, radius: 16 },
      { t: 0.64, lateral: 18, radius: 17 },
      { t: 0.75, lateral: -18, radius: 17 },
      { t: 0.84, lateral: 18, radius: 16 },
      { t: 0.90, lateral: -17, radius: 16 },
    ],
    dirtCrests: [
      { t: 0.59, span: 0.032, height: 10.5 },
      { t: 0.77, span: 0.032, height: 11.0 },
      { t: 0.88, span: 0.030, height: 9.5 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.075, lateral: 26, halfWid: 8 },
      { tStart: 0.71, tEnd: 0.76, lateral: -26, halfWid: 8 },
    ],
    parTime: 133,
  },
  {
    id: 'velocity-ridge',
    cup: 'blue-square',
    name: 'VELOCITY RIDGE',
    badge: '1.5X STRAIGHTS + CHICANES',
    subtitle: '1.5x blistering straights, rapid asphalt chicanes & steep dirt ridges.',
    size: 1536,
    maxHeight: 180,
    laps: 3,
    trackHalfWidth: 48,
    wallOffset: 78,
    bankScale: 1.45,
    hillBase: 16,
    hills: [
      { t: 0.18, span: 0.12, height: 19 },
      { t: 0.42, span: 0.12, height: 22 },
      { t: 0.62, span: 0.15, height: 27 },
      { t: 0.83, span: 0.14, height: 23 },
    ],
    dirtLowChannel: { amp: 0.75, freq: 15, phase: 2.0, channelWidth: 0.25, moundHeight: 8.0 },
    assets: {
      map: 'assets/maps/velocity-ridge-map.png',
      surface: 'assets/maps/velocity-ridge-surface.png',
      height: 'assets/maps/velocity-ridge-height.png',
    },
    controlPoints: [
      { x: 130.5, y: 965 },
      { x: 242.3, y: 379.5 },
      { x: 508.7, y: 136.1 },
      { x: 936.4, y: 76.8 },
      { x: 1275, y: 175 },
      { x: 1365, y: 345, terrainMix: 0 },
      { x: 1117.3, y: 494.6, terrainMix: 0 },
      { x: 1364, y: 708.4, terrainMix: 0 },
      { x: 1012, y: 790.6, terrainMix: 0 },
      { x: 831.1, y: 359.7, terrainMix: 0.5 },
      { x: 531.8, y: 507.7, terrainMix: 1 },
      { x: 535.1, y: 1007.7, halfWidth: 111, wallOffset: 149, terrainMix: 1 },
      { x: 949.4, y: 1001.2, halfWidth: 103, wallOffset: 140, terrainMix: 1 },
      { x: 1278.5, y: 1343.2, halfWidth: 108, wallOffset: 137, terrainMix: 1 },
      { x: 521.9, y: 1359.7, halfWidth: 100, wallOffset: 134, terrainMix: 1 },
      { x: 173.2, y: 1261, terrainMix: 0.5 },
    ],
    dirtRanges: [[0.48, 0.96]],
    branches: [
      {
        terrainMix: 0.75,
        surface: 'DIRT_TRACK',
        halfWidth: 26,
        wallOffset: 44,
        rocky: true,
        crestHeight: 5,
        grade: { smooth: true },
        points: [
          { x: 1372.4, y: 759.9, wallOffset: 18, terrainMix: 1 },
          { x: 1337.3, y: 859.2, wallOffset: 18, terrainMix: 1 },
          { x: 1389.9, y: 1252.6, wallOffset: 18, terrainMix: 1 },
        ],
      },
      {
        terrainMix: 0.51,
        surface: 'DIRT_TRACK',
        halfWidth: 12,
        wallOffset: 36,
        crestHeight: 5,
        grade: { smooth: true, smoothStrength: 0.51, cutDepth: 4.5, cutTaper: 76 },
        stamped: { cutDepth: 4.5, smooth: true, smoothStrength: 0.51 },
        points: [
          { x: 454.4, y: 710.3 },
          { x: 469.7, y: 976.8 },
          { x: 581.2, y: 1121.3 },
          { x: 712.1, y: 1015.6 },
          { x: 817.8, y: 1061.3 },
          { x: 953.5, y: 1036.1 },
          { x: 1123.8, y: 1129.1 },
          { x: 1254.8, y: 1334.2 },
          { x: 1086.6, y: 1449.6 },
          { x: 912.5, y: 1329.5 },
          { x: 836.7, y: 1409.9 },
          { x: 617.5, y: 1324.7 },
          { x: 461.3, y: 1398.9 },
          { x: 252.9, y: 1320.8 },
          { x: 202.3, y: 1281.3 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.54, lateral: 24, radius: 19 },
      { t: 0.64, lateral: -24, radius: 20 },
      { t: 0.74, lateral: 24, radius: 19 },
      { t: 0.84, lateral: -24, radius: 20 },
      { t: 0.91, lateral: 22, radius: 18 },
    ],
    dirtCrests: [
      { t: 0.58, span: 0.042, height: 11.5 },
      { t: 0.78, span: 0.042, height: 11.0 },
      { t: 0.89, span: 0.036, height: 9.5 },
    ],
    pitStrips: [
      { tStart: -0.04, tEnd: 0.06, lateral: -30, halfWid: 9 },
      { tStart: 0.7, tEnd: 0.75, lateral: -50, halfWid: 15 },
    ],
    parTime: 105,
    grade: null,
    structures: [],
    dummyCars: [],
    flagPoles: [],
  },
  {
    id: 'hourglass-pass',
    cup: 'blue-square',
    name: 'HOURGLASS PASS',
    badge: '1.5X RAMP CROSSING',
    subtitle: '1.5x hourglass circuit: narrow center dirt pass jumped by an asphalt pit-strip ramp.',
    size: 1536,
    maxHeight: 68,
    laps: 3,
    trackHalfWidth: 46,
    wallOffset: 76,
    bankScale: 1.45,
    hillBase: 16,
    waveScale: 0,
    hills: [
      { t: 0.09, span: 0.10, height: 18 },
      { t: 0.42, span: 0.11, height: 21 },
      { t: 0.56, span: 0.11, height: 20 },
      { t: 0.90, span: 0.10, height: 17 },
    ],
    dirtLowChannel: { amp: 0.68, freq: 14, phase: 0.6, channelWidth: 0.26, moundHeight: 7.0 },
    widthZones: [
      // Very narrow dirt road passing straight through the hourglass center
      { tStart: 0.20, tEnd: 0.30, fade: 0.025, halfWidth: 16, wallOffset: 30 },
    ],
    overpassRamps: [
      {
        underRange: [0.18, 0.32],
        overRange: [0.68, 0.82],
        rampStartT: 0.706,
        crossT: 0.750,
        rampHeight: 18.0,
        underHalfWidth: 16,
      },
    ],
    assets: {
      map: 'assets/maps/hourglass-pass-map.png',
      surface: 'assets/maps/hourglass-pass-surface.png',
      height: 'assets/maps/hourglass-pass-height.png',
    },
    controlPoints: [
      // Bottom straight (Start/Finish at t = 0, heading East)
      { x: 768, y: 1350 },
      { x: 1090, y: 1350 },
      // SE corner of bottom hourglass bulb
      { x: 1310, y: 1255 },
      { x: 1270, y: 1045 },
      // SE -> NW diagonal: narrows into the very narrow center dirt road
      { x: 1020, y: 1020 },
      { x: 890, y: 890 },
      { x: 768, y: 768 },
      { x: 646, y: 646 },
      { x: 516, y: 516 },
      // NW corner of top hourglass bulb
      { x: 266, y: 490 },
      { x: 226, y: 280 },
      // Wide top straight of hourglass
      { x: 446, y: 186 },
      { x: 768, y: 186 },
      { x: 1090, y: 186 },
      // NE corner of top hourglass bulb bending back to center
      { x: 1310, y: 280 },
      { x: 1270, y: 490 },
      // NE -> SW diagonal: asphalt ramp + pit strip jumping OVER the narrow dirt road
      { x: 1020, y: 516 },
      { x: 890, y: 646 },
      { x: 768, y: 768 },
      { x: 646, y: 890 },
      { x: 516, y: 1020 },
      // SW corner of bottom hourglass bulb back to start straight
      { x: 266, y: 1045 },
      { x: 226, y: 1255 },
      { x: 446, y: 1350 },
    ],
    dirtRanges: [[0.14, 0.44]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.16, lateral: -20, radius: 17 },
      { t: 0.35, lateral: 20, radius: 18 },
      { t: 0.40, lateral: -20, radius: 18 },
    ],
    dirtCrests: [
      { t: 0.37, span: 0.036, height: 9.0 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.075, lateral: 29, halfWid: 9 },
      // Pit strip going directly up the asphalt ramp over the narrow dirt road!
      { tStart: 0.708, tEnd: 0.746, lateral: 0, halfWid: 11 },
    ],
    parTime: 111,
  },
  {
    id: 'titan-endurance',
    cup: 'blue-square',
    name: 'TITAN ENDURANCE',
    badge: '1.5X COLOSSAL ENDURANCE',
    subtitle: 'Colossal 2304px marathon of towering climbs, rapid turns & winding dirt basins.',
    size: 2304,
    maxHeight: 72,
    laps: 3,
    trackHalfWidth: 50,
    wallOffset: 80,
    bankScale: 1.5,
    hillBase: 16,
    hills: [
      { t: 0.14, span: 0.10, height: 22 },
      { t: 0.30, span: 0.11, height: 26 },
      { t: 0.46, span: 0.10, height: 24 },
      { t: 0.62, span: 0.12, height: 29 },
      { t: 0.78, span: 0.11, height: 26 },
      { t: 0.91, span: 0.09, height: 21 },
    ],
    dirtLowChannel: { amp: 0.76, freq: 20, phase: 0.3, channelWidth: 0.24, moundHeight: 8.6 },
    assets: {
      map: 'assets/maps/titan-endurance-map.png',
      surface: 'assets/maps/titan-endurance-surface.png',
      height: 'assets/maps/titan-endurance-height.png',
    },
    controlPoints: [
      // Colossal West Asphalt Straightaway
      { x: 280, y: 1740 },
      { x: 280, y: 1140 },
      { x: 285, y: 480 },
      // High-speed NW sweeper into rapid double asphalt chicanes
      { x: 485, y: 220 },
      { x: 930, y: 225 },
      { x: 1120, y: 495 },
      { x: 1365, y: 230 },
      { x: 1645, y: 480 },
      { x: 1965, y: 245 },
      // East ridge plunge & rapid S-curve into dirt endurance half
      { x: 2080, y: 630 },
      { x: 1745, y: 870 },
      { x: 2065, y: 1150 },
      // Towering southern dirt mountain switchbacks & winding canyon floor
      { x: 2040, y: 1650 },
      { x: 1845, y: 2040 },
      { x: 1465, y: 2045 },
      { x: 1345, y: 1615 },
      { x: 1055, y: 1615 },
      { x: 940, y: 2045 },
      { x: 525, y: 2025 },
      { x: 305, y: 1925 },
    ],
    dirtRanges: [[0.48, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.52, lateral: -24, radius: 22 },
      { t: 0.58, lateral: 24, radius: 22 },
      { t: 0.65, lateral: -22, radius: 23 },
      { t: 0.72, lateral: 24, radius: 22 },
      { t: 0.79, lateral: -24, radius: 23 },
      { t: 0.86, lateral: 24, radius: 21 },
      { t: 0.92, lateral: -22, radius: 20 },
    ],
    dirtCrests: [
      { t: 0.56, span: 0.032, height: 12.5 },
      { t: 0.70, span: 0.032, height: 12.0 },
      { t: 0.85, span: 0.032, height: 11.5 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.080, lateral: 31, halfWid: 9 },
      { tStart: 0.44, tEnd: 0.49, lateral: -30, halfWid: 9 },
      { tStart: 0.74, tEnd: 0.795, lateral: 30, halfWid: 9 },
    ],
    parTime: 177,
  },

  // -------------------------------------------------------------------------
  // BLACK DIAMOND CUP (6 Original 2x Extreme Circuits — Towering Summits,
  // Punishing Boulder Fields, Deep Winding Dirt Channels & Marathon Length)
  // -------------------------------------------------------------------------
  {
    id: 'obsidian-basin',
    cup: 'black-diamond',
    name: 'OBSIDIAN BASIN',
    badge: '2X EXTREME BALANCED',
    subtitle: '2x scale multi-quadrant canyon weave: towering climbs, rocks & technical 50/50 split.',
    size: 2048,
    maxHeight: 92,
    laps: 3,
    trackHalfWidth: 46,
    wallOffset: 76,
    bankScale: 1.75,
    hillBase: 22,
    hills: [
      { t: 0.12, span: 0.09, height: 30 },
      { t: 0.27, span: 0.10, height: 34 },
      { t: 0.44, span: 0.09, height: 32 },
      { t: 0.60, span: 0.11, height: 38 },
      { t: 0.76, span: 0.10, height: 36 },
      { t: 0.90, span: 0.08, height: 28 },
    ],
    dirtLowChannel: { amp: 0.80, freq: 22, phase: 0.5, channelWidth: 0.23, moundHeight: 12.0 },
    assets: {
      map: 'assets/maps/obsidian-basin-map.png',
      surface: 'assets/maps/obsidian-basin-surface.png',
      height: 'assets/maps/obsidian-basin-height.png',
    },
    controlPoints: [
      // West asphalt start straight
      { x: 240, y: 1520 },
      { x: 240, y: 1020 },
      { x: 240, y: 460 },
      // NW crest into central-west asphalt bowl dip
      { x: 420, y: 200 },
      { x: 840, y: 220 },
      { x: 860, y: 740 },
      { x: 560, y: 980 },
      { x: 560, y: 1320 },
      { x: 960, y: 1260 },
      // Climb back north-east and plunge into brutal eastern dirt canyon
      { x: 1120, y: 780 },
      { x: 1200, y: 260 },
      { x: 1620, y: 210 },
      { x: 1840, y: 480 },
      { x: 1820, y: 940 },
      { x: 1440, y: 1040 },
      { x: 1820, y: 1340 },
      { x: 1780, y: 1780 },
      // Southern dirt ridge switchbacks back to start
      { x: 1360, y: 1840 },
      { x: 1200, y: 1540 },
      { x: 840, y: 1780 },
      { x: 440, y: 1840 },
      { x: 260, y: 1740 },
    ],
    dirtRanges: [[0.49, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.52, lateral: -22, radius: 22 },
      { t: 0.57, lateral: 22, radius: 23 },
      { t: 0.63, lateral: -20, radius: 24 },
      { t: 0.69, lateral: 24, radius: 22 },
      { t: 0.75, lateral: -22, radius: 24 },
      { t: 0.81, lateral: 22, radius: 23 },
      { t: 0.87, lateral: -22, radius: 22 },
      { t: 0.92, lateral: 20, radius: 21 },
    ],
    dirtCrests: [
      { t: 0.55, span: 0.032, height: 15.5 },
      { t: 0.67, span: 0.034, height: 16.5 },
      { t: 0.79, span: 0.034, height: 16.0 },
      { t: 0.90, span: 0.030, height: 14.5 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.075, lateral: 29, halfWid: 9 },
      { tStart: 0.45, tEnd: 0.50, lateral: -28, halfWid: 9 },
      { tStart: 0.72, tEnd: 0.77, lateral: 28, halfWid: 9 },
    ],
    parTime: 157,
  },
  {
    id: 'dagger-cut',
    cup: 'black-diamond',
    name: 'DAGGER CUT',
    badge: '2X ASPHALT + LETHAL CUTS',
    subtitle: '2x sprawling asphalt circuit sliced by 3 steep, boulder-choked dirt shortcuts.',
    size: 2048,
    maxHeight: 92,
    laps: 3,
    trackHalfWidth: 46,
    wallOffset: 76,
    bankScale: 1.75,
    hillBase: 22,
    hills: [
      { t: 0.14, span: 0.10, height: 28 },
      { t: 0.34, span: 0.11, height: 34 },
      { t: 0.56, span: 0.10, height: 32 },
      { t: 0.74, span: 0.10, height: 35 },
      { t: 0.88, span: 0.09, height: 30 },
    ],
    dirtLowChannel: { amp: 0.80, freq: 20, phase: 1.3, channelWidth: 0.22, moundHeight: 12.2 },
    assets: {
      map: 'assets/maps/dagger-cut-map.png',
      surface: 'assets/maps/dagger-cut-surface.png',
      height: 'assets/maps/dagger-cut-height.png',
    },
    controlPoints: [
      // Long west asphalt straightaway
      { x: 210, y: 1560 },
      { x: 210, y: 980 },
      { x: 220, y: 380 },
      // Wide northern outer asphalt speed arc (Shortcut 1 cuts across interior!)
      { x: 420, y: 185 },
      { x: 920, y: 180 },
      { x: 1460, y: 185 },
      { x: 1820, y: 340 },
      { x: 1845, y: 740 },
      { x: 1540, y: 860 },
      // Deep south-east asphalt loop (Shortcut 2 cuts across the neck!)
      { x: 1840, y: 1090 },
      { x: 1840, y: 1560 },
      { x: 1560, y: 1855 },
      { x: 1120, y: 1840 },
      { x: 1060, y: 1420 },
      // South-west horseshoe (Shortcut 3 cuts directly to final straight!)
      { x: 760, y: 1420 },
      { x: 760, y: 1840 },
      { x: 400, y: 1845 },
      { x: 220, y: 1740 },
    ],
    dirtRanges: [[0.78, 0.94]],
    branches: [
      {
        // Shortcut 1: steep rocky canyon cut beneath the massive northern loop
        surface: 'DIRT',
        halfWidth: 28,
        wallOffset: 48,
        rocky: true,
        crestHeight: 17.5,
        windingLow: true,
        points: [
          { x: 340, y: 260 },
          { x: 760, y: 520 },
          { x: 1220, y: 580 },
          { x: 1560, y: 830 },
        ],
      },
      {
        // Shortcut 2: lethal rocky plunge across the south-east hairpin loop
        surface: 'DIRT',
        halfWidth: 28,
        wallOffset: 48,
        rocky: true,
        crestHeight: 18.0,
        windingLow: true,
        points: [
          { x: 1620, y: 920 },
          { x: 1420, y: 1200 },
          { x: 1220, y: 1360 },
          { x: 1080, y: 1440 },
        ],
      },
      {
        // Shortcut 3: boulder-strewn diagonal across the south-west horseshoe
        surface: 'DIRT',
        halfWidth: 28,
        wallOffset: 48,
        rocky: true,
        crestHeight: 16.5,
        windingLow: true,
        points: [
          { x: 840, y: 1420 },
          { x: 600, y: 1480 },
          { x: 390, y: 1580 },
          { x: 220, y: 1680 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.80, lateral: -22, radius: 22 },
      { t: 0.85, lateral: 22, radius: 23 },
      { t: 0.90, lateral: -20, radius: 22 },
    ],
    dirtCrests: [
      { t: 0.83, span: 0.036, height: 16.0 },
      { t: 0.91, span: 0.032, height: 15.0 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.075, lateral: 29, halfWid: 9 },
      { tStart: 0.50, tEnd: 0.55, lateral: -28, halfWid: 9 },
    ],
    parTime: 89,
  },
  {
    id: 'cinder-bypass',
    cup: 'black-diamond',
    name: 'CINDER BYPASS',
    badge: '2X DIRT + OUTER BYPASSES',
    subtitle: '2x brutal volcanic dirt spine ringed by 3 sweeping outer asphalt bypasses.',
    size: 2048,
    maxHeight: 94,
    laps: 3,
    trackHalfWidth: 46,
    wallOffset: 74,
    bankScale: 1.75,
    hillBase: 24,
    hills: [
      { t: 0.25, span: 0.11, height: 32 },
      { t: 0.42, span: 0.11, height: 36 },
      { t: 0.60, span: 0.11, height: 36 },
      { t: 0.78, span: 0.11, height: 35 },
      { t: 0.91, span: 0.08, height: 28 },
    ],
    dirtLowChannel: { amp: 0.82, freq: 24, phase: 2.1, channelWidth: 0.22, moundHeight: 13.0 },
    assets: {
      map: 'assets/maps/cinder-bypass-map.png',
      surface: 'assets/maps/cinder-bypass-surface.png',
      height: 'assets/maps/cinder-bypass-height.png',
    },
    controlPoints: [
      // Short asphalt launch into volcanic dirt spine
      { x: 520, y: 1440 },
      { x: 520, y: 1020 },
      // Central-north dirt climb & rock basin
      { x: 540, y: 600 },
      { x: 860, y: 520 },
      { x: 1120, y: 740 },
      { x: 1420, y: 560 },
      // Central-east dirt ridge descent
      { x: 1500, y: 940 },
      { x: 1240, y: 1160 },
      { x: 1460, y: 1460 },
      // Central-south dirt return
      { x: 1140, y: 1540 },
      { x: 860, y: 1340 },
      { x: 640, y: 1540 },
    ],
    dirtRanges: [[0.10, 0.94]],
    branches: [
      {
        // North outer smooth asphalt bypass for low-durability / high-speed cars
        surface: 'PAVEMENT',
        halfWidth: 34,
        wallOffset: 56,
        rocky: false,
        crestHeight: 11.0,
        boostSpots: [],
        points: [
          { x: 530, y: 630 },
          { x: 420, y: 230 },
          { x: 860, y: 185 },
          { x: 1320, y: 200 },
          { x: 1680, y: 260 },
          { x: 1440, y: 580 },
        ],
      },
      {
        // East outer smooth asphalt bypass
        surface: 'PAVEMENT',
        halfWidth: 34,
        wallOffset: 56,
        rocky: false,
        crestHeight: 12.0,
        boostSpots: [],
        points: [
          { x: 1490, y: 890 },
          { x: 1850, y: 780 },
          { x: 1870, y: 1200 },
          { x: 1820, y: 1620 },
          { x: 1470, y: 1470 },
        ],
      },
      {
        // South-west outer smooth asphalt bypass
        surface: 'PAVEMENT',
        halfWidth: 34,
        wallOffset: 56,
        rocky: false,
        crestHeight: 10.5,
        boostSpots: [],
        points: [
          { x: 1160, y: 1530 },
          { x: 1060, y: 1860 },
          { x: 620, y: 1875 },
          { x: 220, y: 1760 },
          { x: 230, y: 1380 },
          { x: 520, y: 1430 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.16, lateral: -22, radius: 22 },
      { t: 0.24, lateral: 22, radius: 23 },
      { t: 0.33, lateral: -20, radius: 24 },
      { t: 0.43, lateral: 22, radius: 23 },
      { t: 0.53, lateral: -22, radius: 24 },
      { t: 0.63, lateral: 22, radius: 24 },
      { t: 0.73, lateral: -20, radius: 23 },
      { t: 0.82, lateral: 22, radius: 22 },
      { t: 0.89, lateral: -20, radius: 22 },
    ],
    dirtCrests: [
      { t: 0.21, span: 0.036, height: 16.0 },
      { t: 0.40, span: 0.038, height: 17.0 },
      { t: 0.60, span: 0.036, height: 16.5 },
      { t: 0.80, span: 0.036, height: 15.5 },
    ],
    pitStrips: [
      { tStart: 0.01, tEnd: 0.075, lateral: 28, halfWid: 9 },
      { tStart: 0.48, tEnd: 0.54, lateral: -28, halfWid: 9 },
      { tStart: 0.77, tEnd: 0.83, lateral: 28, halfWid: 9 },
    ],
    parTime: 122,
  },
  {
    id: 'fang-switchbacks',
    cup: 'black-diamond',
    name: 'FANG SWITCHBACKS',
    badge: '2X DRIFT LABYRINTH',
    subtitle: '2x relentless 14-hairpin drift labyrinth across steep asphalt & dirt switchbacks.',
    size: 2048,
    maxHeight: 110,
    laps: 3,
    trackHalfWidth: 43,
    wallOffset: 70,
    bankScale: 1.85,
    hillBase: 22,
    hills: [
      { t: 0.10, span: 0.08, height: 28 },
      { t: 0.24, span: 0.09, height: 32 },
      { t: 0.39, span: 0.09, height: 34 },
      { t: 0.55, span: 0.09, height: 36 },
      { t: 0.71, span: 0.09, height: 35 },
      { t: 0.86, span: 0.09, height: 32 },
    ],
    dirtLowChannel: { amp: 0.78, freq: 26, phase: 0.9, channelWidth: 0.23, moundHeight: 11.5 },
    assets: {
      map: 'assets/maps/fang-switchbacks-map.png',
      surface: 'assets/maps/fang-switchbacks-surface.png',
      height: 'assets/maps/fang-switchbacks-height.png',
    },
    controlPoints: [
      { x: 190, y: 1760 },
      { x: 190, y: 1120 },
      { x: 190, y: 240 },
      { x: 470, y: 190 },
      { x: 490, y: 820 },
      { x: 770, y: 860 },
      { x: 790, y: 200 },
      { x: 1070, y: 190 },
      { x: 1090, y: 820 },
      { x: 1370, y: 860 },
      { x: 1390, y: 200 },
      { x: 1820, y: 210, terrainMix: 0.5 },
      { x: 1840, y: 820, terrainMix: 1 },
      { x: 1630, y: 1120, terrainMix: 1 },
      { x: 1850, y: 1440, terrainMix: 1 },
      { x: 1820, y: 1840, terrainMix: 1 },
      { x: 1460, y: 1840, terrainMix: 1 },
      { x: 1360, y: 1220, terrainMix: 1 },
      { x: 1120, y: 1200, terrainMix: 1 },
      { x: 1120, y: 1840, terrainMix: 1 },
      { x: 820, y: 1840, terrainMix: 1 },
      { x: 780, y: 1220, terrainMix: 1 },
      { x: 500, y: 1220, terrainMix: 1 },
      { x: 491, y: 1712.8, terrainMix: 1 },
      { x: 456.1, y: 1870.7, terrainMix: 0.5 },
      { x: 294.2, y: 1876.8 },
    ],
    dirtRanges: [[0.49, 0.96]],
    branches: [
      {
        terrainMix: 0.9,
        surface: 'DIRT',
        halfWidth: 12,
        wallOffset: 18,
        rocky: true,
        crestHeight: 2,
        points: [
          { x: 698.2, y: 919.5, terrainMix: 0 },
          { x: 794.7, y: 914.9, terrainMix: 1 },
          { x: 939.5, y: 916.4, terrainMix: 1 },
          { x: 1102.9, y: 914.1, terrainMix: 1 },
          { x: 1215.8, y: 928.1, terrainMix: 0 },
        ],
      },
      {
        terrainMix: 0.75,
        surface: 'DIRT_TRACK',
        halfWidth: 12,
        wallOffset: 18,
        rocky: true,
        crestHeight: 5,
        points: [
          { x: 1787.7, y: 179.6, terrainMix: 0.41 },
          { x: 1844, y: 404.2, terrainMix: 0.41 },
          { x: 1901.8, y: 571, terrainMix: 0.41 },
          { x: 1825.8, y: 728.8, terrainMix: 0.41 },
          { x: 1829.7, y: 867.1 },
          { x: 1738.2, y: 997.5 },
          { x: 1615.6, y: 1116.5 },
          { x: 1647, y: 1226.8, halfWidth: 12, wallOffset: 18 },
          { x: 1802.5, y: 1309.1 },
          { x: 1854.3, y: 1517.1 },
          { x: 1856.4, y: 1667.8 },
          { x: 1877.6, y: 1768.9 },
          { x: 1840.2, y: 1862 },
          { x: 1681.4, y: 1870.1 },
          { x: 1557, y: 1906.5 },
          { x: 1470, y: 1868.1 },
          { x: 1409.3, y: 1749.7 },
          { x: 1438.3, y: 1577.9 },
          { x: 1364.3, y: 1396.8 },
          { x: 1389.1, y: 1252.1 },
          { x: 1285.9, y: 1130.7 },
          { x: 1170.6, y: 1138.8 },
          { x: 1143.3, y: 1247 },
          { x: 1089.7, y: 1412.4 },
          { x: 1138.2, y: 1584.8 },
          { x: 1146.3, y: 1729.5 },
          { x: 1136.2, y: 1813.4 },
          { x: 1087.6, y: 1859 },
          { x: 1031.2, y: 1877.8 },
          { x: 964.2, y: 1912.6 },
          { x: 883.3, y: 1927.7 },
          { x: 816.5, y: 1864 },
          { x: 816.5, y: 1753.8 },
          { x: 807.4, y: 1668.8 },
          { x: 807.4, y: 1546.4 },
          { x: 770.3, y: 1396.8 },
          { x: 815.5, y: 1254.1 },
          { x: 743.7, y: 1159 },
          { x: 532.3, y: 1195.4 },
          { x: 454.8, y: 1410.4 },
          { x: 522.9, y: 1576 },
          { x: 485.9, y: 1736 },
        ],
      },
    ],
    boostPads: [],
    rockPatches: [
      { t: 0.53, lateral: -18, radius: 19 },
      { t: 0.60, lateral: 18, radius: 20 },
      { t: 0.67, lateral: -18, radius: 20 },
      { t: 0.74, lateral: 18, radius: 20 },
      { t: 0.81, lateral: -18, radius: 19 },
      { t: 0.88, lateral: 18, radius: 19 },
      { t: 0.93, lateral: -17, radius: 18 },
    ],
    dirtCrests: [
      { t: 0.57, span: 0.028, height: 14.5 },
      { t: 0.71, span: 0.028, height: 15.5 },
      { t: 0.85, span: 0.028, height: 14.5 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.065, lateral: 27, halfWid: 8 },
      { tStart: 0.47, tEnd: 0.51, lateral: -26, halfWid: 8 },
      { tStart: 0.76, tEnd: 0.8, lateral: 26, halfWid: 8 },
    ],
    parTime: 185,
    structures: [],
    dummyCars: [],
  },
  {
    id: 'mach-canyon',
    cup: 'black-diamond',
    name: 'MACH CANYON',
    badge: '2X MAX-SPEED STRAIGHTS',
    subtitle: '2x stacked 5th-gear asphalt drag corridors, violent braking zones & steep dirt ridge.',
    size: 2048,
    maxHeight: 92,
    laps: 3,
    trackHalfWidth: 50,
    wallOffset: 80,
    bankScale: 1.75,
    hillBase: 22,
    hills: [
      { t: 0.14, span: 0.10, height: 26 },
      { t: 0.34, span: 0.11, height: 30 },
      { t: 0.54, span: 0.11, height: 34 },
      { t: 0.72, span: 0.12, height: 38 },
      { t: 0.88, span: 0.10, height: 32 },
    ],
    dirtLowChannel: { amp: 0.80, freq: 22, phase: 1.7, channelWidth: 0.23, moundHeight: 12.2 },
    assets: {
      map: 'assets/maps/mach-canyon-map.png',
      surface: 'assets/maps/mach-canyon-surface.png',
      height: 'assets/maps/mach-canyon-height.png',
    },
    controlPoints: [
      // Straight 1: Massive West Asphalt Drag
      { x: 200, y: 1800 },
      { x: 200, y: 1000 },
      { x: 200, y: 220 },
      // Straight 2: Colossal North Asphalt Drag
      { x: 340, y: 175 },
      { x: 1080, y: 175 },
      { x: 1780, y: 185 },
      // Heavy braking hairpin into Straight 3 (Westbound Interior Asphalt Drag)
      { x: 1865, y: 360 },
      { x: 1760, y: 540 },
      { x: 1160, y: 540 },
      { x: 600, y: 540 },
      // Heavy braking hairpin into Straight 4 (Eastbound Interior Asphalt Drag)
      { x: 520, y: 740 },
      { x: 640, y: 920 },
      { x: 1240, y: 920 },
      { x: 1780, y: 920 },
      // East Dirt Ridge Descent (Straight 5)
      { x: 1865, y: 1120 },
      { x: 1865, y: 1480 },
      { x: 1840, y: 1800 },
      // South Dirt Canyon Sprint & High-Speed Dogleg (Straight 6)
      { x: 1620, y: 1865 },
      { x: 1180, y: 1865 },
      { x: 1020, y: 1460 },
      { x: 760, y: 1865 },
      { x: 340, y: 1860 },
    ],
    dirtRanges: [[0.58, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.62, lateral: 24, radius: 22 },
      { t: 0.68, lateral: -24, radius: 23 },
      { t: 0.74, lateral: 24, radius: 23 },
      { t: 0.81, lateral: -24, radius: 24 },
      { t: 0.88, lateral: 24, radius: 22 },
      { t: 0.93, lateral: -22, radius: 21 },
    ],
    dirtCrests: [
      { t: 0.65, span: 0.034, height: 16.0 },
      { t: 0.78, span: 0.036, height: 16.5 },
      { t: 0.90, span: 0.032, height: 15.0 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.075, lateral: 31, halfWid: 9 },
      { tStart: 0.52, tEnd: 0.57, lateral: -30, halfWid: 9 },
      { tStart: 0.79, tEnd: 0.84, lateral: 30, halfWid: 9 },
    ],
    parTime: 155,
  },
  {
    id: 'abyss-marathon',
    cup: 'black-diamond',
    name: 'ABYSS MARATHON',
    badge: '2X COLOSSAL ENDURANCE',
    subtitle: 'Colossal 3072px endurance gauntlet: even asphalt & dirt, massive summits & pit wars.',
    size: 3072,
    maxHeight: 96,
    laps: 3,
    trackHalfWidth: 50,
    wallOffset: 82,
    bankScale: 1.80,
    hillBase: 24,
    hills: [
      { t: 0.10, span: 0.08, height: 32 },
      { t: 0.22, span: 0.09, height: 36 },
      { t: 0.35, span: 0.09, height: 34 },
      { t: 0.48, span: 0.09, height: 38 },
      { t: 0.61, span: 0.10, height: 42 },
      { t: 0.74, span: 0.09, height: 40 },
      { t: 0.86, span: 0.09, height: 36 },
      { t: 0.95, span: 0.06, height: 28 },
    ],
    dirtLowChannel: { amp: 0.82, freq: 28, phase: 0.4, channelWidth: 0.22, moundHeight: 13.5 },
    assets: {
      map: 'assets/maps/abyss-marathon-map.png',
      surface: 'assets/maps/abyss-marathon-surface.png',
      height: 'assets/maps/abyss-marathon-height.png',
    },
    controlPoints: [
      // Sector 1: Grand West Asphalt Straight
      { x: 260, y: 2680 },
      { x: 260, y: 1780 },
      { x: 260, y: 880 },
      { x: 280, y: 320 },
      // Sector 2: Northern Asphalt Sweepers & Interior Canyon Plunge
      { x: 620, y: 240 },
      { x: 1180, y: 240 },
      { x: 1240, y: 920 },
      { x: 760, y: 1080 },
      { x: 760, y: 1520 },
      { x: 1380, y: 1520 },
      { x: 1620, y: 840 },
      { x: 1680, y: 260 },
      { x: 2300, y: 240 },
      { x: 2780, y: 340 },
      // Sector 3: East Mountain Plunge into Brutal Dirt Endurance Half
      { x: 2820, y: 940 },
      { x: 2220, y: 1060 },
      { x: 2800, y: 1500 },
      { x: 2800, y: 2120 },
      // Sector 4: Southern Abyss Dirt Basin & Switchbacks
      { x: 2760, y: 2760 },
      { x: 2240, y: 2820 },
      { x: 2100, y: 2100 },
      { x: 1660, y: 2100 },
      { x: 1560, y: 2800 },
      { x: 1060, y: 2820 },
      { x: 960, y: 2160 },
      { x: 580, y: 2180 },
      { x: 520, y: 2800 },
      { x: 280, y: 2780 },
    ],
    dirtRanges: [[0.49, 0.96]],
    branches: [],
    boostPads: [],
    rockPatches: [
      { t: 0.52, lateral: -24, radius: 24 },
      { t: 0.56, lateral: 24, radius: 25 },
      { t: 0.61, lateral: -22, radius: 25 },
      { t: 0.66, lateral: 24, radius: 24 },
      { t: 0.71, lateral: -24, radius: 25 },
      { t: 0.76, lateral: 24, radius: 24 },
      { t: 0.81, lateral: -22, radius: 25 },
      { t: 0.86, lateral: 24, radius: 24 },
      { t: 0.91, lateral: -24, radius: 23 },
      { t: 0.94, lateral: 22, radius: 22 },
    ],
    dirtCrests: [
      { t: 0.54, span: 0.026, height: 17.5 },
      { t: 0.64, span: 0.026, height: 18.0 },
      { t: 0.74, span: 0.026, height: 17.5 },
      { t: 0.84, span: 0.026, height: 17.0 },
      { t: 0.92, span: 0.024, height: 16.0 },
    ],
    pitStrips: [
      { tStart: 0.015, tEnd: 0.065, lateral: 31, halfWid: 9 },
      { tStart: 0.32, tEnd: 0.36, lateral: -30, halfWid: 9 },
      { tStart: 0.58, tEnd: 0.62, lateral: 30, halfWid: 9 },
      { tStart: 0.82, tEnd: 0.86, lateral: -30, halfWid: 9 },
    ],
    parTime: 266,
  },
];

// Intentional rain-weather mud zone designs per map (combined with deterministic
// organic/randomish puddles during asset generation into each map's *-mud.png layer).
export const RAIN_MUD_DESIGNS = {
  'canyon-rally': {
    randomCount: 14,
    strips: [
      { tStart: 0.50, tEnd: 0.57, lateral: -18, halfWid: 22 },
      { tStart: 0.78, tEnd: 0.83, lateral: 0, halfWid: 44 },
    ],
    patches: [
      { t: 0.22, lateral: -22, radius: 22, stretch: 1.5 },
      { t: 0.37, lateral: 20, radius: 20, stretch: 1.4 },
      { t: 0.62, lateral: 18, radius: 26, stretch: 1.6 },
      { t: 0.90, lateral: -14, radius: 22, stretch: 1.3 },
    ],
  },
  'shortcut-circuit': {
    randomCount: 14,
    strips: [
      { tStart: 0.76, tEnd: 0.86, lateral: 16, halfWid: 22 },
    ],
    patches: [
      { t: 0.28, lateral: -20, radius: 20, stretch: 1.5 },
      { t: 0.46, lateral: 20, radius: 22, stretch: 1.4 },
      { t: 0.64, lateral: -18, radius: 20, stretch: 1.3 },
      { t: 0.88, lateral: -12, radius: 24, stretch: 1.5 },
    ],
    branchZones: [
      { branchIdx: 0, uStart: 0.34, uEnd: 0.68, lateral: 0, halfWid: 24 },
      { branchIdx: 1, uStart: 0.28, uEnd: 0.64, lateral: 0, halfWid: 24 },
    ],
  },
  'baja-bypass': {
    randomCount: 16,
    strips: [
      { tStart: 0.27, tEnd: 0.34, lateral: 0, halfWid: 42 },
      { tStart: 0.42, tEnd: 0.49, lateral: -16, halfWid: 22 },
      { tStart: 0.64, tEnd: 0.71, lateral: 0, halfWid: 42 },
    ],
    patches: [
      { t: 0.19, lateral: 18, radius: 22, stretch: 1.5 },
      { t: 0.80, lateral: -18, radius: 26, stretch: 1.6 },
      { t: 0.89, lateral: 14, radius: 22, stretch: 1.4 },
    ],
    branchZones: [
      { branchIdx: 0, uStart: 0.78, uEnd: 0.92, lateral: 10, halfWid: 14 },
      { branchIdx: 1, uStart: 0.12, uEnd: 0.26, lateral: -10, halfWid: 14 },
    ],
  },
  'switchback-gorge': {
    randomCount: 14,
    strips: [
      { tStart: 0.58, tEnd: 0.64, lateral: 0, halfWid: 36 },
      { tStart: 0.82, tEnd: 0.88, lateral: 14, halfWid: 20 },
    ],
    patches: [
      { t: 0.18, lateral: -18, radius: 20, stretch: 1.4 },
      { t: 0.31, lateral: 18, radius: 20, stretch: 1.4 },
      { t: 0.42, lateral: -16, radius: 19, stretch: 1.3 },
      { t: 0.52, lateral: 16, radius: 22, stretch: 1.5 },
      { t: 0.68, lateral: -18, radius: 22, stretch: 1.4 },
    ],
  },
  'velocity-flats': {
    randomCount: 14,
    strips: [
      { tStart: 0.16, tEnd: 0.25, lateral: -22, halfWid: 22 },
      { tStart: 0.34, tEnd: 0.42, lateral: 22, halfWid: 22 },
      { tStart: 0.55, tEnd: 0.66, lateral: -20, halfWid: 24 },
      { tStart: 0.82, tEnd: 0.89, lateral: 0, halfWid: 44 },
    ],
    patches: [
      { t: 0.47, lateral: 18, radius: 22, stretch: 1.5 },
      { t: 0.70, lateral: 22, radius: 24, stretch: 1.5 },
    ],
  },
  'endurance-ring': {
    randomCount: 20,
    strips: [
      { tStart: 0.20, tEnd: 0.27, lateral: -20, halfWid: 22 },
      { tStart: 0.43, tEnd: 0.51, lateral: 22, halfWid: 22 },
      { tStart: 0.60, tEnd: 0.66, lateral: 0, halfWid: 46 },
      { tStart: 0.73, tEnd: 0.81, lateral: -22, halfWid: 22 },
    ],
    patches: [
      { t: 0.34, lateral: 18, radius: 26, stretch: 1.5 },
      { t: 0.87, lateral: 16, radius: 28, stretch: 1.6 },
    ],
  },
  'razor-shortcuts': {
    randomCount: 20,
    strips: [
      { tStart: 0.78, tEnd: 0.86, lateral: 0, halfWid: 44 },
    ],
    patches: [
      { t: 0.24, lateral: -22, radius: 24, stretch: 1.5 },
      { t: 0.42, lateral: 22, radius: 24, stretch: 1.5 },
      { t: 0.62, lateral: -20, radius: 24, stretch: 1.4 },
      { t: 0.90, lateral: 16, radius: 24, stretch: 1.4 },
    ],
    branchZones: [
      { branchIdx: 0, uStart: 0.30, uEnd: 0.70, lateral: 0, halfWid: 26 },
      { branchIdx: 1, uStart: 0.25, uEnd: 0.65, lateral: 0, halfWid: 26 },
    ],
  },
  'diablo-bypass': {
    randomCount: 22,
    strips: [
      { tStart: 0.24, tEnd: 0.30, lateral: 0, halfWid: 44 },
      { tStart: 0.58, tEnd: 0.64, lateral: 0, halfWid: 44 },
      { tStart: 0.78, tEnd: 0.84, lateral: -18, halfWid: 24 },
    ],
    patches: [
      { t: 0.18, lateral: 20, radius: 24, stretch: 1.5 },
      { t: 0.40, lateral: -20, radius: 26, stretch: 1.6 },
      { t: 0.71, lateral: 20, radius: 26, stretch: 1.5 },
      { t: 0.90, lateral: 16, radius: 24, stretch: 1.4 },
    ],
    branchZones: [
      { branchIdx: 0, uStart: 0.75, uEnd: 0.90, lateral: 12, halfWid: 15 },
      { branchIdx: 1, uStart: 0.14, uEnd: 0.28, lateral: -12, halfWid: 15 },
    ],
  },
  'serpent-gorge': {
    randomCount: 20,
    strips: [
      { tStart: 0.54, tEnd: 0.61, lateral: 0, halfWid: 40 },
      { tStart: 0.81, tEnd: 0.87, lateral: 0, halfWid: 40 },
    ],
    patches: [
      { t: 0.16, lateral: -18, radius: 22, stretch: 1.4 },
      { t: 0.28, lateral: 18, radius: 22, stretch: 1.4 },
      { t: 0.40, lateral: -20, radius: 24, stretch: 1.5 },
      { t: 0.67, lateral: 18, radius: 24, stretch: 1.5 },
      { t: 0.91, lateral: -16, radius: 22, stretch: 1.4 },
    ],
  },
  'velocity-ridge': {
    randomCount: 20,
    strips: [
      { tStart: 0.18, tEnd: 0.27, lateral: -22, halfWid: 22 },
      { tStart: 0.36, tEnd: 0.44, lateral: 22, halfWid: 22 },
      { tStart: 0.56, tEnd: 0.63, lateral: 0, halfWid: 46 },
      { tStart: 0.82, tEnd: 0.88, lateral: 20, halfWid: 24 },
    ],
    patches: [
      { t: 0.49, lateral: -18, radius: 24, stretch: 1.5 },
      { t: 0.68, lateral: 22, radius: 26, stretch: 1.5 },
    ],
  },
  'hourglass-pass': {
    randomCount: 18,
    strips: [
      { tStart: 0.19, tEnd: 0.28, lateral: 0, halfWid: 42 },
      { tStart: 0.34, tEnd: 0.42, lateral: -16, halfWid: 22 },
    ],
    patches: [
      { t: 0.54, lateral: 22, radius: 24, stretch: 1.5 },
      { t: 0.64, lateral: -20, radius: 22, stretch: 1.4 },
      { t: 0.83, lateral: 20, radius: 26, stretch: 1.5 },
      { t: 0.90, lateral: -18, radius: 22, stretch: 1.4 },
    ],
  },
  'titan-endurance': {
    randomCount: 28,
    strips: [
      { tStart: 0.20, tEnd: 0.28, lateral: -24, halfWid: 24 },
      { tStart: 0.36, tEnd: 0.42, lateral: 24, halfWid: 24 },
      { tStart: 0.54, tEnd: 0.60, lateral: 0, halfWid: 48 },
      { tStart: 0.65, tEnd: 0.72, lateral: -22, halfWid: 24 },
      { tStart: 0.84, tEnd: 0.90, lateral: 0, halfWid: 48 },
    ],
    patches: [
      { t: 0.12, lateral: 22, radius: 28, stretch: 1.6 },
      { t: 0.48, lateral: 22, radius: 28, stretch: 1.5 },
      { t: 0.78, lateral: -22, radius: 28, stretch: 1.5 },
    ],
  },
  'obsidian-basin': {
    randomCount: 24,
    strips: [
      { tStart: 0.22, tEnd: 0.28, lateral: -20, halfWid: 22 },
      { tStart: 0.55, tEnd: 0.61, lateral: 0, halfWid: 44 },
      { tStart: 0.81, tEnd: 0.87, lateral: 0, halfWid: 44 },
    ],
    patches: [
      { t: 0.14, lateral: 20, radius: 26, stretch: 1.5 },
      { t: 0.36, lateral: 22, radius: 26, stretch: 1.5 },
      { t: 0.67, lateral: -20, radius: 28, stretch: 1.6 },
      { t: 0.91, lateral: 18, radius: 26, stretch: 1.4 },
    ],
  },
  'dagger-cut': {
    randomCount: 24,
    strips: [
      { tStart: 0.82, tEnd: 0.89, lateral: 0, halfWid: 44 },
    ],
    patches: [
      { t: 0.22, lateral: -22, radius: 26, stretch: 1.5 },
      { t: 0.40, lateral: 22, radius: 26, stretch: 1.5 },
      { t: 0.64, lateral: -22, radius: 26, stretch: 1.5 },
      { t: 0.75, lateral: 20, radius: 24, stretch: 1.4 },
    ],
    branchZones: [
      { branchIdx: 0, uStart: 0.28, uEnd: 0.66, lateral: 0, halfWid: 26 },
      { branchIdx: 1, uStart: 0.30, uEnd: 0.68, lateral: 0, halfWid: 26 },
      { branchIdx: 2, uStart: 0.26, uEnd: 0.64, lateral: 0, halfWid: 26 },
    ],
  },
  'cinder-bypass': {
    randomCount: 26,
    strips: [
      { tStart: 0.20, tEnd: 0.26, lateral: 0, halfWid: 44 },
      { tStart: 0.40, tEnd: 0.46, lateral: 20, halfWid: 24 },
      { tStart: 0.64, tEnd: 0.70, lateral: 0, halfWid: 44 },
      { tStart: 0.86, tEnd: 0.91, lateral: -18, halfWid: 26 },
    ],
    patches: [
      { t: 0.14, lateral: -20, radius: 24, stretch: 1.5 },
      { t: 0.56, lateral: 22, radius: 26, stretch: 1.5 },
      { t: 0.75, lateral: -20, radius: 26, stretch: 1.5 },
    ],
    branchZones: [
      { branchIdx: 0, uStart: 0.74, uEnd: 0.90, lateral: 12, halfWid: 15 },
      { branchIdx: 1, uStart: 0.14, uEnd: 0.30, lateral: -12, halfWid: 15 },
      { branchIdx: 2, uStart: 0.70, uEnd: 0.86, lateral: 12, halfWid: 15 },
    ],
  },
  'fang-switchbacks': {
    randomCount: 24,
    strips: [
      { tStart: 0.56, tEnd: 0.62, lateral: 0, halfWid: 42 },
      { tStart: 0.84, tEnd: 0.90, lateral: 0, halfWid: 42 },
    ],
    patches: [
      { t: 0.14, lateral: -18, radius: 24, stretch: 1.4 },
      { t: 0.24, lateral: 18, radius: 24, stretch: 1.4 },
      { t: 0.34, lateral: -18, radius: 24, stretch: 1.4 },
      { t: 0.43, lateral: 18, radius: 24, stretch: 1.4 },
      { t: 0.68, lateral: -20, radius: 26, stretch: 1.5 },
      { t: 0.74, lateral: 20, radius: 24, stretch: 1.5 },
    ],
  },
  'mach-canyon': {
    randomCount: 24,
    strips: [
      { tStart: 0.16, tEnd: 0.25, lateral: -24, halfWid: 24 },
      { tStart: 0.34, tEnd: 0.43, lateral: 24, halfWid: 24 },
      { tStart: 0.64, tEnd: 0.71, lateral: 0, halfWid: 48 },
      { tStart: 0.86, tEnd: 0.92, lateral: -22, halfWid: 26 },
    ],
    patches: [
      { t: 0.49, lateral: 22, radius: 28, stretch: 1.5 },
      { t: 0.76, lateral: 22, radius: 28, stretch: 1.6 },
    ],
  },
  'abyss-marathon': {
    randomCount: 34,
    strips: [
      { tStart: 0.14, tEnd: 0.21, lateral: -24, halfWid: 24 },
      { tStart: 0.26, tEnd: 0.31, lateral: 24, halfWid: 24 },
      { tStart: 0.40, tEnd: 0.46, lateral: -24, halfWid: 24 },
      { tStart: 0.53, tEnd: 0.57, lateral: 0, halfWid: 48 },
      { tStart: 0.68, tEnd: 0.73, lateral: 0, halfWid: 48 },
      { tStart: 0.88, tEnd: 0.93, lateral: 0, halfWid: 48 },
    ],
    patches: [
      { t: 0.10, lateral: 22, radius: 30, stretch: 1.6 },
      { t: 0.37, lateral: 22, radius: 28, stretch: 1.5 },
      { t: 0.63, lateral: -24, radius: 30, stretch: 1.6 },
      { t: 0.78, lateral: 24, radius: 30, stretch: 1.6 },
    ],
  },
};

for (const mapDef of MAPS) {
  if (mapDef.assets && !mapDef.assets.mud) {
    mapDef.assets.mud = mapDef.id === 'canyon-rally'
      ? 'assets/track-mud.png'
      : `assets/maps/${mapDef.id}-mud.png`;
  }
  if (mapDef.assets && !mapDef.assets.scenery) {
    mapDef.assets.scenery = mapDef.id === 'canyon-rally'
      ? 'assets/track-scenery.png'
      : `assets/maps/${mapDef.id}-scenery.png`;
  }
  if (!mapDef.rainMud && RAIN_MUD_DESIGNS[mapDef.id]) {
    mapDef.rainMud = RAIN_MUD_DESIGNS[mapDef.id];
  }
}

export function getMapById(id) {
  return MAPS.find((m) => m.id === id) || MAPS[0];
}

export function getMapsByCup(cupId) {
  const list = MAPS.filter((m) => (m.cup || 'green-circle') === cupId);
  return list.length > 0 ? list : MAPS;
}

export function isTInDirtRanges(t, dirtRanges) {
  const ranges = dirtRanges || [[0.48, 0.96]];
  for (let i = 0; i < ranges.length; i++) {
    const [a, b] = ranges[i];
    if (t >= a && t < b) return true;
  }
  return false;
}

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

function smoothstep01(u) {
  const t = u < 0 ? 0 : u > 1 ? 1 : u;
  return t * t * (3 - 2 * t);
}

function pointMetric(pt, key, fallback) {
  const v = pt && Number(pt[key]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function pointTerrainMix(pt, fallback) {
  const v = pt && pt.terrainMix !== undefined && pt.terrainMix !== null ? Number(pt.terrainMix) : NaN;
  if (!Number.isFinite(v)) return fallback;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Continuous 0..1 terrain mix for a branch spline:
 *   0.0 = 100% Pavement / 0% Rocky
 *   0.5 = 50% Pavement / 50% Rocky (matches the Main Spline)
 *   1.0 = 0% Pavement / 100% Rocky
 * Falls back cleanly from legacy surface/rocky properties when terrainMix is absent.
 */
export function getBranchTerrainMix(bDef) {
  if (bDef && Number.isFinite(Number(bDef.terrainMix))) {
    const v = Number(bDef.terrainMix);
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }
  if (bDef && bDef.rocky) return 0.9;
  if (bDef && bDef.surface === 'PAVEMENT') return 0.0;
  if (bDef && bDef.surface === 'DIRT_TRACK') return 0.35;
  return 0.65;
}

/**
 * Sample a closed Catmull-Rom track spline into evenly-indexed dense points.
 * Interpolates optional per-control-point halfWidth and wallOffset smoothly along each segment.
 */
export function buildTrackSpline(samplesPerSegment = 24, mapDef = MAPS[0]) {
  const pts = mapDef.controlPoints || TRACK_CONTROL_POINTS;
  const dirtRanges = mapDef.dirtRanges || [[0.48, 0.96]];
  const defHalfW = Number.isFinite(Number(mapDef.trackHalfWidth)) ? Number(mapDef.trackHalfWidth) : TRACK_HALF_WIDTH;
  const defWallOff = Number.isFinite(Number(mapDef.wallOffset)) ? Number(mapDef.wallOffset) : WALL_OFFSET;
  const defMix = 0.0;
  const n = pts.length;
  const raw = [];

  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    const hw1 = pointMetric(p1, 'halfWidth', defHalfW);
    const hw2 = pointMetric(p2, 'halfWidth', defHalfW);
    const wo1 = Math.max(hw1 + 4, pointMetric(p1, 'wallOffset', defWallOff));
    const wo2 = Math.max(hw2 + 4, pointMetric(p2, 'wallOffset', defWallOff));
    const mx1 = pointTerrainMix(p1, defMix);
    const mx2 = pointTerrainMix(p2, defMix);
    for (let s = 0; s < samplesPerSegment; s++) {
      const u = s / samplesPerSegment;
      const su = smoothstep01(u);
      raw.push({
        x: catmullRom(p0.x, p1.x, p2.x, p3.x, u),
        y: catmullRom(p0.y, p1.y, p2.y, p3.y, u),
        halfWidth: hw1 + (hw2 - hw1) * su,
        wallOffset: wo1 + (wo2 - wo1) * su,
        terrainMix: mx1 + (mx2 - mx1) * su,
      });
    }
  }

  let totalLength = 0;
  const cumLen = [0];
  for (let i = 1; i <= raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i % raw.length];
    totalLength += Math.hypot(b.x - a.x, b.y - a.y);
    cumLen.push(totalLength);
  }

  return raw.map((p, i) => {
    const prev = raw[(i - 1 + raw.length) % raw.length];
    const next = raw[(i + 1) % raw.length];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const tx = dx / len;
    const ty = dy / len;
    const nx = -ty;
    const ny = tx;
    const t = cumLen[i] / totalLength;
    return {
      x: p.x,
      y: p.y,
      tx,
      ty,
      nx,
      ny,
      t,
      heading: Math.atan2(ty, tx),
      isDirt: isTInDirtRanges(t, dirtRanges),
      halfWidth: p.halfWidth,
      wallOffset: p.wallOffset,
      terrainMix: p.terrainMix,
    };
  });
}

/**
 * Sample an open Catmull-Rom branch spline (for shortcuts & asphalt bypasses).
 * Interpolates optional per-control-point halfWidth, wallOffset, and terrainMix smoothly along each segment.
 */
export function buildBranchSpline(points, samplesPerSegment = 20, defaults = null) {
  const n = points.length;
  if (n < 2) return [];
  const defHalfW = defaults && Number.isFinite(Number(defaults.halfWidth)) ? Number(defaults.halfWidth) : 26;
  const defWallOff = defaults && Number.isFinite(Number(defaults.wallOffset)) ? Number(defaults.wallOffset) : 44;
  const defMix = defaults && Number.isFinite(Number(defaults.terrainMix))
    ? Math.max(0, Math.min(1, Number(defaults.terrainMix)))
    : 0.65;
  const raw = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(n - 1, i + 2)];
    const hw1 = pointMetric(p1, 'halfWidth', defHalfW);
    const hw2 = pointMetric(p2, 'halfWidth', defHalfW);
    const wo1 = Math.max(hw1 + 4, pointMetric(p1, 'wallOffset', defWallOff));
    const wo2 = Math.max(hw2 + 4, pointMetric(p2, 'wallOffset', defWallOff));
    const mx1 = pointTerrainMix(p1, defMix);
    const mx2 = pointTerrainMix(p2, defMix);
    for (let s = 0; s < samplesPerSegment; s++) {
      const u = s / samplesPerSegment;
      const su = smoothstep01(u);
      raw.push({
        x: catmullRom(p0.x, p1.x, p2.x, p3.x, u),
        y: catmullRom(p0.y, p1.y, p2.y, p3.y, u),
        halfWidth: hw1 + (hw2 - hw1) * su,
        wallOffset: wo1 + (wo2 - wo1) * su,
        terrainMix: mx1 + (mx2 - mx1) * su,
      });
    }
  }
  const lastHw = pointMetric(points[n - 1], 'halfWidth', defHalfW);
  const lastWo = Math.max(lastHw + 4, pointMetric(points[n - 1], 'wallOffset', defWallOff));
  const lastMx = pointTerrainMix(points[n - 1], defMix);
  raw.push({ x: points[n - 1].x, y: points[n - 1].y, halfWidth: lastHw, wallOffset: lastWo, terrainMix: lastMx });

  let totalLength = 0;
  const cumLen = [0];
  for (let i = 1; i < raw.length; i++) {
    totalLength += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y);
    cumLen.push(totalLength);
  }

  return raw.map((p, i) => {
    const prev = raw[Math.max(0, i - 1)];
    const next = raw[Math.min(raw.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const tx = dx / len;
    const ty = dy / len;
    return {
      x: p.x,
      y: p.y,
      tx,
      ty,
      nx: -ty,
      ny: tx,
      u: totalLength > 0 ? cumLen[i] / totalLength : 0,
      halfWidth: p.halfWidth,
      wallOffset: p.wallOffset,
      terrainMix: p.terrainMix,
    };
  });
}

export function sampleSplineAtT(spline, t) {
  const wrapped = ((t % 1) + 1) % 1;
  let lo = 0;
  let hi = spline.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spline[mid].t < wrapped) lo = mid + 1;
    else hi = mid;
  }
  return spline[lo];
}

// Surface color codes encoded into track-surface PNGs
export const SURFACE_COLORS = {
  OFFROAD: [0, 0, 0],
  GRASS: [130, 190, 40],
  MUD: [110, 72, 36],
  WALL: [255, 0, 0],
  OUT_OF_BOUNDS: [128, 0, 0],
  PAVEMENT: [64, 64, 255],
  DIRT: [255, 170, 0],
  DIRT_TRACK: [185, 100, 0],
  ROCKS: [170, 85, 255],
  BOOST: [0, 255, 255],
  PIT_STRIP: [255, 0, 255],
  START_FINISH: [0, 255, 0],
};

export const SURFACE_TYPES = {
  OFFROAD: 'OFFROAD',
  GRASS: 'GRASS',
  MUD: 'MUD',
  WATER: 'WATER',
  WALL: 'WALL',
  OUT_OF_BOUNDS: 'OUT_OF_BOUNDS',
  PAVEMENT: 'PAVEMENT',
  DIRT: 'DIRT',
  DIRT_TRACK: 'DIRT_TRACK',
  ROCKS: 'ROCKS',
  BOOST: 'BOOST',
  PIT_STRIP: 'PIT_STRIP',
  START_FINISH: 'START_FINISH',
};

// Scenery color codes encoded into track-scenery PNGs (transparent where empty).
// Each filled circle encodes a sprite's world position (center) and collision/footprint area (radius).
// Water pools are organic filled regions whose flat plane self-levels below all rim edges.
export const SCENERY_COLORS = {
  STATIC_BOULDER: [255, 140, 0], // Orange: permanent immovable boulder
  TREE: [20, 160, 40],           // Forest green: permanent immovable tree
  GRASS_TUFT: [180, 255, 60],    // Bright lime: decorative grass tuft (no collision)
  WATER_POOL: [30, 144, 255],    // Dodger blue: self-levelling flat water pool (no collision)
};

export const SCENERY_TYPES = {
  STATIC_BOULDER: 'STATIC_BOULDER',
  TREE: 'TREE',
  GRASS_TUFT: 'GRASS_TUFT',
  WATER_POOL: 'WATER_POOL',
};
