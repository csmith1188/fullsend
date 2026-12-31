# Full Send: AI driving mastery, plan, changes and results

Compared with commit `13ba597`. Physics rules, part stats and player controls are unchanged. `PHYSICS_REVISION` is `v5.29` (main had taken `v5.28` for the tire catalog) (the AI is part of the compat hash, so server and client ship together and races started before it are refused at finish); `SIM_PROTOCOL_VERSION` is unchanged.

## What changed

Above Green Circle, a bot now decides how to take a corner before it gets there. It compares plain grip with the techniques its cup knows, at a few entry speeds, by driving each one through a small model of its own car to the same point about 2.2 s ahead. Unsafe ones are refused first; a technique is used only if it beats grip after paying for its wear.

| Cup | Techniques | Entry speeds tried | Decides every |
|---|---|---|---|
| Green (1.00) | none: the planner's grip driving, as before | – | – |
| Blue (1.05) | lift-off turn-in (front drive), trail braking, drift | 2 | 0.20 s |
| Black (1.10) | the same plus the powered slide (drift + boost) | 4 | 0.13 s |

The settings depend on the cup alone, never on class. What a technique is worth to a build comes from that build's physics.

## Phases

| Phase | Function touched | Why |
|---|---|---|
| 0 Baseline | `tools/ai-lab/run.mjs`, `baselines/13ba597-solo-ai-mastery-before-*` | Same-seed reference at 1.0 / 1.05 / 1.10 |
| 1 Drift/boost conflict | `ai.js` `updateManeuver`, `computeAIInput`; new `ai/maneuver.js` | The old plan drift needed the car to be over its turn cap, and boost needed it to be under, so the two never combined. One technique now owns steering, throttle, brake, drift and boost together. Aborts: airborne, recovery, jump, pit strip, broken parts, low integrity |
| 2 Control | new `sim/transient-model.js`; `maneuver.js` `maneuverControls`, `rollManeuver`; `ai.js` `updatePlan` | The handbrake slide turns faster than grip at speed, which a steady-state corner cap cannot see. The model and the car use one control law. The line is held while the car is past the speed grip could take it at |
| 3 Boost and routes | `maneuver.js` (`boostFloor`), `ai.js` pad rule, `branchVoidsLap` | Boosted slides obey the existing integrity budget; no manual boost while a pad is boosting; a shortcut that skips a lap checkpoint is never taken |
| 4 Cup mastery | `ai/skill.js` `CUP_MASTERY`, `cupMastery` | Explicit and deterministic. No stat scaling, no class rules |
| 5 Bounded comparison | `maneuver.js` `chooseManeuver` | Fixed candidate counts, unsafe refused before ranking, ties go to the simpler technique, 0.10 s commitment. Plain numbers only: never touches a live racer, track, event or random draw |
| 6 Tools and tests | `ai/trace.js` kind `maneuver`; Balance Sim "Cornering technique" panel and overlay; ai-lab technique columns; `tools/test-ai-behavior.mjs` | See below |

State is in `sim/state-fields.js` (`man*`); both new rule modules are in `sim/compat.js`. The baked routes were re-stamped for the new revision: only the keys changed, no cost did.

## Results

Solo, same seed, old AI against new, all 18 maps, LOW and HIGH builds, seeds 1 and 2 (288 races per cup). Time is the mean change over races both finished, ± one standard error. Seed 1 was used while tuning; seed 2 was not, and shows the same gains.

| Build | Black time | Black finished (of 36) | Blue time | Blue finished (of 36) |
|---|---|---|---|---|
| Street car LOW | -5.4% ±0.6 | 31 → 30 | -3.2% ±0.6 | 30 → 31 |
| Street car HIGH | -4.4% ±0.8 | 33 → 35 | -2.9% ±0.7 | 32 → 34 |
| Rally compact LOW | -3.7% ±1.0 | 32 → 36 | -2.4% ±1.2 | 34 → 35 |
| Rally compact HIGH | -3.2% ±0.7 | 32 → 34 | -2.7% ±0.5 | 31 → 32 |
| Trail SUV LOW | -2.4% ±1.0 | 29 → 32 | -2.4% ±0.7 | 30 → 32 |
| Trail SUV HIGH | -4.5% ±0.6 | 30 → 33 | -3.0% ±0.8 | 32 → 33 |
| Lifted truck LOW | -3.9% ±0.6 | 30 → 32 | -2.9% ±0.5 | 32 → 34 |
| Lifted truck HIGH | -3.9% ±0.6 | 30 → 34 | -3.3% ±0.5 | 32 → 34 |
| **All** | | **247 → 266 of 288** | | **253 → 265 of 288** |

