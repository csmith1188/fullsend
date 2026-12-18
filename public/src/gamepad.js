// Standard HTML5 Gamepad API controller support:
//   A (btn 0)                      -> Gas / Confirm
//   B (btn 1)                      -> Brake / Reverse / Back
//   X (btn 2)                      -> Turbo Boost
//   Y (btn 3)                      -> Headlights / Horn
//   LB (btn 4)                     -> 4WD Toggle
//   RB (btn 5)                     -> Drift
//   LT (btn 6)                     -> Brake
//   Select / Menu (btn 8)          -> Hold during race for Standings & Full Map
//   Start (btn 9)                  -> Pause / Resume (or Start from Title)
//   Left Stick / D-Pad             -> Steer & Menu Navigation
//   D-Pad Up/Down / R-Stick Up/Dn  -> Shift Gears (Manual Transmission)

const STICK_DEADZONE = 0.16;
const MENU_AXIS_THRESHOLD = 0.52;
const SHIFT_AXIS_PRESS = 0.55;
const SHIFT_AXIS_RELEASE = 0.35;
const NAV_REPEAT_DELAY = 0.30;
const NAV_REPEAT_RATE = 0.11;

function isBtnDown(gp, idx) {
  const b = gp.buttons && gp.buttons[idx];
  return Boolean(b && (b.pressed || b.value > 0.5));
}

export function makeEmptyPadState() {
  return {
    connected: false,
    name: null,
    throttle: 0,
    brake: 0,
    steer: 0,
    drift: false,
    boost: false,
    shiftUpHeld: false,
    shiftDownHeld: false,
    reverseHeld: false,
    select: false,
    anyInput: false,
    held: {
      a: false,
      b: false,
      x: false,
      y: false,
      lb: false,
      rb: false,
      lt: false,
      rt: false,
      start: false,
      select: false,
      dpadUp: false,
      dpadDown: false,
      dpadLeft: false,
      dpadRight: false,
    },
    justPressed: {
      a: false,
      b: false,
      x: false,
      y: false,
      lb: false,
      rb: false,
      lt: false,
      rt: false,
      shiftUp: false,
      shiftDown: false,
      start: false,
      select: false,
    },
    nav: {
      up: false,
      down: false,
      left: false,
      right: false,
      axisX: 0,
    },
  };
}

function createSlotState() {
  return {
    connectedName: null,
    prevButtons: new Map(),
    rumbleNextAt: 0,
    rumbleRequestedAt: 0,
    lastRumbleStrong: 0,
    lastRumbleWeak: 0,
    navRepeat: {
      up: { held: false, timer: 0 },
      down: { held: false, timer: 0 },
      left: { held: false, timer: 0 },
      right: { held: false, timer: 0 },
    },
  };
}

export class GamepadManager {
  constructor() {
    this.connectedName = null;
    this.slots = [createSlotState(), createSlotState()];

    window.addEventListener('gamepadconnected', (e) => {
      if (!this.connectedName) {
        this.connectedName = e.gamepad.id || 'Controller';
      }
    });
    window.addEventListener('gamepaddisconnected', () => {
      this._refreshSlotConnections();
    });
  }

  _resetSlot(slot) {
    slot.connectedName = null;
    slot.prevButtons.clear();
    for (const dir of Object.values(slot.navRepeat)) {
      dir.held = false;
      dir.timer = 0;
    }
  }

