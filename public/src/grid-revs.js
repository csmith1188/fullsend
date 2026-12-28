// Bots revving on the grid before the start. Audio only: nothing here touches the racer, so it is
// not a rule module (not in the compat hash) and may use plain randomness.

export const GRID_IDLE_RPM = 0.16;

/**
 * How a driver revs: `peak` rpm range of a rev, `on` / `off` seconds on and off the throttle,
 * `burst` revs in a row, `rest` seconds idling between bursts, `launch` the rpm range held
 * for the start (null: never holds, keeps its own rhythm).
 */
export const GRID_REV_STYLES = Object.freeze({
  blipper: { peak: [0.42, 0.62], on: [0.10, 0.18], off: [0.14, 0.26], burst: [2, 4], rest: [0.5, 1.1], launch: [0.50, 0.60] },
  pumper: { peak: [0.60, 0.82], on: [0.28, 0.45], off: [0.30, 0.50], burst: [2, 3], rest: [0.4, 0.9], launch: [0.62, 0.74] },
  holder: { peak: [0.46, 0.66], on: [0.90, 1.70], off: [0.35, 0.60], burst: [1, 1], rest: [0.3, 0.8], launch: [0.56, 0.68] },
  showoff: { peak: [0.80, 0.96], on: [0.45, 0.80], off: [0.40, 0.70], burst: [1, 2], rest: [0.8, 1.6], launch: [0.70, 0.80] },
  calm: { peak: [0.28, 0.40], on: [0.20, 0.40], off: [0.30, 0.50], burst: [1, 2], rest: [1.0, 2.0], launch: null },
});

const STYLE_IDS = Object.keys(GRID_REV_STYLES);
const RISE_RATE = 11; // per second toward the throttle's rpm
const FALL_RATE = 5;

/** Pre-race revs of every bot on one grid. Make a new one (or `reset()`) for each race. */
export class GridRevs {
  constructor(random = Math.random) {
    this.random = random;
    this.reset();
  }

  reset() {
    this.states = new Map();
    this.bag = [];
  }

  _range([lo, hi]) {
    return lo + (hi - lo) * this.random();
  }

  // Styles are dealt from a shuffled bag, so neighbours on the grid sound different.
  _dealStyle() {
    if (this.bag.length === 0) this.bag = [...STYLE_IDS];
    return this.bag.splice(Math.floor(this.random() * this.bag.length), 1)[0];
  }

  /**
   * Advance one bot's revs. `timeLeft` is seconds until GO.
   * @returns {{ rpm: number, throttle: number }}
   */
  update(id, dt, timeLeft) {
    let s = this.states.get(id);
    if (!s) {
      const styleId = this._dealStyle();
      const style = GRID_REV_STYLES[styleId];
      s = {
        styleId,
        rpm: GRID_IDLE_RPM,
        target: GRID_IDLE_RPM,
        on: false,
        timer: this._range([0.05, 0.9]),
        revsLeft: 0,
        launchAt: style.launch ? this._range([0.5, 1.3]) : -Infinity,
        launchRpm: style.launch ? this._range(style.launch) : 0,
      };
      this.states.set(id, s);
    }
    const style = GRID_REV_STYLES[s.styleId];

    if (timeLeft <= s.launchAt) {
      s.on = true;
      s.target = s.launchRpm;
    } else {
      s.timer -= dt;
      if (s.timer <= 0) {
        if (s.on) {
          s.on = false;
          s.revsLeft -= 1;
          s.target = GRID_IDLE_RPM;
          s.timer = this._range(s.revsLeft > 0 ? style.off : style.rest);
        } else {
          if (s.revsLeft <= 0) s.revsLeft = Math.round(this._range(style.burst));
          s.on = true;
          s.target = this._range(style.peak);
          s.timer = this._range(style.on);
        }
      }
    }

    s.rpm += (s.target - s.rpm) * (1 - Math.exp(-(s.on ? RISE_RATE : FALL_RATE) * dt));
    return { rpm: s.rpm, throttle: s.on ? 0.8 : 0 };
  }
}
