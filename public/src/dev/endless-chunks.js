// Teacher-only endless driving map. Not in MAPS, cups, or par times.

import { ENDLESS_MAP_ID, CHUNK_SIZE, CHUNK_MAX_HEIGHT, CHUNK_HEIGHT_ENCODING, starterControlPoints } from '../map-chunks.js';

export const ENDLESS_MAP = {
  id: ENDLESS_MAP_ID,
  dev: true,
  endless: true,
  name: 'ENDLESS CHUNKS',
  badge: 'DEV',
  subtitle: 'Streamed 1024x1024 map chunks (teacher/dev only).',
  size: CHUNK_SIZE,
  laps: Infinity,
  trackHalfWidth: 46,
  wallOffset: 76,
  maxHeight: CHUNK_MAX_HEIGHT,
  heightEncoding: CHUNK_HEIGHT_ENCODING,
  controlPoints: starterControlPoints('straight'),
  branches: [],
  structures: [],
  dummyCars: [],
  flagPoles: [],
  lightPosts: [],
  soundEmitters: [],
  parTime: null,
};