  _getConnectedGamepads() {
    if (!navigator.getGamepads) return [];
    const pads = navigator.getGamepads();
    const connected = [];
    for (let i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i].connected) {
        connected.push(pads[i]);
      }
    }
    return connected;
  }

  _refreshSlotConnections() {
    const connected = this._getConnectedGamepads();
    for (let i = 0; i < this.slots.length; i++) {
      if (!connected[i]) {
        this._resetSlot(this.slots[i]);
      } else {
        this.slots[i].connectedName = connected[i].id || `Controller ${i + 1}`;
      }
    }
    this.connectedName = this.slots[0].connectedName;
  }

  /**
   * Trigger controller vibration for one player slot.
   * Uses the standard dual-rumble actuator API when available.
   */
  rumble(slotIndex, strong = 0, weak = 0, duration = 100) {
    const idx = slotIndex === 1 ? 1 : 0;
    const connected = this._getConnectedGamepads();
    const gp = connected[idx];
    const slot = this.slots[idx];
    if (!gp) return;

    const strongMagnitude = Math.max(0, Math.min(1, strong));
    const weakMagnitude = Math.max(0, Math.min(1, weak));
    if (strongMagnitude <= 0 && weakMagnitude <= 0) {
      this.stopRumble(idx);
      return;
    }

    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const changed = Math.abs(strongMagnitude - slot.lastRumbleStrong) > 0.12 ||
      Math.abs(weakMagnitude - slot.lastRumbleWeak) > 0.12;
    if (!changed && now < slot.rumbleNextAt) return;

    slot.lastRumbleStrong = strongMagnitude;
    slot.lastRumbleWeak = weakMagnitude;
    slot.rumbleRequestedAt = now;
    slot.rumbleNextAt = now + Math.max(45, duration * 0.75);

    if (gp.vibrationActuator) {
      if (typeof gp.vibrationActuator.reset === 'function') {
        gp.vibrationActuator.reset();
      }
      if (typeof gp.vibrationActuator.playEffect === 'function') {
        gp.vibrationActuator.playEffect('dual-rumble', {
          duration: Math.max(40, duration),
          startDelay: 0,
          strongMagnitude,
          weakMagnitude,
        }).catch?.(() => {});
        return;
      }
    }

    if (gp.hapticActuators && gp.hapticActuators.length > 0 &&
      typeof gp.hapticActuators[0].pulse === 'function') {
      gp.hapticActuators[0].pulse(Math.max(strongMagnitude, weakMagnitude), Math.max(40, duration));
    }
  }

  stopRumble(slotIndex) {
    const idx = slotIndex === 1 ? 1 : 0;
    const slot = this.slots[idx];
    slot.lastRumbleStrong = 0;
    slot.lastRumbleWeak = 0;
    slot.rumbleNextAt = 0;

    const connected = this._getConnectedGamepads();
    const gp = connected[idx];
    if (!gp) return;
    if (gp.vibrationActuator && typeof gp.vibrationActuator.reset === 'function') {
      gp.vibrationActuator.reset();
    }
  }

  _stepNavDir(slot, key, active, dt) {
    const state = slot.navRepeat[key];
    if (!active) {
      state.held = false;
      state.timer = 0;
      return false;
    }
    if (!state.held) {
      state.held = true;
      state.timer = NAV_REPEAT_DELAY;
      return true;
    }
    state.timer -= dt;
    if (state.timer <= 0) {
      state.timer = NAV_REPEAT_RATE;
      return true;
    }
    return false;
  }

  _pollSlot(slotIdx, gp, dt) {
    const slot = this.slots[slotIdx];
    if (!gp) {
      if (slot.connectedName !== null || slot.prevButtons.size > 0) {
        this._resetSlot(slot);
      }
      return makeEmptyPadState();
    }

    slot.connectedName = gp.id || `Controller ${slotIdx + 1}`;
    if (slotIdx === 0) this.connectedName = slot.connectedName;

    const aDown = isBtnDown(gp, 0);
    const bDown = isBtnDown(gp, 1);
    const xDown = isBtnDown(gp, 2);
    const yDown = isBtnDown(gp, 3);
    const lbDown = isBtnDown(gp, 4);
    const rbDown = isBtnDown(gp, 5);
    const ltBtn = gp.buttons && gp.buttons[6];
    const ltVal = ltBtn ? (ltBtn.value > 0.1 ? ltBtn.value : (ltBtn.pressed ? 1 : 0)) : 0;
    const rtBtn = gp.buttons && gp.buttons[7];
    const rtVal = rtBtn ? (rtBtn.value > 0.1 ? rtBtn.value : (rtBtn.pressed ? 1 : 0)) : 0;
    const ltDown = ltVal > 0.1;
    const rtDown = rtVal > 0.1;
    const selectDown = isBtnDown(gp, 8);
    const startDown = isBtnDown(gp, 9);
    const dpadUp = isBtnDown(gp, 12);
    const dpadDown = isBtnDown(gp, 13);
    const dpadLeft = isBtnDown(gp, 14);
    const dpadRight = isBtnDown(gp, 15);

    // Steering: D-Pad overrides or combines cleanly with Left Stick X (axis 0)
    let steer = 0;
    const rawAxisX = gp.axes && gp.axes.length > 0 ? gp.axes[0] : 0;
    const rawAxisY = gp.axes && gp.axes.length > 1 ? gp.axes[1] : 0;
    if (Math.abs(rawAxisX) > STICK_DEADZONE) {
      const sign = Math.sign(rawAxisX);
      steer = sign * ((Math.abs(rawAxisX) - STICK_DEADZONE) / (1 - STICK_DEADZONE));
    }
    if (dpadLeft) steer = -1;
    else if (dpadRight) steer = 1;

    // Menu directional navigation (D-Pad or Left Stick)
    const upActive = dpadUp || rawAxisY < -MENU_AXIS_THRESHOLD;
    const downActive = dpadDown || rawAxisY > MENU_AXIS_THRESHOLD;
    const leftActive = dpadLeft || rawAxisX < -MENU_AXIS_THRESHOLD;
    const rightActive = dpadRight || rawAxisX > MENU_AXIS_THRESHOLD;

    // Right Stick Y (axis 3) with hysteresis for crisp sequential gear shifting
    const rawRightY = gp.axes && gp.axes.length > 3 ? gp.axes[3] : 0;
    const prevRUp = slot.prevButtons.get('rStickUp') || false;
    const prevRDown = slot.prevButtons.get('rStickDown') || false;
    const rStickUpNow = prevRUp ? rawRightY < -SHIFT_AXIS_RELEASE : rawRightY < -SHIFT_AXIS_PRESS;
    const rStickDownNow = prevRDown ? rawRightY > SHIFT_AXIS_RELEASE : rawRightY > SHIFT_AXIS_PRESS;

    // Edge-trigger detection for Start, Select, A, B, X, and Shift Up/Down
    const edge = (key, now) => {
      const prev = slot.prevButtons.get(key) || false;
      slot.prevButtons.set(key, now);
      return now && !prev;
    };

    const dpadUpPressed = edge('dpadUp', dpadUp);
    const dpadDownPressed = edge('dpadDown', dpadDown);
    const rStickUpPressed = edge('rStickUp', rStickUpNow);
    const rStickDownPressed = edge('rStickDown', rStickDownNow);

    const anyInput = Boolean(
      aDown || bDown || xDown || yDown ||
      lbDown || rbDown || ltVal > 0.1 || rtDown ||
      selectDown || startDown ||
      dpadUp || dpadDown || dpadLeft || dpadRight ||
      Math.abs(rawAxisX) > MENU_AXIS_THRESHOLD ||
      Math.abs(rawAxisY) > MENU_AXIS_THRESHOLD ||
      rStickUpNow || rStickDownNow
    );

    return {
      connected: true,
      name: slot.connectedName,
      throttle: aDown ? 1 : 0,
      brake: bDown ? 1 : ltVal,
      steer: Math.max(-1, Math.min(1, steer)),
      drift: rbDown,
      boost: xDown,
      shiftUpHeld: dpadUp || rStickUpNow,
      shiftDownHeld: dpadDown || rStickDownNow,
      reverseHeld: downActive || rStickDownNow,
      select: selectDown,
      anyInput,
      held: {
        a: aDown,
        b: bDown,
        x: xDown,
        y: yDown,
        lb: lbDown,
        rb: rbDown,
        lt: ltDown,
        rt: rtDown,
        start: startDown,
        select: selectDown,
        dpadUp,
        dpadDown,
        dpadLeft,
        dpadRight,
      },
      justPressed: {
        a: edge('a', aDown),
        b: edge('b', bDown),
        x: edge('x', xDown),
        y: edge('y', yDown),
        lb: edge('lb', lbDown),
        rb: edge('rb', rbDown),
        lt: edge('lt', ltDown),
        rt: edge('rt', rtDown),
        shiftUp: dpadUpPressed || rStickUpPressed,
        shiftDown: dpadDownPressed || rStickDownPressed,
        start: edge('start', startDown),
        select: edge('select', selectDown),
      },
      lt: ltVal,
      rt: rtVal,
      nav: {
        up: this._stepNavDir(slot, 'up', upActive, dt),
        down: this._stepNavDir(slot, 'down', downActive, dt),
        left: this._stepNavDir(slot, 'left', leftActive, dt),
        right: this._stepNavDir(slot, 'right', rightActive, dt),
        axisX: Math.max(-1, Math.min(1, steer)),
      },
    };
  }

  /**
   * Poll Player 1 & Player 2 controllers once per frame.
   */
  pollAll(dt = 1 / 60) {
    const connected = this._getConnectedGamepads();
    const p1 = this._pollSlot(0, connected[0] || null, dt);
    const p2 = this._pollSlot(1, connected[1] || null, dt);
    this.connectedName = p1.connected ? p1.name : null;
    return {
      p1,
      p2,
      connectedCount: connected.length,
    };
  }

  /**
   * Poll Player 1 active controller once per frame.
   */
  poll(dt = 1 / 60) {
    return this.pollAll(dt).p1;
  }
}