- **Green LOW parity:** 69 of 72 runs (18 maps, seed 1) are identical tick for tick. The other 3 are Velocity Ridge, where the bots now avoid the lap-voiding shortcut.
- **STANDARD at Black** (6 maps, seed 3): -4.1 to -6.0%, unfinished 6 → 2.
- **Rain at Black** (6 maps, seed 3): -1.9 to -7.2%, unfinished 17 → 7.
- **Snowstorm at Black** (6 maps, seed 3): about neutral. Trucks +0.2 to +1.0%, others 0 to -4%, unfinished 18 → 15.
- **Fields of eight with contact and skill tiers** (8 maps, seeds 1 and 2): -1.8 to -5.9% at Black, -1.8 to -3.7% at Blue. Finishes level (105 → 104 and 104 → 105 of 128). Contact damage -13% and -29%.
- **Better parts:** at Black, HIGH over LOW grows for the SUV (14.7% → 16.2%), is level for the truck and compact, and shrinks for the street car (7.8% → 6.9%), because the LOW street car gains most. At Blue it is level or slightly larger for every class.
- **Personalities:** only trucks and SUVs ram, as before; trucks and SUVs remain the heavy boosters.
- **AI cost per car per tick:** Black 219 → 365 µs, Blue 216 → 287 µs, Green unchanged.

### After merging the tire catalog

The results above predate main's tire catalog (`15d1a2e`), which changed grip physics. The transient model now uses the same tread and wet-pavement grip as the racer step, and a test holds it to every tread, dry and wet (worst 3.9%, mean 1.4%). Checked against main on the merged code, seed 1:

- Green LOW: 16 of 16 runs identical (4 maps).
- Black, 6 maps: -3.5 to -8.3% by class, unfinished 1 → 0.
- Black in rain, 3 maps: 0 to -9.5%, unfinished 3 → 3.

## Tests

`test-ai-behavior` covers: the model against the real step, each technique beating grip in the real physics (0.14 to 0.85 s on a suitable corner), unsafe ones refused (wall, water, boulder, parked car, crest, broken parts, low integrity), wet and frozen ground, the pad rule, Selectable 4WD, Blue and Black quicker than Green, no techniques in Cedar Valley, and traced equal to untraced.

