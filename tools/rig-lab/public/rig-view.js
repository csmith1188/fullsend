// Rig views: the build drawn from its spec. Side view (body as an x-ray shell) and a top view with
// the body off. Every size, colour and motion comes from a spec value, so a part swap or an
// override shows up immediately:
//   ride height = Lift      spring bracket = suspension travel     spring colour = harshness
//   tyre diameter = tyre part   contact patch width = grip on the chosen surface (x downforce load)
//   engine size / glow = power and torque     shaft flow speed = torque    discs = brake factors
//   down arrows = downforce   streamlines / wake = drag area   plates = impact / wear armour
// During scenario playback the live frame drives compression, droop, braking glow and boost.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

const COL = {
  ground: '#1f2a44',
  hl: '#f5c542',
  over: '#e879f9',
  bad: '#f43f5e',
  ok: '#4ade80',
  text: '#eef4ff',
  muted: '#a9bbdc',
  steel: '#9fb3c8',
  tyre: '#151515',
  rim: '#8b95a5',
};
const SURFACE_COL = { PAVEMENT: '#5c6b85', DIRT: '#b7792f', MUD: '#6b4a2b' };

const WHEELBASE = { car: 300, suv: 250, cherokee: 300, truck: 350, minivan: 320 };
const BODY_H = { car: 60, suv: 80, cherokee: 82, truck: 86, minivan: 90 };

// Body silhouettes as fractions of (length, height), rear at x = 0, body bottom at y = 0.
const SHAPES = {
  car: { body: [[0, 0], [1, 0], [1, -0.42], [0.8, -0.52], [0.63, -1], [0.3, -1], [0.16, -0.58], [0, -0.5]], glass: [[0.2, -0.58], [0.32, -0.92], [0.6, -0.92], [0.74, -0.56]] },
  suv: { body: [[0, 0], [1, 0], [1, -0.5], [0.83, -0.57], [0.71, -1], [0.04, -1], [0, -0.92]], glass: [[0.08, -0.62], [0.08, -0.92], [0.68, -0.92], [0.78, -0.6]] },
  cherokee: { body: [[0, 0], [1, 0], [1, -0.5], [0.82, -0.56], [0.7, -1], [0.03, -1], [0, -0.93]], glass: [[0.06, -0.62], [0.06, -0.92], [0.67, -0.92], [0.77, -0.6]] },
  truck: { body: [[0, 0], [1, 0], [1, -0.5], [0.83, -0.55], [0.73, -1], [0.47, -1], [0.45, -0.55], [0, -0.55]], glass: [[0.5, -0.6], [0.5, -0.92], [0.7, -0.92], [0.79, -0.6]] },
  minivan: { body: [[0, 0], [1, 0], [1, -0.45], [0.86, -0.6], [0.72, -1], [0.02, -0.98], [0, -0.9]], glass: [[0.05, -0.62], [0.05, -0.9], [0.7, -0.92], [0.8, -0.62]] },
};

// What to outline when a part from a slot (or a specific option) is hovered in the catalogue.
const SLOT_ELEMENTS = {
  frontSuspension: ['springF'], rearSuspension: ['springR'], frontAxle: ['hubF', 'axleF'], rearAxle: ['hubR', 'axleR'],
  frontBrakes: ['brakeF'], rearBrakes: ['brakeR'], steering: ['steer'], engine: ['engine'], tires: ['tires'],
  transmission: ['trans'], drivetrain: ['shafts'],
};
const OPTION_ELEMENTS = {
  opt_spoiler: ['wing'], opt_side_skirts: ['skirts'], opt_armor: ['plates'], opt_skid_plate: ['skid'], opt_sliders: ['sliders'],
  opt_stinger: ['stinger'], opt_roll_cage: ['cage'], opt_snorkel: ['snorkel'], opt_light_bar: ['lightbar'],
  opt_long_arms: ['springF', 'springR'], opt_sway_bars: ['springF', 'springR'], opt_lockers: ['diffs'], opt_sye: ['shafts'],
  opt_turbo: ['engine'], opt_supercharger: ['engine'], opt_intake: ['engine'],
};

function tyreSize(build) {
  const id = build?.parts?.tires?.partId || '';
  const m = /(\d{2})/.exec(id);
  return m ? Number(m[1]) : null;
}

function poly(ctx, pts) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

function spring(ctx, x, yTop, yBot, width, coils) {
  const len = yBot - yTop;
  ctx.beginPath();
  ctx.moveTo(x, yTop);
  for (let i = 0; i <= coils * 2; i++) {
    const y = yTop + (len * (i + 0.5)) / (coils * 2 + 1);
    ctx.lineTo(x + (i % 2 ? width : -width), y);
  }
  ctx.lineTo(x, yBot);
  ctx.stroke();
}

function arrow(ctx, x1, y1, x2, y2, head = 6) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a - 0.45), y2 - head * Math.sin(a - 0.45));
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a + 0.45), y2 - head * Math.sin(a + 0.45));
  ctx.stroke();
}

/**
 * Match the backing store to the element (crisp at any DPI) and return a drawing space that is
 * at least minW x minH logical pixels: below that the whole drawing scales down, above it the
 * extra room is just more canvas, so text stays at its true size.
 */
export function fitCanvas(canvas, minW = 0, minH = 0) {
  const cw = Math.max(1, canvas.clientWidth);
  const ch = Math.max(1, canvas.clientHeight);
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(cw * dpr);
  const bh = Math.round(ch * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const s = Math.min(1, minW ? cw / minW : 1, minH ? ch / minH : 1);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr * s, 0, 0, dpr * s, 0, 0);
  return { ctx, W: cw / s, H: ch / s };
}

