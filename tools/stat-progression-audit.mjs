// Stat progression audit: how raw stats, effective norms, stars and Wear Armor grow from LOW to HIGH.
//
//   node tools/stat-progression-audit.mjs                 full report
//   node tools/stat-progression-audit.mjs --out file.json also save the numbers
//   node tools/stat-progression-audit.mjs --compare tools/physics-lab/baselines/stat-progression-c00a445.json
//                                                         before / after tables against a saved run
//   node tools/stat-progression-audit.mjs --root <dir>    audit another checkout with this same code
//
// Everything is measured by the checkout's own computeBuildStats(); this file only chooses builds.
//
//   MAXIMA     the exact highest weight-legal total of ONE stat, for each chassis and quality. A
//              stress test: the four stats of a row are four different builds, and none of them is
//              meant to be a sensible race build.
//   EARLIEST   the fewest HIGH parts with which any legal LOW/STANDARD/HIGH mix passes a stat's upper
//              knee (diminishing returns) or shows 5 stars. The chassis' own quality is listed apart.
//   UPGRADES   each archetype's best STANDARD build for its defining stat, taken to HIGH one part at a
//              time, strongest step first.
//   BUILDS     the starter and the shared templates: the same parts at each quality (a lower chassis
//              quality has fewer option slots, so it keeps the first options of the list).
//
// Deterministic: no randomness, ties go to the first part in catalog order.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REPO_ROOT, labBuilds, loadSim, parseArgs } from './physics-lab/lib.mjs';

export const STATS = ['handling', 'lift', 'power', 'torque'];
export const AUDIT_STATS = [...STATS, 'wearArmor', 'impactArmor'];
export const QUALITY_IDS = ['LOW', 'STANDARD', 'HIGH'];
/** What each archetype is for: the stats its builds specialise in. */
export const DEFINING_STATS = {
  cars: ['handling', 'power'],
  compact_2dr: ['handling', 'power'],
  suv_4dr: ['lift'],
  truck: ['lift', 'torque'],
};
const EPS = 1e-9;

