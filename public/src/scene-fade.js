// Black fade-out / fade-in between the two kinds of scene: menus and loading
// screens on one side, the driven world (race or master map) on the other.
//
// Mode changes stay instant. While the veil closes, the frame loop leaves the
// old picture on the canvases (`holding`); the new scene is first drawn once
// the screen is fully black.

export const SCENE_FADE_OUT_SEC = 0.2;
export const SCENE_FADE_IN_SEC = 0.28;

// Pause and finish screens are overlays on the race picture, so they belong to it.
const DRIVE_MODES = new Set(['COUNTDOWN', 'RACING', 'PAUSED', 'FINISHED']);

export function sceneForMode(mode) {
  return DRIVE_MODES.has(mode) ? 'drive' : 'menu';
}

export class SceneFade {
  constructor(veil, initialMode = 'LOADING') {
    this.veil = veil;
    this.scene = sceneForMode(initialMode);
    this.holding = false;
    this.alpha = 0;
    this._applied = null;
    if (veil) {
      const ctx = veil.getContext('2d');
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, veil.width, veil.height);
    }
    this._apply();
  }

  /** Report the current mode; a change of scene starts closing the veil from wherever it is. */
  observe(mode) {
    const scene = sceneForMode(mode);
    if (scene === this.scene) return;
    this.scene = scene;
    this.holding = true;
  }

  /** Advance by dt seconds. Returns true on the frame the screen turns fully black. */
  update(dt) {
    let turnedBlack = false;
    if (this.holding) {
      this.alpha = Math.min(1, this.alpha + dt / SCENE_FADE_OUT_SEC);
      if (this.alpha >= 1) {
        this.holding = false;
        turnedBlack = true;
      }
    } else if (this.alpha > 0) {
      this.alpha = Math.max(0, this.alpha - dt / SCENE_FADE_IN_SEC);
    }
    this._apply();
    return turnedBlack;
  }

  _apply() {
    if (!this.veil || this._applied === this.alpha) return;
    this._applied = this.alpha;
    this.veil.style.opacity = String(this.alpha);
    this.veil.style.display = this.alpha > 0 ? 'block' : 'none';
  }
}