function label(ctx, text, x, y, { color = COL.text, align = 'left', size = 13, bold = false, bg = null } = {}) {
  ctx.font = `${bold ? '700 ' : ''}${size}px system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  if (bg) {
    const w = ctx.measureText(text).width + 8;
    const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w + 4 : x - 4;
    ctx.fillStyle = bg;
    ctx.fillRect(x0, y - size * 0.75, w, size * 1.5);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function glowOutline(ctx, draw) {
  ctx.save();
  ctx.strokeStyle = COL.hl;
  ctx.lineWidth = 3;
  ctx.shadowColor = COL.hl;
  ctx.shadowBlur = 12;
  draw();
  ctx.stroke();
  ctx.restore();
}

export class RigView {
  constructor({ side, top, mods }) {
    this.side = side;
    this.top = top;
    this.mods = mods;
    this.data = null;
    this.live = null;
    this.surface = 'PAVEMENT';
    this.animate = true;
    this.hl = new Set();
    this.t0 = performance.now();
    this.wheelAngle = 0;
    this.lastT = 0;
    const loop = (now) => {
      this.draw(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  setData(derived) { this.data = derived; }
  setLive(frame) { this.live = frame; }
  setSurface(s) { this.surface = s; }
  setAnimate(on) { this.animate = on; }
  setHighlight(slot, partId) {
    this.hl = new Set();
    if (!slot) return;
    for (const e of SLOT_ELEMENTS[slot] || []) this.hl.add(e);
    if (slot === 'options' && partId) for (const e of OPTION_ELEMENTS[partId] || ['frame']) this.hl.add(e);
  }

  /** Everything both views need, worked out once per frame from the spec. */
  model() {
    const { mods } = this;
    const P = mods.physics;
    const { spec, stats, build, params } = this.data;
    const over = Object.fromEntries(params.map((p) => [p.key, p.overridden]));
    const body = stats.body || 'cherokee';
    const lift = clamp(spec.liftFactor ?? 0.5, 0, P.LIFT_FACTOR_MAX);
    const travel = P.mechOf(spec, 'travel');
    const size = tyreSize(build);
    const live = this.live;
    const liveSurface = live ? (live.surface === 'MUD' || live.surface === 'WATER' ? 'MUD' : /DIRT|ROCK|GRASS|OFFROAD/.test(live.surface) ? 'DIRT' : 'PAVEMENT') : null;
    const surf = liveSurface || this.surface;
    const material = P.materialFor(surf);
    const speed = live ? live.speed : 0;
    const dfLoad = P.mechOf(spec, 'downforce') * (speed / P.RATED_REF_SPEED) ** 2 / clamp(spec.mass ?? 1, 0.2, 5);
    const grip = material.grip * P.mechGripFor(spec, surf) * (1 + dfLoad);
    const installed = new Set(mods.parts.getAllInstalledParts(build).map((p) => p.partId));
    return {
      P, spec, stats, build, over, body, lift, travel, size, surf, grip, dfLoad, installed,
      missing: new Set(mods.parts.REQUIRED_SLOTS.filter((s) => !build.parts?.[s.key]).map((s) => s.key)),
      powerN: (spec.P ?? 4900) / P.NEUTRAL_POWER,
      torqueN: (spec.T ?? 77) / 77,
      color: mods.parts.LIVERY_COLORS[mods.parts.getBuildColorIdx(build)]?.hex || '#2da5ff',
      capacity: P.bottomOutCapacity(lift),
      safeLanding: P.landingSafeSpeed(lift, travel),
      lockDeg: clamp(16 + 14 * (spec.handlingFactor ?? 1), 10, 40),
    };
  }

  draw(now) {
    const t = (now - this.t0) / 1000;
    const dt = Math.min(0.05, t - this.lastT);
    this.lastT = t;
    if (!this.data) return;
    const m = this.model();
    const spin = this.live ? this.live.speed : 40;
    this.wheelAngle += (spin / 30) * dt;
    this.drawSide(m, t);
    this.drawTop(m, t);
  }

  // -----------------------------------------------------------------------------------------
  drawSide(m, t) {
    const { ctx, W, H } = fitCanvas(this.side, 840, 290);
    ctx.clearRect(0, 0, W, H);
    const live = this.live;
    const groundY = H - 40;
    const cx = W / 2 - 10;
    const wb = WHEELBASE[m.body] || 300;
    const R = m.size ? 30 + (m.size - 28) * 1.6 : 30;
    const xF = cx + wb / 2;
    const xR = cx - wb / 2;
    const rideH = -6 + m.lift * 34; // body bottom above the hub
    const tr = clamp(14 + m.lift * 14 + m.travel * 0.9, 4, 64); // travel range (px)

    // Suspension state: s > 0 compresses (body sinks), air droops the wheels.
    let sF = 0;
    let sR = 0;
    let airLift = 0;
    let bottomed = false;
    if (live) {
      if (live.air) {
        sF = sR = -tr * 0.35;
        airLift = clamp(18 + Math.max(0, live.z - live.g) * 3, 18, 70);
      } else {
        const cF = live.compF / m.capacity;
        const cR = live.compR / m.capacity;
        bottomed = cF >= 1 || cR >= 1;
        sF = clamp(cF, 0, 1.05) * tr * 0.65;
        sR = clamp(cR, 0, 1.05) * tr * 0.65;
      }
    } else if (this.animate) {
      // Sweep the full travel: full droop (-0.35) to the bump stop (+0.65).
      sF = (0.15 + 0.5 * Math.sin(t * 1.7)) * tr;
      sR = (0.15 + 0.5 * Math.sin(t * 1.7 - 0.9)) * tr;
    }

    // Ground and surface band.
    ctx.fillStyle = COL.ground;
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = SURFACE_COL[m.surf] || COL.ground;
    ctx.globalAlpha = 0.55;
    ctx.fillRect(0, groundY, W, 6);
    ctx.globalAlpha = 1;
    label(ctx, `${m.surf.toLowerCase()}${live ? ' (live)' : ''}`, 12, groundY + 16, { color: COL.muted });

    const bodyF = groundY - R - rideH + sF - airLift;
    const bodyR = groundY - R - rideH + sR - airLift;
    const bodyAt = (x) => lerp(bodyR, bodyF, (x - xR) / wb);
    // Grounded wheels sit on the ground and the body moves; airborne wheels hang at full droop.
    const wheelHubY = (body) => (live?.air ? body + rideH + tr * 0.35 : groundY - R);
    const hFy = wheelHubY(bodyF);
    const hRy = wheelHubY(bodyR);

    // Drag streamlines (count / weight by CdA) and wake.
    const cda = m.spec.cda ?? 1;
    const bodyH = BODY_H[m.body] || 80;
    const flow = (t * 120) % 24; // one dash period, so the wrap is seamless
    ctx.save();
    ctx.strokeStyle = m.over.cda ? COL.over : '#7dd3fc';
    ctx.globalAlpha = clamp(0.25 + cda * 0.3, 0.2, 0.8);
    ctx.lineWidth = 1 + cda;
    ctx.setLineDash([14, 10]);
    // Paths run nose to tail; a negative offset moves the dashes along them, so the air streams rearward.
    ctx.lineDashOffset = -flow;
    const front = xF + R + 50;
    for (let i = 0; i < 3; i++) {
      const y0 = bodyF - bodyH * (0.3 + i * 0.3) - 8;
      ctx.beginPath();
      ctx.moveTo(W - 10, y0);
      ctx.bezierCurveTo(front + 40, y0, front, y0 - 30 - i * 6, cx, bodyAt(cx) - bodyH - 12 - i * 10);
      ctx.lineTo(xR - R - 40, bodyR - bodyH * 0.8 - i * 8);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const wakeN = Math.round(2 + cda * 4);
    for (let i = 0; i < wakeN; i++) {
      const wx = xR - R - 50 - i * 14;
      const wy = bodyR - bodyH * 0.5 + Math.sin(t * 6 + i) * 8 * cda;
      ctx.beginPath();
      ctx.arc(wx, wy, 4 + i * 1.5 * cda, 0, Math.PI * 1.5);
      ctx.stroke();
    }
    ctx.restore();
    label(ctx, `drag CdA ${cda.toFixed(2)}`, W - 12, 18, { align: 'right', color: m.over.cda ? COL.over : '#7dd3fc' });

    // Body shell (x-ray: translucent so the engine and springs show through).
    const shape = SHAPES[m.body] || SHAPES.cherokee;
    const ohR = 46;
    const ohF = 56;
    const x0 = xR - R - ohR;
    const Lb = xF + R + ohF - x0;
    const toXY = ([fx, fy]) => {
      const x = x0 + fx * Lb;
      return [x, bodyAt(x) + fy * bodyH];
    };
    const bodyPts = shape.body.map(toXY);
    ctx.save();
    poly(ctx, bodyPts);
    ctx.fillStyle = m.color;
    ctx.globalAlpha = 0.28;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = m.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    poly(ctx, shape.glass.map(toXY));
    ctx.fillStyle = 'rgba(160, 210, 255, 0.18)';
    ctx.fill();
    ctx.restore();

    // Roll cage, snorkel, light bar.
    if (m.installed.has('opt_roll_cage')) {
      ctx.save();
      ctx.strokeStyle = COL.steel;
      ctx.lineWidth = 3;
      const g = shape.glass.map(toXY);
      ctx.beginPath();
      ctx.moveTo(g[0][0], g[0][1] + 20);
      ctx.lineTo(g[1][0], g[1][1] + 4);
      ctx.lineTo(g[2][0], g[2][1] + 4);
      ctx.lineTo(g[3][0], g[3][1] + 20);
      ctx.moveTo(g[1][0], g[1][1] + 4);
      ctx.lineTo(g[3][0], g[3][1] + 20);
      ctx.stroke();
      if (this.hl.has('cage')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(g[0][0] - 4, g[1][1], g[3][0] - g[0][0] + 8, g[0][1] - g[1][1] + 22); });
      ctx.restore();
    }
    if (m.installed.has('opt_snorkel')) {
      const [sx, sy] = toXY([0.8, -0.55]);
      ctx.fillStyle = '#222';
      ctx.fillRect(sx - 3, sy - bodyH * 0.55, 7, bodyH * 0.55);
      if (this.hl.has('snorkel')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(sx - 5, sy - bodyH * 0.55 - 2, 11, bodyH * 0.55 + 4); });
    }
    if (m.installed.has('opt_light_bar')) {
      const [lx, ly] = toXY([0.45, -1]);
      ctx.fillStyle = '#fff6a8';
      ctx.fillRect(lx - 40, ly - 7, 80, 5);
      if (this.hl.has('lightbar')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(lx - 42, ly - 9, 84, 9); });
    }

    // Engine (size: power and torque, glow: power, pulse: rpm).
    if (!m.missing.has('engine')) {
      const ew = 34 + 30 * clamp(m.powerN, 0.4, 2.2);
      const eh = 20 + 16 * clamp(m.torqueN, 0.4, 2.2);
      const ex = xF - 10 - ew / 2;
      const ey = bodyAt(ex) - eh - 6;
      const rpm = live ? clamp(live.rpm, 0, 1.2) : 0.5;
      const pulse = 0.65 + 0.35 * Math.sin(t * (6 + rpm * 30));
      const glow = ctx.createRadialGradient(ex + ew / 2, ey + eh / 2, 4, ex + ew / 2, ey + eh / 2, ew);
      glow.addColorStop(0, `rgba(255, 140, 40, ${clamp(0.25 + m.powerN * 0.35, 0.2, 0.95) * pulse})`);
      glow.addColorStop(1, 'rgba(255, 140, 40, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(ex - ew / 2, ey - eh, ew * 2, eh * 3);
      ctx.fillStyle = '#4b3a2a';
      ctx.strokeStyle = m.over.power || m.over.torque ? COL.over : '#ff9a3c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ex, ey, ew, eh, 4);
      ctx.fill();
      ctx.stroke();
      for (let i = 0; i < 4; i++) ctx.fillRect(ex + 4 + i * (ew - 8) / 4, ey - 5, (ew - 8) / 4 - 3, 5);
      if (m.installed.has('opt_turbo') || m.installed.has('opt_supercharger')) {
        ctx.fillStyle = '#c0c8d4';
        ctx.beginPath();
        ctx.arc(ex - 8, ey + eh / 2, 7, 0, Math.PI * 2);
        ctx.fill();
      }
      if (this.hl.has('engine')) glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(ex - 4, ey - 9, ew + 8, eh + 13, 6); });
      label(ctx, `P ${Math.round(m.spec.P)} · T ${Math.round(m.spec.T)}`, ex + ew / 2, ey - 16, { align: 'center', color: m.over.power || m.over.torque ? COL.over : '#ffb36b', bold: true });
    } else {
      label(ctx, 'NO ENGINE', xF - 40, bodyAt(xF) - 30, { align: 'center', color: COL.bad, bold: true });
    }

    // Boost flame.
    if (live?.boost) {
      const fx = x0 - 4;
      const fy = bodyR - 10;
      const len = 30 + Math.random() * 25;
      const g = ctx.createLinearGradient(fx, fy, fx - len, fy);
      g.addColorStop(0, 'rgba(120,200,255,0.95)');
      g.addColorStop(1, 'rgba(255,80,20,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(fx, fy - 7);
      ctx.lineTo(fx - len, fy);
      ctx.lineTo(fx, fy + 7);
      ctx.fill();
      label(ctx, 'BOOST', fx - 20, fy - 16, { color: '#7dd3fc', bold: true, align: 'center' });
    }

    // Wing + downforce arrows.
    const df = m.P.mechOf(m.spec, 'downforce');
    if (m.installed.has('opt_spoiler')) {
      const [wx, wy] = toXY([0.06, -1]);
      ctx.fillStyle = '#333c4d';
      ctx.fillRect(wx - 6, wy - 22, 50, 6);
      ctx.fillRect(wx + 8, wy - 16, 4, 16);
      ctx.fillRect(wx + 30, wy - 16, 4, 16);
      if (this.hl.has('wing')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(wx - 8, wy - 24, 54, 26); });
    }
    if (m.installed.has('opt_side_skirts') && this.hl.has('skirts')) {
      glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(xR + R, bodyAt(cx) - 8, wb - 2 * R, 10); });
    }
    if (df > 0) {
      const liveScale = live ? 0.4 + (live.speed / (m.spec.topSpeed || 192)) ** 2 : 1;
      const n = Math.max(2, Math.round(df * 14));
      ctx.save();
      ctx.strokeStyle = m.over.downforce ? COL.over : '#a78bfa';
      ctx.lineWidth = 2;
      for (let i = 0; i < n; i++) {
        const ax = xR + (wb * (i + 0.5)) / n;
        const top = bodyAt(ax) - bodyH - 22 - df * 70 * liveScale;
        arrow(ctx, ax, top, ax, bodyAt(ax) - bodyH - 6);
      }
      ctx.restore();
      label(ctx, `downforce ${df.toFixed(2)} g @ rated${live ? ` · +${Math.round(m.dfLoad * 100)}% load now` : ''}`, cx, bodyAt(cx) - bodyH - 36 - df * 70, { align: 'center', color: m.over.downforce ? COL.over : '#a78bfa' });
    }

    // Armour: bumpers (impact), stinger, skid plate (wear + skid), sliders.
    const imp = clamp(m.spec.impactArmor ?? 0, 0, 0.7);
    const plateW = 3 + imp * 22;
    ctx.fillStyle = m.over.impactArmor ? COL.over : COL.steel;
    const bumperF = [x0 + Lb, bodyF - 34];
    const bumperR = [x0, bodyR - 34];
    ctx.fillRect(bumperF[0], bumperF[1], plateW, 30);
    ctx.fillRect(bumperR[0] - plateW, bumperR[1], plateW, 30);
    if (this.hl.has('plates')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(bumperF[0] - 2, bumperF[1] - 2, plateW + 4, 34); ctx.rect(bumperR[0] - plateW - 2, bumperR[1] - 2, plateW + 4, 34); });
    if (m.installed.has('opt_stinger')) {
      ctx.strokeStyle = COL.steel;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(bumperF[0] + plateW, bumperF[1] + 26);
      ctx.lineTo(bumperF[0] + plateW + 26, bumperF[1] - 18);
      ctx.stroke();
      if (this.hl.has('stinger')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(bumperF[0] + plateW - 2, bumperF[1] - 22, 32, 52); });
    }
    const wear = clamp(m.spec.wearArmor ?? 0, 0, 0.7);
    const skid = m.P.mechOf(m.spec, 'skid');
    const skidT = 2 + (wear + skid) * 10;
    ctx.fillStyle = m.over.wearArmor ? COL.over : '#6b7a90';
    ctx.fillRect(xR + R * 0.6, bodyAt(cx) - 1, wb - R * 1.2, skidT);
    if (this.hl.has('skid')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(xR + R * 0.6 - 2, bodyAt(cx) - 3, wb - R * 1.2 + 4, skidT + 4); });
    if (m.installed.has('opt_sliders')) {
      ctx.fillStyle = '#4b5563';
      ctx.fillRect(xR + R + 10, bodyAt(cx) - 12, wb - 2 * R - 20, 6);
      if (this.hl.has('sliders')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(xR + R + 8, bodyAt(cx) - 14, wb - 2 * R - 16, 10); });
    }

    // Springs + travel brackets, then wheels.
    const damp = m.P.mechOf(m.spec, 'damping');
    const springCol = damp < 0.95 ? '#60a5fa' : damp > 1.05 ? '#f87171' : '#cbd5e1';
    const drawCorner = (key, x, hubY, bodyY) => {
      const springKey = key === 'F' ? 'springF' : 'springR';
      const missingSusp = m.missing.has(key === 'F' ? 'frontSuspension' : 'rearSuspension');
      ctx.save();
      ctx.strokeStyle = missingSusp ? COL.bad : bottomed ? COL.bad : springCol;
      ctx.lineWidth = 3;
      if (missingSusp) ctx.setLineDash([5, 5]);
      const mountY = bodyY - 10;
      spring(ctx, x - R * 0.55, mountY, hubY - 4, 7, 5);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(x - R * 0.55, hubY);
      ctx.lineTo(x, hubY);
      ctx.stroke();
      ctx.restore();
      if (this.hl.has(springKey)) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - R * 0.55 - 11, mountY - 3, 22, hubY - mountY + 4); });
      // Travel bracket beside the spring: full range, static point, live position.
      // The bracket rides with the body: bump stop above, full droop below the hub's rest point.
      const bx = x - R * 0.55 - 20;
      const restHub = bodyY + rideH;
      const topStop = restHub - tr * 0.65;
      const botStop = restHub + tr * 0.35;
      ctx.save();
      ctx.strokeStyle = m.over.travel || m.over.lift ? COL.over : '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx + 4, topStop);
      ctx.lineTo(bx, topStop);
      ctx.lineTo(bx, botStop);
      ctx.lineTo(bx + 4, botStop);
      ctx.stroke();
      ctx.fillStyle = bottomed ? COL.bad : COL.hl;
      ctx.beginPath();
      ctx.arc(bx, hubY, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    drawCorner('R', xR, hRy, bodyR);
    drawCorner('F', xF, hFy, bodyF);

    const drawWheel = (key, x, hubY) => {
      const isFront = key === 'F';
      const missingTyre = m.missing.has('tires');
      const missingAxle = m.missing.has(isFront ? 'frontAxle' : 'rearAxle');
      // Contact patch: width = effective grip, colour by how much grip.
      if (!live?.air && !missingTyre) {
        const pw = clamp(R * 1.5 * m.grip, 6, R * 2.4);
        const gc = m.grip >= 1 ? COL.ok : m.grip >= 0.7 ? '#facc15' : COL.bad;
        ctx.save();
        ctx.fillStyle = gc;
        ctx.shadowColor = gc;
        ctx.shadowBlur = 10;
        ctx.fillRect(x - pw / 2, groundY - 2, pw, 5);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(x, hubY);
      ctx.fillStyle = COL.tyre;
      ctx.strokeStyle = missingTyre ? COL.bad : '#2b2b2b';
      ctx.lineWidth = 3;
      if (missingTyre) ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      if (!missingTyre) ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      // Tread blocks rotate with the wheel.
      if (!missingTyre) {
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 4;
        for (let i = 0; i < 12; i++) {
          const a = this.wheelAngle + (i * Math.PI) / 6;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (R - 6), Math.sin(a) * (R - 6));
          ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
          ctx.stroke();
        }
      }
      // Brake: disc (or drum) sized by its factor; glows when braking.
      const bf = isFront ? (m.spec.frontBrakeFactor ?? 1) : (m.spec.rearBrakeFactor ?? 1);
      const brakePart = m.build.parts?.[isFront ? 'frontBrakes' : 'rearBrakes']?.partId || '';
      const drum = /drum/.test(brakePart);
      const br = R * (0.3 + 0.2 * clamp(bf, 0, 1.5));
      const heat = live ? clamp(live.brake * (0.4 + bf * 0.6), 0, 1) : 0;
      ctx.fillStyle = heat > 0 ? `rgb(${Math.round(lerp(90, 255, heat))}, ${Math.round(lerp(96, 70, heat))}, 60)` : drum ? '#555b66' : '#6f7785';
      ctx.beginPath();
      ctx.arc(0, 0, br, 0, Math.PI * 2);
      ctx.fill();
      if (!drum) {
        ctx.fillStyle = (isFront ? m.over.frontBrake : m.over.rearBrake) ? COL.over : '#e11d48';
        ctx.fillRect(-br * 0.35, -br - 4, br * 0.7, 8 + br * 0.25);
      }
      ctx.fillStyle = COL.rim;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (missingAxle) label(ctx, 'NO AXLE', x, hubY, { align: 'center', color: COL.bad, bold: true, bg: 'rgba(0,0,0,0.6)' });
      if (this.hl.has('tires') || (isFront && this.hl.has('steer'))) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, hubY, R + 3, 0, Math.PI * 2); });
      if (this.hl.has(isFront ? 'brakeF' : 'brakeR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, hubY, br + 3, 0, Math.PI * 2); });
      if (this.hl.has(isFront ? 'hubF' : 'hubR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, hubY, R * 0.3, 0, Math.PI * 2); });
    };
    drawWheel('R', xR, hRy);
    drawWheel('F', xF, hFy);

    // Mass at the centre of gravity.
    const cgX = cx + 10;
    const cgY = bodyAt(cgX) - bodyH * 0.38;
    const mass = m.spec.mass ?? 1;
    ctx.save();
    ctx.strokeStyle = m.over.mass ? COL.over : '#e2e8f0';
    ctx.lineWidth = 2;
    arrow(ctx, cgX, cgY, cgX, cgY + 16 + mass * 22, 7);
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(cgX, cgY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(cgX, cgY);
    ctx.arc(cgX, cgY, 7, 0, Math.PI / 2);
    ctx.lineTo(cgX, cgY);
    ctx.arc(cgX, cgY, 7, Math.PI, Math.PI * 1.5);
    ctx.fill();
    ctx.restore();
    label(ctx, `${Math.round(mass * 4600).toLocaleString()} lb`, cgX + 12, cgY + 12, { color: m.over.mass ? COL.over : COL.text, bold: true });

    // Ride height dimension and callouts.
    const dimX = xR - R - ohR - 40;
    const bottomY = bodyR;
    ctx.save();
    ctx.strokeStyle = m.over.lift ? COL.over : COL.hl;
    ctx.lineWidth = 1.5;
    arrow(ctx, dimX, groundY, dimX, bottomY + 2, 5);
    arrow(ctx, dimX, bottomY + 2, dimX, groundY, 5);
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(dimX - 8, bottomY);
    ctx.lineTo(x0, bottomY);
    ctx.stroke();
    ctx.restore();
    label(ctx, `Lift ${m.lift.toFixed(2)}`, dimX - 8, (groundY + bottomY) / 2 - 8, { align: 'right', color: m.over.lift ? COL.over : COL.hl, bold: true });
    label(ctx, `clears ${m.P.bellyClearance(m.lift).toFixed(2)} wu`, dimX - 8, (groundY + bottomY) / 2 + 8, { align: 'right', color: COL.muted });

    const tyreText = m.size ? `${m.size}" tyres` : 'NO TYRES';
    label(ctx, `${tyreText} · grip ${m.grip.toFixed(2)} on ${m.surf.toLowerCase()}`, W - 12, groundY + 16, { align: 'right', color: m.size ? (m.grip >= 1 ? COL.ok : '#facc15') : COL.bad });
    label(ctx, `travel ${m.travel >= 0 ? '+' : ''}${m.travel.toFixed(0)} · safe landing ${m.safeLanding.toFixed(0)} wu/s · bottom-out ${(m.capacity / m.P.GRAVITY).toFixed(1)} g`, 12, groundY + 32, { color: m.over.travel || m.over.lift ? COL.over : COL.muted });
    label(ctx, `brakes F ${(m.spec.frontBrakeFactor ?? 1).toFixed(2)} / R ${(m.spec.rearBrakeFactor ?? 1).toFixed(2)}`, 12, 18, { color: m.over.frontBrake || m.over.rearBrake ? COL.over : '#fb7185' });

    if (bottomed) label(ctx, 'BOTTOM OUT', cx, 22, { align: 'center', color: COL.bad, bold: true, size: 18 });
    else if (live?.air) label(ctx, 'AIRBORNE · wheels at full droop', cx, 22, { align: 'center', color: '#7dd3fc', bold: true, size: 16 });
    else if (live?.drift) label(ctx, 'DRIFT', cx, 22, { align: 'center', color: '#fbbf24', bold: true, size: 16 });
  }

  // -----------------------------------------------------------------------------------------
  drawTop(m, t) {
    const { ctx, W, H } = fitCanvas(this.top, 760, 290);
    ctx.clearRect(0, 0, W, H);
    const live = this.live;
    const cx = W / 2 - 30;
    const cy = H / 2 - 6;
    const wb = WHEELBASE[m.body] || 300;
    const xF = cx + wb / 2;
    const xR = cx - wb / 2;
    const track = 150;
    const yL = cy - track / 2;
    const yRt = cy + track / 2;
    const R = m.size ? 30 + (m.size - 28) * 1.6 : 30;
    const tyreW = m.size ? 16 + (m.size - 28) * 1.1 : 16;

    // Body outline (off), dashed.
    ctx.save();
    ctx.strokeStyle = m.color;
    ctx.globalAlpha = 0.35;
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(xR - R - 46, yL - 22, wb + 2 * R + 102, track + 44, 18);
    ctx.stroke();
    ctx.restore();
    // Frame rails.
    ctx.fillStyle = '#334155';
    ctx.fillRect(xR - R - 30, cy - 34, wb + 2 * R + 70, 8);
    ctx.fillRect(xR - R - 30, cy + 26, wb + 2 * R + 70, 8);
    for (let i = 0; i < 5; i++) ctx.fillRect(xR - R - 20 + i * ((wb + 2 * R + 40) / 4), cy - 30, 6, 60);

    // Driveline: engine, transmission, transfer case, shafts, diffs.
    const mode = m.spec.drivetrainMode || 'AWD';
    const toFront = mode !== 'RWD';
    const toRear = mode !== 'FWD';
    const ew = 34 + 30 * clamp(m.powerN, 0.4, 2.2);
    const eh = 40 + 14 * clamp(m.torqueN, 0.4, 2.2);
    const ex = xF - 40 - ew;
    const tx = ex - 46;
    const flowSpeed = 40 + 90 * clamp(m.torqueN, 0.3, 2.5);
    const shaftW = 3 + 3 * clamp(m.torqueN, 0.4, 2);
    const noDrive = m.missing.has('drivetrain') || m.missing.has('transmission') || m.missing.has('engine');
    const shaft = (x1, y1, x2, y2, key) => {
      ctx.save();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = shaftW + 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (!noDrive) {
        ctx.strokeStyle = m.over.torque ? COL.over : '#fbbf24';
        ctx.lineWidth = shaftW - 1;
        ctx.setLineDash([8, 10]);
        ctx.lineDashOffset = -((t * flowSpeed) % 18);
        ctx.stroke();
      }
      ctx.restore();
      if (this.hl.has(key)) glowOutline(ctx, () => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); });
    };
    const diff = (x, y, locked) => {
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fill();
      if (locked) label(ctx, 'LOCKED', x, y + 22, { align: 'center', color: '#fbbf24', size: 12, bold: true });
      if (this.hl.has('diffs')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); });
    };
    const locked = m.installed.has('opt_lockers');

    // Axles (beam vs independent halves).
    const axle = (x, key, slot) => {
      const partId = m.build.parts?.[slot]?.partId || '';
      if (!partId) {
        ctx.save();
        ctx.strokeStyle = COL.bad;
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x, yL);
        ctx.lineTo(x, yRt);
        ctx.stroke();
        ctx.restore();
        label(ctx, 'NO AXLE', x, cy, { align: 'center', color: COL.bad, bold: true, bg: 'rgba(0,0,0,0.6)' });
        return;
      }
      const independent = /independent/.test(partId);
      const heavy = /heavy/.test(partId);
      ctx.save();
      ctx.strokeStyle = independent ? '#94a3b8' : '#64748b';
      ctx.lineWidth = heavy ? 11 : independent ? 4 : 7;
      ctx.beginPath();
      ctx.moveTo(x, yL + 8);
      ctx.lineTo(x, yRt - 8);
      ctx.stroke();
      if (independent) {
        ctx.fillStyle = '#cbd5e1';
        for (const yy of [yL + 18, cy - 16, cy + 16, yRt - 18]) {
          ctx.beginPath();
          ctx.arc(x, yy, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      if (this.hl.has(key)) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - 9, yL + 6, 18, track - 12); });
      label(ctx, independent ? 'IFS' : heavy ? 'heavy beam' : 'solid beam', x, yRt + 30, { align: 'center', color: COL.muted, size: 12 });
    };
    axle(xF, 'axleF', 'frontAxle');
    axle(xR, 'axleR', 'rearAxle');

    // Shafts from the gearbox to the driven axles.
    const tcX = tx - 30;
    if (toFront && toRear) {
      shaft(tx, cy, tcX, cy, 'shafts');
      shaft(tcX, cy - 4, xF, cy - 4, 'shafts');
      shaft(tcX, cy + 4, xR, cy + 4, 'shafts');
    } else if (toFront) {
      shaft(ex, cy, xF, cy, 'shafts');
    } else {
      shaft(tx, cy, xR, cy, 'shafts');
    }
    if (toFront) diff(xF, cy, locked);
    if (toRear) diff(xR, cy, locked);
    if (toFront && toRear) {
      ctx.fillStyle = '#52525b';
      ctx.fillRect(tcX - 12, cy - 14, 24, 28);
      label(ctx, mode === 'AWD' ? 'centre diff' : 'transfer case', tcX, cy - 24, { align: 'center', color: COL.muted, size: 12 });
    }

    // Transmission.
    if (!m.missing.has('transmission')) {
      ctx.fillStyle = '#3f3f46';
      ctx.strokeStyle = '#a1a1aa';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(tx, cy - 16, 46, 32, 4);
      ctx.fill();
      ctx.stroke();
      const tlabel = `${m.spec.transmissionMode === 'MANUAL' ? 'MAN' : 'AUTO'} ${m.spec.maxGears}`;
      label(ctx, tlabel, tx + 23, cy, { align: 'center', size: 12, bold: true });
      if (live) label(ctx, `gear ${live.gear}`, tx + 23, cy + 26, { align: 'center', size: 12, color: '#fbbf24' });
    } else {
      label(ctx, 'NO GEARBOX', tx + 23, cy, { align: 'center', color: COL.bad, bold: true });
    }
    if (this.hl.has('trans')) glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(tx - 3, cy - 19, 52, 38, 5); });

    // Engine.
    if (!m.missing.has('engine')) {
      const rpm = live ? clamp(live.rpm, 0, 1.2) : 0.5;
      const pulse = 0.65 + 0.35 * Math.sin(t * (6 + rpm * 30));
      const glow = ctx.createRadialGradient(ex + ew / 2, cy, 4, ex + ew / 2, cy, ew);
      glow.addColorStop(0, `rgba(255, 140, 40, ${clamp(0.25 + m.powerN * 0.35, 0.2, 0.95) * pulse})`);
      glow.addColorStop(1, 'rgba(255, 140, 40, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(ex - ew / 2, cy - eh, ew * 2, eh * 2);
      ctx.fillStyle = '#4b3a2a';
      ctx.strokeStyle = m.over.power || m.over.torque ? COL.over : '#ff9a3c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ex, cy - eh / 2, ew, eh, 5);
      ctx.fill();
      ctx.stroke();
      const name = this.mods.parts.PARTS_CATALOG[m.build.parts.engine.partId]?.name || 'engine';
      label(ctx, name, ex + ew / 2, cy - eh / 2 - 10, { align: 'center', size: 12, color: '#ffb36b' });
    }
    if (this.hl.has('engine')) glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(ex - 4, cy - eh / 2 - 4, ew + 8, eh + 8, 6); });

    // Wheels: width by tyre size, inner stripe by grip; fronts steer through the lock.
    const steerA = live ? (live.steer || 0) * (m.lockDeg * Math.PI / 180) : (this.animate ? Math.sin(t * 0.9) * (m.lockDeg * Math.PI / 180) : 0);
    const wheel = (x, y, steer, isFront) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(steer);
      const L = R * 1.8;
      if (m.missing.has('tires')) {
        ctx.strokeStyle = COL.bad;
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 2;
        ctx.strokeRect(-L / 2, -tyreW / 2, L, tyreW);
      } else {
        ctx.fillStyle = COL.tyre;
        ctx.fillRect(-L / 2, -tyreW / 2, L, tyreW);
        const gc = m.grip >= 1 ? COL.ok : m.grip >= 0.7 ? '#facc15' : COL.bad;
        ctx.fillStyle = gc;
        ctx.globalAlpha = 0.85;
        const pw = clamp(L * 0.55 * m.grip, 6, L);
        ctx.fillRect(-pw / 2, -tyreW / 2 + 2, pw, tyreW - 4);
        ctx.globalAlpha = 1;
      }
      // Brake rotor on the inboard side.
      const bf = isFront ? (m.spec.frontBrakeFactor ?? 1) : (m.spec.rearBrakeFactor ?? 1);
      const heat = live ? clamp(live.brake * (0.4 + bf * 0.6), 0, 1) : 0;
      const rl = R * (0.6 + 0.6 * clamp(bf, 0, 1.5));
      ctx.fillStyle = heat > 0 ? `rgb(${Math.round(lerp(120, 255, heat))}, 80, 60)` : '#e11d48';
      const inboard = y < cy ? 1 : -1;
      ctx.fillRect(-rl / 2, inboard * (tyreW / 2 + 1) - (inboard < 0 ? 5 : 0), rl, 5);
      ctx.restore();
      if (this.hl.has('tires') || (isFront && this.hl.has('steer'))) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - R * 0.95, y - tyreW / 2 - 3, R * 1.9, tyreW + 6); });
      if (this.hl.has(isFront ? 'brakeF' : 'brakeR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - rl / 2 - 2, y - tyreW / 2 - 8, rl + 4, tyreW + 16); });
      // Coil-over at the corner, size by travel.
      const coil = 6 + clamp(m.travel + 12, 0, 32) * 0.35 + m.lift * 4;
      ctx.save();
      ctx.strokeStyle = (isFront ? m.missing.has('frontSuspension') : m.missing.has('rearSuspension')) ? COL.bad : '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x + (isFront ? -R - 6 : R + 6), y + (y < cy ? tyreW : -tyreW), coil, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      if (this.hl.has(isFront ? 'springF' : 'springR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x + (isFront ? -R - 6 : R + 6), y + (y < cy ? tyreW : -tyreW), coil + 3, 0, Math.PI * 2); });
    };
    wheel(xR, yL, 0, false);
    wheel(xR, yRt, 0, false);
    wheel(xF, yL, steerA, true);
    wheel(xF, yRt, steerA, true);

    // Steering lock arc.
    const lock = (m.lockDeg * Math.PI) / 180;
    ctx.save();
    ctx.strokeStyle = m.over.handling ? COL.over : '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(xF, cy, track / 2 + R + 20, -lock, lock);
    ctx.stroke();
    ctx.restore();
    if (m.missing.has('steering')) label(ctx, 'NO STEERING', xF + R + 30, cy, { color: COL.bad, bold: true });
    else label(ctx, `steering lock ±${m.lockDeg.toFixed(0)}° · handling ${(m.stats.handlingNorm ?? 0).toFixed(2)}`, W - 12, 18, { align: 'right', color: m.over.handling ? COL.over : '#38bdf8' });
    if (this.hl.has('steer')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(xF, cy, track / 2 + R + 20, -lock, lock); });

    // Mode + driveline labels.
    label(ctx, `${mode}${noDrive ? ' · NO DRIVE' : ''} · shaft flow = torque`, 12, 18, { color: noDrive ? COL.bad : '#fbbf24', bold: true });
    label(ctx, `tyres ${m.size ? `${m.size}"` : 'missing'} · patch = grip ${m.grip.toFixed(2)} on ${m.surf.toLowerCase()}`, 12, 38, { color: COL.muted });

    // Options as badges.
    const opts = this.mods.parts.getInstalledPartsForSlot(m.build, 'options');
    let bx = 12;
    const by = H - 16;
    if (opts.length) label(ctx, 'options:', bx, by, { color: COL.muted });
    bx += 62;
    for (const o of opts) {
      const name = this.mods.parts.PARTS_CATALOG[o.partId]?.name || o.partId;
      ctx.font = '13px system-ui, sans-serif';
      const w = ctx.measureText(name).width + 14;
      ctx.fillStyle = '#1e3a5f';
      ctx.beginPath();
      ctx.roundRect(bx, by - 10, w, 20, 10);
      ctx.fill();
      if (this.hl.size && (OPTION_ELEMENTS[o.partId] || []).some((e) => this.hl.has(e))) {
        glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(bx, by - 10, w, 20, 10); });
      }
      label(ctx, name, bx + 7, by);
      bx += w + 6;
    }
  }
}
