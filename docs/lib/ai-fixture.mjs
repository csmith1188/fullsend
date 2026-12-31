// PNG-free oval Track for the AI decision demo. Same construction idea as
// tools/ai-lab/fixtures.mjs, but imports game modules at runtime so Vite never
// bundles the parts registry.

const FIXTURE_SIZE = 1024;

function stadiumPoints({ cx = 512, cy = 512, half = 250, radius = 170, arcSteps = 6, straightSteps = 4 } = {}) {
  const pts = [];
  for (let i = 0; i < straightSteps; i++) pts.push({ x: cx - half + (2 * half * i) / straightSteps, y: cy - radius });
  for (let i = 0; i < arcSteps; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / arcSteps;
    pts.push({ x: cx + half + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  for (let i = 0; i < straightSteps; i++) pts.push({ x: cx + half - (2 * half * i) / straightSteps, y: cy + radius });
  for (let i = 0; i < arcSteps; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / arcSteps;
    pts.push({ x: cx - half + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

function densify(spline, closed) {
  const out = [];
  const n = spline.length;
  let s = 0;
  const m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const a = spline[i];
    const b = spline[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(len / 0.5));
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      const nx = a.nx + (b.nx - a.nx) * f;
      const ny = a.ny + (b.ny - a.ny) * f;
      const nl = Math.hypot(nx, ny) || 1;
      out.push({
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        nx: nx / nl,
        ny: ny / nl,
        s: s + len * f,
        halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * f,
        wallOffset: a.wallOffset + (b.wallOffset - a.wallOffset) * f,
      });
    }
    s += len;
  }
  return { pts: out, len: s };
}

export function makeDocsFixtureTrack(game, { surfaceKey = 'PAVEMENT', dirtInner = false } = {}) {
  const { Track } = game.track;
  const { SURFACE_TYPES: S, SURFACE_COLORS, buildTrackSpline } = game.trackData;
  const W = FIXTURE_SIZE;
  const H = FIXTURE_SIZE;
  const halfWidth = 44;
  const wallOffset = 60;
  const baseHeight = 20;
  const mapDef = {
    id: 'docs-fixture',
    controlPoints: stadiumPoints(),
    trackHalfWidth: halfWidth,
    wallOffset,
    laps: 1,
    dirtRanges: [],
    maxHeight: 255,
    branches: [],
  };
  const surf = new Array(W * H).fill(S.OUT_OF_BOUNDS);
  const height = new Float32Array(W * H).fill(baseHeight);
  const road = new Uint8Array(W * H);
  const main = densify(buildTrackSpline(28, mapDef), true);
  const put = (x, y, fn) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return;
    fn(iy * W + ix);
  };
  for (const p of main.pts) {
    for (let side = -1; side <= 1; side += 2) {
      for (let l = p.wallOffset; l <= p.wallOffset + 4; l += 0.5) {
        put(p.x + p.nx * l * side, p.y + p.ny * l * side, (i) => {
          if (!road[i]) surf[i] = S.WALL;
          height[i] = baseHeight + 8;
        });
      }
    }
  }
  const painted = S[surfaceKey] || S.PAVEMENT;
  for (const p of main.pts) {
    for (let l = -p.wallOffset + 0.5; l < p.wallOffset; l += 0.5) {
      const x = p.x + p.nx * l;
      const y = p.y + p.ny * l;
      put(x, y, (i) => {
        road[i] = 1;
        const inner = dirtInner && Math.abs(l) > p.halfWidth * 0.45;
        surf[i] = inner ? S.DIRT : painted;
        height[i] = baseHeight;
      });
    }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const c = SURFACE_COLORS[surf[i]] || SURFACE_COLORS.OFFROAD;
    data[i * 4] = c[0];
    data[i * 4 + 1] = c[1];
    data[i * 4 + 2] = c[2];
    data[i * 4 + 3] = 255;
  }
  const track = new Track({ width: W, height: H, data }, { values: height, width: W, height: H }, mapDef);
  return { track, mapDef };
}