export function createAuditor(sim) {
  const P = sim.parts;
  const chassisIds = Object.keys(DEFINING_STATS);
  const effectOf = (def, quality, stat) => P.getAdjustedEffects(def.effects, quality, def.intrinsic)[stat] || 0;
  const slotParts = P.REQUIRED_SLOTS.map((slot) => P.getPartsForSlot(slot.key));
  const isTrailer = (def) => Boolean(def.capabilities?.trailer || def.capabilities?.crate);
  const optionParts = P.getPartsForSlot('options').filter((def) => !isTrailer(def));
  for (const def of P.getPartsForSlot('options').filter(isTrailer)) {
    // The search leaves trailers out; that is only exact while none of them raises a stat.
    for (const stat of AUDIT_STATS) if ((def.effects?.[stat] || 0) > 0) throw new Error(`${def.id} raises ${stat}: include trailers in the search`);
  }

  /** Upper knee of a stat as a norm (also for checkouts that derive it from STAT_SOFT_KNEE = 0.2). */
  const kneeNorm = (stat) => {
    const cfg = P.STAT_NORM_CONFIG[stat];
    return cfg.kneeHi ?? cfg.maxNorm - 0.2 * (cfg.maxNorm - cfg.minNorm);
  };

  /**
   * Highest total of `stat` on this chassis with one part per required slot, at most the chassis'
   * option count and at most its weight limit. Exact (dynamic programme over every pound).
   * Returns the best build for each limit 0..maxHigh on the number of HIGH parts.
   */
  function solveMax(chassisId, chassisQuality, stat, qualities, maxHigh = null) {
    const chassis = P.CHASSIS_CATALOG[chassisId];
    const room = chassis.maxWeight - chassis.baseWeight;
    const slots = P.optionSlotCount(chassisId, chassisQuality);
    const highs = maxHigh === null ? 1 : maxHigh + 1;
    const cells = (slots + 1) * highs;
    let best = new Array(cells).fill(null);
    best[0] = new Float64Array(room + 1).fill(-Infinity);
    best[0][0] = P.getAdjustedEffects(chassis.effects, chassisQuality)[stat] || 0;
    const trail = [];

    const stage = (defs, optional) => {
      const next = new Array(cells).fill(null);
      const from = new Array(cells).fill(null);
      const choices = optional ? [null] : [];
      for (const def of defs) {
        for (const quality of qualities) {
          choices.push({
            def, quality, weight: P.getPartWeight(def, quality), value: effectOf(def, quality, stat),
            high: maxHigh !== null && quality === 'HIGH' ? 1 : 0,
          });
        }
      }
      for (let used = 0; used <= slots; used++) {
        for (let h = 0; h < highs; h++) {
          const src = best[used * highs + h];
          if (!src) continue;
          choices.forEach((c, ci) => {
            const used2 = used + (optional && c ? 1 : 0);
            const h2 = h + (c ? c.high : 0);
            if (used2 > slots || h2 >= highs) return;
            const cell = used2 * highs + h2;
            if (!next[cell]) {
              next[cell] = new Float64Array(room + 1).fill(-Infinity);
              from[cell] = new Int16Array(room + 1).fill(-1);
            }
            const weight = c ? c.weight : 0;
            const value = c ? c.value : 0;
            for (let w = 0; w + weight <= room; w++) {
              const total = src[w] + value;
              if (total > next[cell][w + weight] + EPS) {
                next[cell][w + weight] = total;
                from[cell][w + weight] = ci;
              }
            }
          });
        }
      }
      best = next;
      trail.push({ choices, from, optional });
    };

    for (const defs of slotParts) stage(defs, false);
    for (const def of optionParts) if (qualities.some((q) => effectOf(def, q, stat) > 0)) stage([def], true);

    const out = [];
    for (let limit = 0; limit < highs; limit++) {
      let raw = -Infinity;
      let cell = 0;
      let weight = 0;
      for (let used = 0; used <= slots; used++) {
        for (let h = 0; h <= limit; h++) {
          const row = best[used * highs + h];
          if (!row) continue;
          for (let w = 0; w <= room; w++) if (row[w] > raw + EPS) { raw = row[w]; cell = used * highs + h; weight = w; }
        }
      }
      if (raw === -Infinity) { out.push(null); continue; }
      const parts = { options: [] };
      for (let t = trail.length - 1; t >= 0; t--) {
        const { choices, from, optional } = trail[t];
        const c = choices[from[cell][weight]];
        if (!c) continue;
        const inst = { uid: `audit_${c.def.id}`, partId: c.def.id, quality: c.quality, broken: false };
        if (c.def.slot === 'options') parts.options.unshift(inst);
        else parts[c.def.slot] = inst;
        weight -= c.weight;
        cell -= (optional ? highs : 0) + c.high;
      }
      out.push({ raw, build: { id: `max_${stat}`, chassisId, chassisQuality, parts } });
    }
    return out;
  }

  /** Every number the report shows for one build, from the shared calculator. */
  function measure(build) {
    const st = P.computeBuildStats(build);
    const installed = P.getAllInstalledParts(build);
    const counts = Object.fromEntries(QUALITY_IDS.map((q) => [q, installed.filter((i) => i.quality === q).length]));
    const stats = {};
    for (const stat of STATS) {
      const d = st.statDetails[stat];
      stats[stat] = {
        raw: round(d.raw), linear: round(d.linear, 4), norm: round(st[`${stat}Norm`], 4), stars: st.stars[stat],
        marginalPct: Math.round((100 * d.marginal) / P.STAT_NORM_CONFIG[stat].slope),
        pastKnee: d.linear > kneeNorm(stat) + 1e-9,
      };
    }
    const problems = [];
    if (!st.isRaceReady) problems.push('not race-ready');
    if (st.isOverweight) problems.push('overweight');
    const options = P.getInstalledPartsForSlot(build, 'options');
    if (options.length > P.optionSlotCount(build.chassisId, build.chassisQuality)) problems.push('too many options');
    for (const inst of installed) {
      const req = P.checkPartRequirements(P.PARTS_CATALOG[inst.partId], build, inst.quality);
      if (req && req.ok === false) problems.push(`${inst.partId}: ${req.reason}`);
    }
    return {
      chassisId: build.chassisId, chassisQuality: build.chassisQuality, counts, stats,
      clearance: round(st.chassisPhysical.clearance, 4),
      wearRaw: round(st.totals.wearArmor), wearArmor: round(st.wearArmor, 4),
      impactRaw: round(st.totals.impactArmor), impactArmor: round(st.impactArmor, 4),
      liftArmor: round(st.liftArmor, 4),
      options: options.length, optionSlots: P.optionSlotCount(build.chassisId, build.chassisQuality),
      weight: st.totalWeight, maxWeight: st.maxWeight, problems,
    };
  }

  /** maxima[chassis][quality][stat] = measure() of the best legal all-one-quality build + its raw. */
  function maxima() {
    const out = {};
    for (const chassisId of chassisIds) {
      out[chassisId] = {};
      for (const quality of QUALITY_IDS) {
        out[chassisId][quality] = {};
        for (const stat of AUDIT_STATS) {
          const { raw, build } = solveMax(chassisId, quality, stat, [quality])[0];
          const m = measure(build);
          const measured = stat === 'wearArmor' ? m.wearRaw : stat === 'impactArmor' ? m.impactRaw : m.stats[stat].raw;
          if (Math.abs(measured - raw) > 1e-3) m.problems.push(`search total ${raw} but calculator ${measured}`);
          out[chassisId][quality][stat] = { ...m, parts: contributors(build, stat) };
        }
      }
    }
    return out;
  }

  /** Installed parts that raise `stat`, largest first. */
  function contributors(build, stat) {
    return P.getAllInstalledParts(build)
      .map((i) => ({ id: i.partId, quality: i.quality, value: round(effectOf(P.PARTS_CATALOG[i.partId], i.quality, stat)) }))
      .filter((c) => c.value > 0)
      .sort((a, b) => b.value - a.value || (a.id < b.id ? -1 : 1));
  }

  /** Fewest HIGH parts (any chassis quality) that pass the upper knee, and that show 5 stars. */
  function earliest(stat, chassisId, maxHigh = 12) {
    const found = { knee: null, fiveStar: null };
    for (const chassisQuality of QUALITY_IDS) {
      solveMax(chassisId, chassisQuality, stat, QUALITY_IDS, maxHigh).forEach((sol, high) => {
        if (!sol) return;
        const m = measure(sol.build);
        const hit = { high, chassisQuality, raw: m.stats[stat].raw, norm: m.stats[stat].norm, marginalPct: m.stats[stat].marginalPct, problems: m.problems, parts: contributors(sol.build, stat) };
        if (m.stats[stat].pastKnee && (!found.knee || high < found.knee.high)) found.knee = hit;
        if (m.stats[stat].stars >= 5 && (!found.fiveStar || high < found.fiveStar.high)) found.fiveStar = hit;
      });
    }
    return found;
  }

  /** The best STANDARD build for `stat`, raised to HIGH one step at a time, strongest step first. */
  function upgradeSequence(chassisId, stat) {
    const build = structuredClone(solveMax(chassisId, 'STANDARD', stat, ['STANDARD'])[0].build);
    const at = (what) => { const s = measure(build).stats[stat]; return { step: what, ...s }; };
    const steps = [at('all STANDARD')];
    const pending = P.getAllInstalledParts(build).map((i) => ({ label: i.partId, set: (q) => { i.quality = q; } }));
    pending.push({ label: 'chassis', set: (q) => { build.chassisQuality = q; } });
    while (pending.length) {
      const before = steps[steps.length - 1];
      let pick = null;
      pending.forEach((p, i) => {
        p.set('HIGH');
        const m = measure(build);
        p.set('STANDARD');
        if (m.problems.length) return;
        const gain = m.stats[stat].linear - before.linear;
        if (gain > 1e-6 && (!pick || gain > pick.gain + 1e-9)) pick = { i, gain };
      });
      if (!pick) break;
      const [p] = pending.splice(pick.i, 1);
      p.set('HIGH');
      steps.push(at(`${p.label} HIGH`));
    }
    return steps;
  }

  /** Raw points at which a stat passes its knee and first shows 5 stars (no clearance offset). */
  function thresholds() {
    return Object.fromEntries(STATS.map((stat) => {
      const cfg = P.STAT_NORM_CONFIG[stat];
      let lo = -20;
      let hi = 80;
      for (let i = 0; i < 60; i++) {
        const mid = (lo + hi) / 2;
        if (P.normToStars(P.softStatNorm(stat, mid)) >= 5) hi = mid; else lo = mid;
      }
      return [stat, { knee: round((kneeNorm(stat) - cfg.base) / cfg.slope), fiveStar: round(hi) }];
    }));
  }

  function namedBuilds() {
    return Object.fromEntries(Object.entries(labBuilds(sim)).map(([id, build]) => [id, measure(build)]));
  }

  function run() {
    return {
      config: P.STAT_NORM_CONFIG,
      thresholds: thresholds(),
      maxima: maxima(),
      earliest: Object.fromEntries(STATS.map((stat) => [stat, Object.fromEntries(chassisIds.map((c) => [c, earliest(stat, c)]))])),
      upgrades: chassisIds.flatMap((c) => DEFINING_STATS[c].map((stat) => ({ chassisId: c, stat, steps: upgradeSequence(c, stat) }))),
      builds: namedBuilds(),
    };
  }

  return { solveMax, measure, maxima, earliest, upgradeSequence, thresholds, namedBuilds, kneeNorm, run };
}

