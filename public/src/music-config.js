// Background-music backend, soundfont, and MIDI/MP3 track maps.
// Audio only: nothing in the simulation reads this, and it is not in the compat hash.
// Switch MUSIC_CONFIG.backend to 'mp3' to restore the original MP3 player.
// A localStorage key fullsend.musicBackend ('midi' or 'mp3') overrides the flag
// on that device. MIDI falls back to MP3 when the synthesizer cannot start.

export const MUSIC_BACKEND_STORAGE_KEY = 'fullsend.musicBackend';

export const MUSIC_CONFIG = Object.freeze({
  backend: 'midi',
  fallbackToMp3: true,
  soundfontUrl: 'assets/soundfonts/fullsend-snes.sf2',
  vendorModuleUrl: new URL('../vendor/spessasynth/spessasynth.js', import.meta.url).href,
  workletUrl: new URL('../vendor/spessasynth/spessasynth_processor.min.js', import.meta.url).href,
  loop: true,
  tempo: 1,
  defaultPlaylist: 'race',
  playlists: Object.freeze({
    race: Object.freeze(['race']),
  }),
  scenes: Object.freeze({
    race: 'race',
  }),
  tracks: Object.freeze({
    race: Object.freeze({
      title: 'Full Send Circuit',
      midi: 'assets/bgm/midi/BillEOG.mid',
      mp3: 'assets/bgm/billy.mp3',
    })
  }),
});

export function resolveMusicBackend(config = MUSIC_CONFIG, storage = null) {
  const fallback = config.backend === 'mp3' ? 'mp3' : 'midi';
  try {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    const stored = store && store.getItem(MUSIC_BACKEND_STORAGE_KEY);
    if (stored === 'midi' || stored === 'mp3') return stored;
  } catch {
    // Ignore storage errors and keep the configured backend.
  }
  return fallback;
}

export function playlistTrackIds(playlistId = MUSIC_CONFIG.defaultPlaylist, config = MUSIC_CONFIG) {
  const ids = config.playlists[playlistId] || config.playlists[config.defaultPlaylist] || [];
  return ids.filter((id) => config.tracks[id]);
}

export function trackById(trackId, config = MUSIC_CONFIG) {
  return config.tracks[trackId] || null;
}

export function scenePlaylistId(scene, config = MUSIC_CONFIG) {
  return config.scenes[scene] || config.defaultPlaylist;
}
