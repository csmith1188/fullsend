// Stub leftover so tools that still import v5 driveline names do not crash on load.
export function enginePowerFromDelta(d) { return Math.max(0.45, 1 + d * 0.55); }
export function torqueFlatFromDelta(d) { return d * 0.40; }
export function massFromWeight(w) { return Math.max(0.65, Math.min(1.60, (w || 4600) / 4600)); }
export function drivelineSpec() { return { ratedSpeed: 192, launchAccel: 67, P: 1, T: 1, Thigh: 1, mass: 1, cda: 1 }; }
export function gearTable() { return [{ torqueMult: 1.85 }]; }
export function gearedTopSpeed(spec) { return spec && spec.topSpeed ? spec.topSpeed : 192; }
export function tractionLimit() { return 100; }
