# Build collision damage spread
_Exported on 12/2/2026 at 15:04:44 EST from Cursor (3.22.12)_

---

**User**

Run calculations of four builds @goals.md:37-58 colliding with each other at different speeds/scenarios to calculate the spread of damage between each

---

**Cursor**

### 1. Exact Collision Damage Formula

Car-to-car collision damage is computed in `resolveRacerCollisions` (`public/src/physics.js`), using `weightFactor` from `applyBuildToSpec` (`public/src/config.js`) and `impactArmor` from `computeBuildStats` (`public/src/parts-data.js`):

```1070:1092:public/src/physics.js
          // Car-to-car collision integrity damage (scales with impact speed, weight ratio, and Impact Armor)
          // Heavier vehicles take less damage; lighter vehicles take more damage.
          const baseDamage = clamp(5.5 + impactSpeed * 0.26, 6, 36);
          const wA = clamp(a.spec.weightFactor ?? 1.0, 0.65, 1.85);
          const wB = clamp(b.spec.weightFactor ?? 1.0, 0.65, 1.85);

          if (a.collisionDamageCooldown <= 0 && !a.finished) {
            const impactMitA = 1.0 - clamp(a.spec.impactArmor ?? 0, 0, 0.70);
            const dmgA = baseDamage * clamp(wB / wA, 0.40, 2.25) * impactMitA;
            a.integrity -= dmgA;
            a.collisionDamageCooldown = 0.22;
            a.rumble = Math.max(a.rumble, Math.min(3.4, 1.2 + dmgA * 0.12));
            if (a.integrity < 0) explodeRacer(a, particles, DNF_REASONS.IMPACT);
          }
```

Key scaling rules:
- **Closing speed (`impactSpeed`)**: normal component of relative velocity in world units/sec, where `1 MPH = 2.34375 u/s` (`SPEED_SCALE` in `public/src/config.js:24`).
- **Base damage**: `clamp(5.5 + impactSpeed * 0.26, 6, 36)`
  - Hits its **floor (`6.0`)** at `<= 0.8 MPH` closing speed.
  - Hits its **ceiling (`36.0`)** at **`50.05 MPH`** (`117.3 u/s`) closing speed — any T-bone or head-on faster than ~50 MPH deals the same base damage.
- **Weight factor**: `clamp(totalWeight / 4600, 0.72, 1.60)` (`public/src/config.js:189`).
  - Weight ratio `wOther / wSelf` is clamped to `[0.40, 2.25]`.
  - Max possible ratio between any two builds is `1.60 / 0.72 = 2.222x` (vs `0.45x` the other way).
- **Impact armor**: `clamp(totals.impactArmor * 0.20, 0, 0.70)` (`public/src/parts-data.js:726`), giving mitigation `1 - impactArmor` down to `0.30` (70% reduction) at **3.5+ raw `impactArmor` points**.
- **Wreck threshold**: Vehicles start at `100` integrity and explode when `integrity < 0`, with a `0.22s` collision damage cooldown.

---

### 2. Four Representative Builds (`STANDARD` Quality, Weight-Legal)

Built directly from `goals.md:37-58` using `public/data/parts.csv`:

| Archetype | Representative Loadout | Weight / Max | `weightFactor` | Raw `impactArmor` | Effective Armor (`Mit`) | Top Speed |
|---|---|---:|---:|---:|---:|---:|
| **CAR** | `cars` + Coilovers, Indep Axles, Discs, Rack, I4, 28" Street, Auto-High + Sway Bars, Turbo, Intake | 3,085 / 3,400 lbs | `0.720` (floor) | `0` | `0%` (`1.00`) | 101.9 MPH |
| **COMPACT** | `compact_2dr` + Spring/Shocks, Indep/Straight, Discs, Rack, V6, 32" AT, Auto-Med + SYE, Supercharger, Rock Sliders | 4,360 / 4,400 lbs | `0.948` | `1` | `20%` (`0.80`) | 93.4 MPH |
| **SUV** | `suv_4dr` + Bypass, Straight Axles, Discs, Hydro, V8, 36" MT, Auto-Med + Roll Cage, Skid Plate, Turbo | 5,495 / 5,600 lbs | `1.195` | `3` | `60%` (`0.40`) | 97.8 MPH |
| **TRUCK** | `truck` + Leaf, Heavy Axles, Discs, Hydro, Diesel, 40" Crawler, Auto-Med + Stinger, Panel Armor, Roll Cage, Sliders | 7,420 / 7,600 lbs | `1.600` (cap) | `14` | `70%` (`0.30`, capped) | 79.0 MPH |