function round(v, digits = 3) {
  const k = 10 ** digits;
  return Math.round(v * k) / k + 0;
}

// --- report --------------------------------------------------------------------------------------

const pct = (v) => `${(v * 100).toFixed(1)}%`;
const statCell = (s) => `${s.raw.toFixed(2)} n${s.norm.toFixed(2)} ${s.stars}* ${s.marginalPct}%`;

function table(headers, rows) {
  const width = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => `  ${cells.map((c, i) => String(c).padEnd(width[i])).join('  ')}`.trimEnd();
  console.log([line(headers), line(width.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n'));
}

function report(res) {
  console.log('\nCURVES (raw points, before chassis clearance)');
  table(['stat', 'base', 'slope', 'knee', 'first 5*'], STATS.map((s) => [s, res.config[s].base, res.config[s].slope, res.thresholds[s].knee, res.thresholds[s].fiveStar]));

  console.log('\nMAXIMA: best legal total of one stat (raw, norm, stars, share of a full point still gained)');
  table(['chassis', 'quality', ...STATS, 'wear armor', 'impact armor'], Object.entries(res.maxima).flatMap(([c, qs]) => Object.entries(qs).map(([q, m]) => [
    c, q, ...STATS.map((s) => statCell(m[s].stats[s])), `${m.wearArmor.wearRaw.toFixed(2)} ${pct(m.wearArmor.wearArmor)}`, `${m.impactArmor.impactRaw.toFixed(2)} ${pct(m.impactArmor.impactArmor)}`,
  ])));

  console.log('\nEARLIEST: fewest HIGH parts past the upper knee / at 5 stars');
  const early = (e) => (e ? `${e.high} HIGH, ${e.chassisQuality} chassis, raw ${e.raw.toFixed(2)}, ${e.marginalPct}%: ${e.parts.filter((p) => p.quality === 'HIGH').map((p) => p.id).join(' + ')}` : 'never');
  table(['stat', 'chassis', 'knee', '5 stars'], STATS.flatMap((s) => Object.entries(res.earliest[s]).map(([c, e]) => [s, c, early(e.knee), early(e.fiveStar)])));

  console.log('\nUPGRADES: best STANDARD build taken to HIGH, strongest step first');
  for (const u of res.upgrades) {
    console.log(`  ${u.chassisId} ${u.stat}`);
    for (const s of u.steps) console.log(`    ${s.step.padEnd(34)} ${statCell(s)}${s.pastKnee ? '  past knee' : ''}`);
  }

  console.log('\nBUILDS: starter and templates, same parts at each quality');
  table(['build', 'chassis', ...STATS, 'wear', 'impact', 'weight', 'options'], Object.entries(res.builds).map(([id, m]) => [
    id, m.chassisId, ...STATS.map((s) => statCell(m.stats[s])), pct(m.wearArmor), pct(m.impactArmor), `${m.weight}/${m.maxWeight}`, `${m.options}/${m.optionSlots}`,
  ]));
}

function compare(before, after) {
  const arrow = (a, b) => (a === b ? `${a}` : `${a} -> ${b}`);
  const cell = (a, b) => `${arrow(a.raw.toFixed(1), b.raw.toFixed(1))}, n${arrow(a.norm.toFixed(2), b.norm.toFixed(2))}, ${arrow(a.stars, b.stars)}*`;
  console.log('\nMAXIMA, before -> after');
  table(['chassis', 'quality', ...STATS, 'wear armor'], Object.entries(after.maxima).flatMap(([c, qs]) => Object.entries(qs).map(([q, m]) => {
    const b = before.maxima[c][q];
    return [c, q, ...STATS.map((s) => cell(b[s].stats[s], m[s].stats[s])), arrow(pct(b.wearArmor.wearArmor), pct(m.wearArmor.wearArmor))];
  })));
  console.log('\nBUILDS, before -> after');
  table(['build', ...STATS, 'wear armor'], Object.entries(after.builds).filter(([id]) => before.builds[id]).map(([id, m]) => {
    const b = before.builds[id];
    return [id, ...STATS.map((s) => cell(b.stats[s], m.stats[s])), arrow(pct(b.wearArmor), pct(m.wearArmor))];
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs();
  const root = args.root ? path.resolve(args.root) : REPO_ROOT;
  await import(pathToFileURL(path.join(root, 'public/src/parts-data.js')).href);
  const res = createAuditor(await loadSim(root)).run();
  if (args.compare) compare(JSON.parse(fs.readFileSync(args.compare, 'utf8')), res);
  else report(res);
  if (args.out) fs.writeFileSync(args.out, `${JSON.stringify(res)}\n`);
  const bad = [
    ...Object.entries(res.maxima).flatMap(([c, qs]) => Object.entries(qs).flatMap(([q, m]) => Object.entries(m).map(([s, r]) => [`${c} ${q} ${s}`, r.problems]))),
    ...Object.entries(res.builds).map(([id, m]) => [id, m.problems]),
  ].filter(([, problems]) => problems.length);
  for (const [id, problems] of bad) console.log(`ILLEGAL ${id}: ${problems.join('; ')}`);
  console.log(`\n${bad.length} illegal builds.`);
  process.exitCode = bad.length ? 1 : 0;
}
