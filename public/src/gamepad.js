// Standard HTML5 Gamepad API controller support:
//   A (btn 0)                      -> Gas / Confirm
//   B (btn 1)                      -> Brake / Reverse / Back
//   X (btn 2)                      -> Turbo Boost
//   LB (btn 4)                     -> Clutch (disengage power / coast)
//   RB (btn 5)                     -> Drift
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

function makeEmptyPadState() {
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
    const rtDown = isBtnDown(gp, 7);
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
        shiftUp: dpadUpPressed || rStickUpPressed,
        shiftDown: dpadDownPressed || rStickDownPressed,
        start: edge('start', startDown),
        select: edge('select', selectDown),
      },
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
