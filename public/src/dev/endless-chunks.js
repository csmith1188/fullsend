// Teacher-only endless driving map. Not in MAPS, cups, or par times.

import { ENDLESS_MAP_ID, CHUNK_MAX_HEIGHT, CHUNK_HEIGHT_ENCODING } from '../map-chunks.js';

export const ENDLESS_MAP = {
  id: ENDLESS_MAP_ID,
  dev: true,
  endless: true,
  name: 'ENDLESS CHUNKS',
  badge: 'DEV',
  subtitle: 'Streamed 512x512 map chunks (teacher/dev only).',
  size: 512,
  laps: Infinity,
  trackHalfWidth: 46,
  wallOffset: 76,
  maxHeight: CHUNK_MAX_HEIGHT,
  heightEncoding: CHUNK_HEIGHT_ENCODING,
  controlPoints: [
    { x: 256, y: 64 },
    { x: 256, y: 256 },
    { x: 256, y: 448 },
  ],
  branches: [],
  structures: [],
  dummyCars: [],
  flagPoles: [],
  lightPosts: [],
  soundEmitters: [],
  parTime: null,
};