export class GamepadControlsMapper {
  constructor() {
    this.boost = { previous: false, ready: true, boostedHold: false, tapCandidate: false, heldFor: 0 };
    this.combos = { up: false, down: false, drive: false, light: false, horn: false };
    this.menuNav = {
      up: { held: false, timer: 0 },
      down: { held: false, timer: 0 },
      left: { held: false, timer: 0 },
      right: { held: false, timer: 0 },
    };
  }

  map(rawPad, { swapABXY = false, oneHanded = false, inRace = false, dt = 1 / 60 } = {}) {
    const held = { ...rawPad.held };
    const justPressed = { ...rawPad.justPressed };
    if (swapABXY) {
      [held.a, held.b] = [held.b, held.a];
      [held.x, held.y] = [held.y, held.x];
      [justPressed.a, justPressed.b] = [justPressed.b, justPressed.a];
      [justPressed.x, justPressed.y] = [justPressed.y, justPressed.x];
    }

    const pad = {
      ...rawPad,
      held,
      physicalHeld: rawPad.held,
      justPressed,
      throttle: held.a ? 1 : 0,
      brake: Math.max(held.b ? 1 : 0, rawPad.lt || 0),
      boost: held.x,
      drift: held.rb,
      faceJustPressed: { ...justPressed },
      justPressed: {
        ...justPressed,
        selectDrive: false,
        selectLight: false,
        selectHorn: false,
      },
    };

    if (!oneHanded || !inRace) {
      this.resetRaceState();
      return pad;
    }

    const triggerHeld = held.lt || held.rt;
    const upHeld = held.dpadUp || held.y;
    const downHeld = held.dpadDown || held.a;
    const boostState = this.boost;
    if (upHeld && !boostState.previous) {
      if (boostState.ready) {
        boostState.boostedHold = true;
        boostState.ready = false;
      } else {
        boostState.tapCandidate = true;
        boostState.heldFor = 0;
      }
    }
    if (upHeld) {
      boostState.heldFor += dt;
      if (boostState.tapCandidate && boostState.heldFor > 0.25) {
        boostState.tapCandidate = false;
      }
    } else if (boostState.previous) {
      if (boostState.tapCandidate && boostState.heldFor <= 0.25) {
        boostState.ready = true;
      }
      boostState.boostedHold = false;
      boostState.tapCandidate = false;
      boostState.heldFor = 0;
    }
    boostState.previous = upHeld;

    const shiftUpNow = triggerHeld && upHeld;
    const shiftDownNow = triggerHeld && downHeld;
    const selectDriveNow = held.lt && held.lb;
    const selectLightNow = held.lt && held.rb;
    const selectHornNow = held.rt && held.lb;
    pad.justPressed.shiftUp = shiftUpNow && !this.combos.up;
    pad.justPressed.shiftDown = shiftDownNow && !this.combos.down;
    pad.justPressed.selectDrive = selectDriveNow && !this.combos.drive;
    pad.justPressed.selectLight = selectLightNow && !this.combos.light;
    pad.justPressed.selectHorn = selectHornNow && !this.combos.horn;
    this.combos.up = shiftUpNow;
    this.combos.down = shiftDownNow;
    this.combos.drive = selectDriveNow;
    this.combos.light = selectLightNow;
    this.combos.horn = selectHornNow;

    let steer = rawPad.steer;
    const steerLeft = held.dpadLeft || held.x;
    const steerRight = held.dpadRight || held.b;
    if (steerLeft !== steerRight) steer = steerLeft ? -1 : 1;

    pad.throttle = !triggerHeld && upHeld ? 1 : 0;
    pad.brake = !triggerHeld && downHeld ? 1 : 0;
    pad.reverseHeld = !triggerHeld && downHeld;
    pad.steer = steer;
    pad.drift = held.lb || held.rb;
    pad.boost = !triggerHeld && boostState.boostedHold;
    pad.shiftUpHeld = shiftUpNow;
    pad.shiftDownHeld = shiftDownNow;
    return pad;
  }