Two checks failed when this was written, and failed the same way on `13ba597`. Both were fixed on 2026-12-29 (the tie-break check now allows for the driver's own groove liking; the par times were re-measured and match):

- `test-route-bake`: the groove tie-break on Diablo Bypass was over its 0.30 cap (0.3009 then, 0.331 on main since the tire catalog).
- `test-leaderboard-version`: the Velocity Flats par time was 63 in `track-data.js` and 64 in `MAP_PAR_TIMES`.

With those two assertions relaxed in a temporary copy, the rest of both files passed. `npm run test:physics` stops at the first failure, so its parts were run one by one.

## Tried and left out

| Idea | Result |
|---|---|
| Longer planning horizon (600 wu) | 10 to 18% slower with the near bound raised; no gain from the far bound alone |
| Boost bursts under 0.5 s (0.3, 0.2) | No measurable change |
| Predictive Selectable 4WD (0.25 s, 0.5 s ahead) | -0.5% / 0%, almost half the runs slower |
| Rear-drive slides for Selectable 4WD | No benefit |
| No technique into an undecided fork | Fixes one Diablo race (104 → 75 s), but Black about 0.5% slower overall and unfinished races unchanged |
| Lower commitment (0.04 s) | The bot switched technique mid-corner; 0.10 s is better |

## Not done, and remaining tradeoffs

- **Passing and defending** have no new logic. The existing traffic rules are kept; contact fell anyway.
- **Pit and finish budgeting** still uses the existing integrity budget. **Route scores** keep their existing drift credit.
- **Some races get worse.** Tight branch entries on Dagger Cut, Diablo, Cinder and Hourglass can cost 5 to 20% in a single race when a car runs wide and has to recover.
- **More wear.** Drift wear rises about 2.5 times and pit healing about 15 to 20% at Black.
- **The model leaves out** terrain roughness, cross slope and moving cars. It is off by up to 8% in deep snowstorm mud.
- **Green's old drift-boost branch** can never run and was left alone for parity.
- **Not covered:** Garage Studio was not opened and no AI templates were changed. Longer races than each map's own lap count were not run.

## Velocity Ridge

Branch 0 runs from 39% to 78% of the lap and skips the second lap checkpoint (48 to 72%). Any car that takes it, a player's included, loses that lap. The bots were made to avoid it (`branchVoidsLap`), without changing the map or the lap rule.

The branch has since been removed from the map, so no race map has a lap-voiding branch; `tools/test-branch-laps.mjs` guards that. `branchVoidsLap` stays as a safeguard for new maps. The dirt track branch is now branch 0.

## Second pass: Black about 25% faster than Green

The first pass left Black only 3 to 4% ahead of Green in the same car on current `main`. The target was now 25% more speed (about 20% less time), Blue about halfway, Green unchanged. `PHYSICS_REVISION` is `v5.33`; only the keys of the baked routes changed.

**Better driving came first, and was not enough.** Bolder margins, more lines, closer edges and faster corner entries gave about 4 to 5% in all. Since the stat rebalance, integrity is the limit: cars ended near 20 integrity and boosted 12 to 13% of the time. More engine power added nothing. So Blue and Black bots now also get help, in one table (`CUP_ASSIST` in `ai/skill.js`):

| Cup | Boost wear | Drift wear | Steering |
|---|---|---|---|
| Green | ×1 | ×1 | ×1 |
| Blue | ×0.5 | ×0.5 | ×1.1 |
| Black | ×0.25 | ×0.25 | ×1.2 |

It is the same for every class, fixed for the race and never tied to a player's position. Players, Cedar Valley traffic and Green bots get none.

What else changed, for Blue and Black only (`CUP_MASTERY`):

| Change | Why |
|---|---|
| Closer corner and brake margins, 12 / 15 candidate lines, 8 / 11 fixed lanes | Uses the help; more lines across the shoulder |
| Integrity priced × 2 / × 3, boost reserve 24 (Green 26) | With cheap boost a point of integrity buys more, so ground damage costs more |
| `climbSec`: price of the rise along a line | Cars cut up gully sides on Cinder Bypass and stalled (-7% → -14%) |
| `shoreSec` and `bankSlide` | Blue cars slid into the lake on Razor Lakes (4 of 24 drowned → 0 in the final runs) |
| `forkEntrySpeedNow` | Cars reached a tight fork on Diablo Bypass too fast (3 of 8 lost → 0) |
| `maxDanger` 0.9 (Black) | The ledge on Fang Switchbacks wrecked cars |

### Results

Against Green on `main` (`c4ff508`): the same 8 template cars, solo, full race length, seeds 1 to 3, 144 paired races per cup. Seeds 1 and 2 were used while tuning, seed 3 much less; all three agree.

| | Black (6 maps) | Blue (6 maps) |
|---|---|---|
| Median time | **-19.1%** (about 24% faster) | **-10.0%** (about 11% faster) |
| Mean time | -17.3% | -10.0% |
| Street car / compact / SUV / truck | -17.3 / -18.5 / -19.0 / -20.9% | -9.5 / -9.1 / -10.7 / -10.9% |
| Finished, Green → cup | 138 → 141 of 144 | 142 → 142 of 144 |
| Slower than Green | 4 races, all on Cinder Bypass (+1 to +7%) | 1 race (+5%) |

| Black map | Time | Blue map | Time |
|---|---|---|---|
| Obsidian Basin | -20.5% | Valley Rally | -14.0% |
| Abyss Marathon | -20.0% | Diablo Bypass | -11.3% |
| Mach Canyon | -18.9% | The Long Shot | -10.9% |
| Dagger Cut | -16.8% | Hourglass Pass | -10.1% |
| Fang Switchbacks | -14.8% | Titan Serpent | -9.1% |
| Cinder Bypass | -14.2% | Razor Lakes | -8.0% |

- **Green is identical** to `main` tick for tick: 8 cars on all 18 maps, plus 3 maps in rain and in a snowstorm (192 races).
- **Mixed fields of eight** (each car once with a Green driver, once with a harder one, contact on, 12 races per cup): the harder driver won 44 of 48 pairs at both cups. Every pair it lost, it had dropped out.
- **Parts** (Dagger Cut, Mach Canyon, Obsidian Basin): Black gains 22% over Green with LOW parts and 16% with HIGH. HIGH still beats STANDARD beats LOW for every class, but LOW to STANDARD is worth less at Black (8 to 10%) than at Green (11 to 17%), since cheap boost hides weak Wear Armor.
- **Rain** (same 3 maps): -17%, finished 20 → 22 of 24. **Snowstorm**: -15%, finished 9 → 11 of 24; most cars of both cups get stranded there, as on `main`. On Dagger Cut alone Black does worse than Green (1 of 8 against 6 of 8).
- **AI cost per car per tick** on an idle machine (Dagger Cut): Black about 270 µs, Green about 115 µs. With three test runs sharing the processor: Black 368, Blue 335 µs (median).

### Tried and left out

| Idea | Result |
|---|---|
| Less room to the road edge | More crashes, no gain |
| Boosting up steep climbs from a crawl | No clear gain over three seeds |
| Shorter boost runway | No gain |
| Entry speeds up to ×1.9 with a smaller winning margin | No clear gain |
| 15% more engine power | No gain on top of the rest |

### Remaining

- **Fang Switchbacks and Cinder Bypass gain least** (about -14 to -15%): one is all hairpins, the other loose climbs.
- **A Black car can still be lost to boulders**, or slide into the ditch beside Dagger Cut's first branch and not get out.
- **How hard a cup feels to a person** cannot be measured without a person driving. `CUP_ASSIST` is the one place to turn it up or down.