*(Note: The existing `AI_BUILD_TEMPLATES` in `public/src/config.js:228-309` have `0% / 0% / 20% / 70%` impact armor and `wFactor` of `0.738 / 0.940 / 1.203 / 1.397` — I included a quick comparison note at the bottom.)*

---

### 3. Pairwise Damage Spread Across 4 Speed Scenarios

Because `baseDamage` multiplies both sides equally, the **damage asymmetry ratio (`dmgA / dmgB`) is constant across all speeds** for any given pair of builds:

\[
\text{Spread (A : B)} = \left(\frac{w_B}{w_A}\right)^2 \cdot \frac{1 - \text{armor}_A}{1 - \text{armor}_B}
\]

#### Scenario A — Side-by-Side Rub / Door Bang (`5 MPH` closing, `11.7 u/s`, `base = 8.5`)
| Matchup (A vs B) | Dmg to A | Dmg to B | Hits to Wreck A | Hits to Wreck B | Spread (A : B) |
|---|---:|---:|---:|---:|---:|
| Car vs Car | 8.5 | 8.5 | 12 | 12 | 1.00x |
| Car vs Compact | 11.3 | 5.2 | 9 | 20 | 2.17x |
| Car vs SUV | 14.2 | 2.1 | 8 | 49 | 6.88x |
| **Car vs Truck** | **19.0** | **1.2** | **6** | **87** | **16.46x** |
| Compact vs Compact | 6.8 | 6.8 | 15 | 15 | 1.00x |
| Compact vs SUV | 8.6 | 2.7 | 12 | 37 | 3.18x |
| Compact vs Truck | 11.5 | 1.5 | 9 | 66 | 7.60x |
| SUV vs SUV | 3.4 | 3.4 | 30 | 30 | 1.00x |
| SUV vs Truck | 4.6 | 1.9 | 22 | 53 | 2.39x |
| Truck vs Truck | 2.6 | 2.6 | 40 | 40 | 1.00x |

#### Scenario B — Corner Bump / Overtake Tap (`15 MPH` closing, `35.2 u/s`, `base = 14.6`)
| Matchup (A vs B) | Dmg to A | Dmg to B | Hits to Wreck A | Hits to Wreck B | Spread (A : B) |
|---|---:|---:|---:|---:|---:|
| Car vs Car | 14.6 | 14.6 | 7 | 7 | 1.00x |
| Car vs Compact | 19.3 | 8.9 | 6 | 12 | 2.17x |
| Car vs SUV | 24.3 | 3.5 | 5 | 29 | 6.88x |
| **Car vs Truck** | **32.5** | **2.0** | **4** | **51** | **16.46x** |
| Compact vs Compact | 11.7 | 11.7 | 9 | 9 | 1.00x |
| Compact vs SUV | 14.8 | 4.6 | 7 | 22 | 3.18x |
| Compact vs Truck | 19.8 | 2.6 | 6 | 39 | 7.60x |
| SUV vs SUV | 5.9 | 5.9 | 18 | 18 | 1.00x |
| SUV vs Truck | 7.8 | 3.3 | 13 | 31 | 2.39x |
| Truck vs Truck | 4.4 | 4.4 | 23 | 23 | 1.00x |

#### Scenario C — Hard Ram / Corner Divebomb (`30 MPH` closing, `70.3 u/s`, `base = 23.8`)
| Matchup (A vs B) | Dmg to A | Dmg to B | Hits to Wreck A | Hits to Wreck B | Spread (A : B) |
|---|---:|---:|---:|---:|---:|
| Car vs Car | 23.8 | 23.8 | 5 | 5 | 1.00x |
| Car vs Compact | 31.3 | 14.5 | 4 | 7 | 2.17x |
| Car vs SUV | 39.5 | 5.7 | 3 | 18 | 6.88x |
| **Car vs Truck** | **52.8** | **3.2** | **2** | **32** | **16.46x** |
| Compact vs Compact | 19.0 | 19.0 | 6 | 6 | 1.00x |
| Compact vs SUV | 24.0 | 7.5 | 5 | 14 | 3.18x |
| Compact vs Truck | 32.1 | 4.2 | 4 | 24 | 7.60x |
| SUV vs SUV | 9.5 | 9.5 | 11 | 11 | 1.00x |
| SUV vs Truck | 12.7 | 5.3 | 8 | 19 | 2.39x |
| Truck vs Truck | 7.1 | 7.1 | 15 | 15 | 1.00x |