  mapMenu(pad, dt = 1 / 60) {
    const held = pad.held;
    const justPressed = { ...pad.justPressed };
    justPressed.a = pad.justPressed.lb || pad.justPressed.rb;
    justPressed.b = pad.justPressed.lt || pad.justPressed.rt;
    return {
      ...pad,
      justPressed,
      nav: {
        ...pad.nav,
        up: pad.nav.up || this._stepMenuNav('up', held.y, dt),
        down: pad.nav.down || this._stepMenuNav('down', held.a, dt),
        left: pad.nav.left || this._stepMenuNav('left', held.x, dt),
        right: pad.nav.right || this._stepMenuNav('right', held.b, dt),
      },
    };
  }

  resetMenuNav() {
    for (const dir of Object.values(this.menuNav)) {
      dir.held = false;
      dir.timer = 0;
    }
  }

  resetRaceState() {
    this.boost.previous = false;
    this.boost.ready = true;
    this.boost.boostedHold = false;
    this.boost.tapCandidate = false;
    this.boost.heldFor = 0;
    this.combos.up = false;
    this.combos.down = false;
    this.combos.drive = false;
    this.combos.light = false;
    this.combos.horn = false;
  }

  _stepMenuNav(direction, active, dt) {
    const state = this.menuNav[direction];
    if (!active) {
      state.held = false;
      state.timer = 0;
      return false;
    }
    if (!state.held) {
      state.held = true;
      state.timer = NAV_REPEAT_DELAY;
      return true;
    }
    state.timer -= dt;
    if (state.timer <= 0) {
      state.timer = NAV_REPEAT_RATE;
      return true;
    }
    return false;
  }
}
