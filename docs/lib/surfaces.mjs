export const SURFACE_OPTIONS = [
  { value: 'PAVEMENT', label: 'Pavement' },
  { value: 'DIRT_TRACK', label: 'Dirt Track' },
  { value: 'DIRT', label: 'Dirt' },
  { value: 'ROCKS', label: 'Rocks' },
  { value: 'OFFROAD', label: 'Off-road' },
  { value: 'GRASS', label: 'Grass' },
  { value: 'MUD', label: 'Mud' },
  { value: 'ICE', label: 'Ice' },
];

export function drivenSurface(game, surfaceKey, weather) {
  const S = game.trackData.SURFACE_TYPES;
  const painted = S[surfaceKey] || S.PAVEMENT;
  if (weather === 'snowstorm') {
    if (painted === S.WATER || painted === S.ICE) return painted;
    return S.MUD;
  }
  if ((weather === 'snow' || weather === 'snowstorm') && painted === S.WATER) return S.ICE;
  return painted;
}

export function weatherIsRain(weather) {
  return weather === 'rain' || weather === 'storm';
}

export const WEATHER_OPTIONS = [
  { value: 'clear', label: 'Clear' },
  { value: 'rain', label: 'Rain' },
  { value: 'storm', label: 'Storm' },
  { value: 'snow', label: 'Snow' },
  { value: 'snowstorm', label: 'Snow storm' },
];
