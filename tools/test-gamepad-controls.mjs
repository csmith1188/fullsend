import assert from 'node:assert/strict';
import { GamepadControlsMapper } from '../public/src/gamepad.js';

function makePad(buttons = {}) {
  const held = {
    a: false, b: false, x: false, y: false, lb: false, rb: false, lt: false, rt: false,
    start: false, select: false, dpadUp: false, dpadDown: false, dpadLeft: false, dpadRight: false,
    ...buttons,
  };
  const justPressed = Object.fromEntries(Object.keys(held).map((key) => [key, held[key]]));
  return {
    connected: true,
    anyInput: Object.values(held).some(Boolean),
    held,
    justPressed,
    throttle: held.a ? 1 : 0,
    brake: held.b ? 1 : 0,
    steer: 0,
    drift: held.rb,
    boost: held.x,
    shiftUpHeld: false,
    shiftDownHeld: false,
    reverseHeld: false,
    select: false,
    lt: held.lt ? 1 : 0,
    rt: held.rt ? 1 : 0,
    nav: { up: false, down: false, left: false, right: false, axisX: 0 },
  };
}

{
  const mapper = new GamepadControlsMapper();
  const swapped = mapper.map(makePad({ a: true, x: true }), { swapABXY: true });
  assert.equal(swapped.held.b, true);
  assert.equal(swapped.held.y, true);
  assert.equal(swapped.throttle, 0);
  assert.equal(swapped.brake, 1);
  assert.equal(swapped.physicalHeld.a, true);
}

{
  const mapper = new GamepadControlsMapper();
  const mapped = mapper.map(makePad({ x: true, lb: true }), { oneHanded: true, inRace: true });
  assert.equal(mapped.steer, -1);
  assert.equal(mapped.drift, true);

  const throttle = mapper.map(makePad({ y: true }), { oneHanded: true, inRace: true });
  assert.equal(throttle.throttle, 1);
  assert.equal(throttle.boost, true);
  const brake = mapper.map(makePad({ a: true }), { oneHanded: true, inRace: true });
  assert.equal(brake.brake, 1);
  const swappedOneHanded = mapper.map(makePad({ x: true }), {
    swapABXY: true,
    oneHanded: true,
    inRace: true,
  });
  assert.equal(swappedOneHanded.throttle, 1);

  const shift = mapper.map(makePad({ y: true, lt: true, rb: true }), { oneHanded: true, inRace: true });
  assert.equal(shift.throttle, 0);
  assert.equal(shift.shiftUpHeld, true);
  assert.equal(shift.justPressed.shiftUp, true);
  assert.equal(shift.justPressed.selectLight, true);
  assert.equal(mapper.map(makePad({ lt: true, lb: true }), { oneHanded: true, inRace: true }).justPressed.selectDrive, true);
  assert.equal(mapper.map(makePad({ rt: true, lb: true }), { oneHanded: true, inRace: true }).justPressed.selectHorn, true);
}

{
  const mapper = new GamepadControlsMapper();
  const boost = (buttons, dt = 0.05) => mapper.map(makePad(buttons), {
    oneHanded: true,
    inRace: true,
    dt,
  }).boost;

  assert.equal(boost({ y: true }), true);
  assert.equal(boost({}), false);
  assert.equal(boost({ y: true }, 0.5), false);
  assert.equal(boost({}), false);
  assert.equal(boost({ y: true }), false);
  assert.equal(boost({}), false);
  assert.equal(boost({ y: true }), true);
  assert.equal(boost({}), false);
}

{
  const mapper = new GamepadControlsMapper();
  const racePad = mapper.map(makePad({}), { oneHanded: true, inRace: false });
  const menuPad = mapper.mapMenu(racePad);
  assert.equal(menuPad.nav.up, false);

  const faceNav = mapper.mapMenu(mapper.map(makePad({ y: true, lb: true, lt: true }), {
    oneHanded: true,
    inRace: false,
  }));
  assert.equal(faceNav.nav.up, true);
  assert.equal(faceNav.justPressed.a, true);
  assert.equal(faceNav.justPressed.b, true);
}

console.log('Gamepad control mapping checks passed.');