#### Scenario D — High-Speed T-Bone / Head-On (`>= 50 MPH` closing, `>= 117.3 u/s`, `base = 36.0` CAPPED)
| Matchup (A vs B) | Dmg to A | Dmg to B | Hits to Wreck A | Hits to Wreck B | Spread (A : B) |
|---|---:|---:|---:|---:|---:|
| Car vs Car | 36.0 | 36.0 | 3 | 3 | 1.00x |
| Car vs Compact | 47.4 | 21.9 | 3 | 5 | 2.17x |
| Car vs SUV | 59.7 | 8.7 | 2 | 12 | 6.88x |
| **Car vs Truck** | **79.9** | **4.9** | **2** | **21** | **16.46x** |
| Compact vs Compact | 28.8 | 28.8 | 4 | 4 | 1.00x |
| Compact vs SUV | 36.3 | 11.4 | 3 | 9 | 3.18x |
| Compact vs Truck | 48.6 | 6.4 | 3 | 16 | 7.60x |
| SUV vs SUV | 14.4 | 14.4 | 7 | 7 | 1.00x |
| SUV vs Truck | 19.3 | 8.1 | 6 | 13 | 2.39x |
| Truck vs Truck | 10.8 | 10.8 | 10 | 10 | 1.00x |

*(With the existing `AI_BUILD_TEMPLATES` in `public/src/config.js`, `Car vs Truck` at 50+ MPH is **68.1 vs 5.7** (`11.94x`), and `SUV vs Truck` is **33.4 vs 9.3** (`3.59x`) because `ai_gold` only carries `1` raw `impactArmor` point instead of `3`.)*

---

### 4. Key Takeaways vs. `goals.md`

1. **The Car-to-Truck spread is massive (`16.46x`), matching "fragile build" vs "best combat":**
   - Even a **5 MPH door-rub** against a Truck costs a Car `19.0` integrity (6 rubs to wreck) while the Truck takes `1.2` (87 rubs).
   - At **30+ MPH**, a Truck **2-shots** a Car (`52.8`–`79.9` per hit) while taking `3.2`–`4.9` back.
2. **SUV "can fend off truck aggro" holds up well when armored:**
   - With `3` raw `impactArmor` points (e.g. `steering_hydro` + `opt_roll_cage`), the SUV drops the Truck's spread from `3.59x` (unarmored `ai_gold`) down to `2.39x` — surviving **6 max-speed hits** (`19.3` each) or **13 corner bumps** (`7.8` each).
3. **`impactArmor` caps very early (`3.5` raw points = `70%`):**
   - A full-combat Truck easily accumulates `10–14` raw `impactArmor` points across chassis + leaf springs + heavy axles + tires + armor options, so anything past `3.5` raw points has **zero additional effect** in collisions. Even an SUV hits `60%` armor with just two parts (`steering_hydro` + `opt_roll_cage`), nearly matching the Truck's `70%` cap.
4. **`baseDamage` caps at `50 MPH` closing speed:**
   - Because `5.5 + (50.05 * 2.34375) * 0.26 = 36.0`, a 50 MPH ram, a 90 MPH T-bone, and a 180 MPH head-on all deal identical damage. No single collision can 1-shot a full-health Car (max possible hit in the game is `36 * 2.25 * 1.0 = 81.0`).
5. **Knockback impulse is currently weight-blind:**
   - In `public/src/physics.js:1064-1068`, both vehicles receive the exact same `impulse = impactSpeed * 0.65 + 14` regardless of mass — so a 3,085 lb Car shoves a 7,420 lb Truck off-line just as hard as the Truck shoves the Car, even though the Car takes `16.46x` the damage.

