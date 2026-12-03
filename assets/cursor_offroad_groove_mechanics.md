# Offroad groove mechanics
_Exported on 12/2/2026 at 21:04:00 EST from Cursor (3.32.10)_

---

**User**

Many maps have a "groove" in the offroad parts for cars. I really like the gameplay of having to keep cars in the groove. I like how the physics naturally guide the car into the groove, and messing up a turn throws you out of the groove". It should be disadvantageous for a car or light vehicle to come out of the groove. likewise, heavy vehicles have no reason to be in the groove. they should benefit from igonring it and taking the fastest route.

Look at the mechanics and the proposed mechanics here: goals.md (46-49) 

airborne distance and fall damage was recently nerfed. unnerfing this may be a solution. cars should take damage from ramping out of or into a groove and hitting hard slopes at the wrong angle


Suggest ways we could reinforce this gameplay in a balanced way

---

**Cursor**

Looking at `public/src/physics.js`, `public/src/config.js`, and `tools/generate-assets.mjs`, the groove (`dirtLowChannel`) already has the right geometric foundation—a smooth depressed trough with reduced whoops flanked by rippled mounds—and the natural "pulled into the groove" feeling comes directly from the lateral camber force (`latSpeed -= clamp(latSlope, -0.5, 0.5) * 108 * dt` in `public/src/physics.js:619-620`).

Right now, though, **four specific quirks in the current physics** weaken the Car-in-groove vs. Heavy-cuts-straight dynamic:
1. **Touchdown deals zero damage and has no bottom-out penalty** (`public/src/physics.js:873-915`), and airborne launches are heavily capped (`minLaunchSpeed = 140`, `maxLaunchVz = 18` at `832-852`).
2. **Incline-slam damage currently punishes heavy vehicles more than light cars** because `stepSlope > maxClimbSlope` reuses `wallWeightMult = weightFactor^1.35` (`public/src/physics.js:586`).
3. **Lateral camber pulls every vehicle equally**, so a heavy lifted truck gets dragged into the groove just as hard as a low-slung car instead of tracking straight over the mounds.
4. **Dirt resistance is gated almost entirely by `Lift`**, while `Torque` only helps on uphill slopes—not on overcoming dirt drag or vehicle weight on the mounds.

Here is a balanced set of mechanics that tie together your airborne/slope-impact idea and the Torque/Power/Transmission rules in `goals.md`.

---

### 1. Unnerf Airborne Launches + Add Angle- & Lift-Sensitive Landing Damage

Unnerfing jumps works really well here *if* landing damage is driven by **impact angle relative to the landing slope** and **suspension clearance (`Lift` + `Impact Armor`)**, rather than just raw hang-time:

- **Lower off-road launch thresholds & raise vertical launch cap** (`public/src/physics.js:819-855`):
  - Letting vehicles actually catch air when they crest a groove wall or mound lip at speed (`minLaunchSpeed` ~105–115 off-road, higher `maxLaunchVz`) creates the exact punishment you described: blow a corner in a car, ride up the groove wall, and you *launch* out of the groove instead of gluing to the ground.
  - Keep **pavement** launch thresholds conservative so road cars don't bounce uncontrollably over normal asphalt hills.
- **Slope-Matched Landing Impact (Nose-In vs. Smooth Landing)**:
  - On touchdown (`racer.z <= newGroundZ`), compute the **normal impact velocity** against the landing terrain slope:
    $$\text{impactV} = \max\left(0,\ -v_z + \text{fwdSpeed} \cdot \text{fwdSlope}_{\text{land}} + \text{latSpeed} \cdot \text{latSlope}_{\text{land}}\right)$$
  - **Landing on a matching downslope** (e.g. a lifted SUV sailing over a mound and catching the backside) makes $\text{fwdSpeed} \cdot \text{fwdSlope}_{\text{land}}$ negative, *canceling out* fall speed for a smooth, zero-damage landing.
  - **Slamming into an upslope, flat ground, or sideways into a groove wall** adds horizontal speed into the impact, causing a hard bottom-out:
    - **Integrity damage** mitigated strongly by **Lift** (suspension travel absorbs the hit) and **Impact Armor** (chassis/bumpers survive the slam)—**not** amplified by `weightFactor^1.35`.
    - **Speed scrub / suspension compression** on hard landings: low-lift cars bottom out and lose a chunk of momentum, whereas high-lift rigs soak it up and keep rolling.
  - Because `Cars` start with `-2 LIFT`, tight weight budgets, and little/no Impact Armor, ramping out of a groove and slamming down—or nosing into the groove berm on re-entry—immediately costs both time and Integrity.

---

### 2. Fix Steep-Slope / Berm-Slam Damage for Terrain vs. Walls

In `public/src/physics.js:580-592`, hitting a steep terrain step (`stepSlope > maxClimbSlope`) currently uses `wallWeightMult = weightFactor^1.35`. That makes sense for concrete **Barrier Walls** (more mass = harder crash), but for **dirt mounds and groove walls** it flips the intended class roles.

- **Decouple terrain-step impact from wall weight scaling**:
  - Replace `wallWeightMult` on terrain steps with a **low-lift vulnerability** factor (e.g., `1.35 - liftFactor * 0.75`), still mitigated by `impactArmor`.
  - Also evaluate **cross-angle entry** (or both forward + lateral step slope): hitting a steep groove wall obliquely or nose-first at speed with low Lift scrapes/bottoms out the undercarriage and deals impact damage, while a lifted SUV/Truck has the `liftClearance` to climb right over it cleanly.

---

### 3. Wire `goals.md` (Torque / Power / Transmission) Directly Into Groove vs. Mound Resistance

Your three rules in `goals.md:46-49`:
- **Torque** = ability to overcome resistance (weight / dirt / slopes)
- **Power** = raw output
- **Transmission gears** = convert power to torque

Right now (`public/src/config.js:196-209`), weight slows down acceleration (`accelWeightMult = (1/weightFactor)^0.38`) and dirt slows down top speed based only on `Lift`. Connecting Torque and Gears to resistance naturally creates the light-vs-heavy split:

- **Make Torque counteract both Vehicle Weight and Off-Road Resistance**:
  - Instead of weight penalizing all builds equally, let **Torque-to-Weight** govern how well a vehicle pushes through heavy resistance (launch, slopes, rough dirt/mounds). A heavy Truck with a Diesel/V8 and high Torque barely feels its own weight or the dirt drag; a light Car with high Power and modest Torque flies on smooth surfaces (pavement & packed groove) where resistance is low, but **bogs down sharply** the moment resistance spikes outside the groove.
- **Make Gears genuinely convert Power into Torque**:
  - Right now `GEAR_RATIOS` (`public/src/config.js:18-23`) multiplies `torqueFactor` (`1.85×` in 1st down to `0.65×` in 5th), while `powerFactor` stays constant.
  - If effective wheel torque is derived from `torqueFactor` *plus* gear-converted `powerFactor` (low gears multiply Torque strongly at the cost of speed cap; high gears unlock raw Power/top speed with low Torque), then:
    - A **Car** in 4th/5th gear has tons of Power-driven speed inside the low-resistance groove, but if it gets thrown onto the high-resistance mounds, it doesn't have the Torque in high gear to stay at speed—it stalls down into 2nd/3rd gear and bleeds time.
    - A **Truck / SUV** with high base Torque (and/or Low-Gear transmission) can hold momentum straight over the mounds and slopes in a higher gear without bogging down.

---

### 4. Make the Groove Physically Distinct From the Flanking Mounds

Currently in `tools/generate-assets.mjs:238-259`, `dirtLowChannel` shapes the heightmap and darkens the visual texture, but both the groove floor and the flanking mounds are painted as the exact same `SURFACE_TYPES.DIRT` pixel. That limits how different they can feel.

Two lightweight ways to sharpen the contrast without breaking existing tracks:

1. **Scale lateral camber pull by `(1 - liftFactor)` and `1 / weightFactor`** (`public/src/physics.js:619-620`):
   - **Light, low-lift Cars** feel a strong, satisfying "slot-car" pull from the groove walls (`latSlope`) that naturally centers them in the trough—making it genuinely fun to thread the needle at high speed.
   - **Heavy, high-lift SUVs/Trucks** feel much less lateral camber tug (e.g., `0.35×–0.50×`), so they can ignore the winding trough and drive straight over the crests without getting yanked sideways into the rut.
2. **Differentiate groove floor vs. mound roughness**:
   - Either paint the steep mound flanks (`moundBlend > 0.65`) as `SURFACE_TYPES.OFFROAD` (or a subtle roughness/resistance band) in `tools/generate-assets.mjs`, **or** keep them `DIRT` and tie extra drag + Lift damage directly to terrain roughness/slope variance (`pitchAngle` + `pitchChange` + `|latSlope|`).
   - Using `pitchAngle` / `pitchChange` / `|latSlope|` requires zero new surface types:
     - Inside the smooth groove: low pitch variance → low resistance, minimal Lift damage, high speed for Cars.
     - Outside on the rippled mounds: high pitch variance + steep cross-slopes → high drag (requires **Torque**), high Lift/bottom-out damage (requires **Lift**), and launch risk (requires **Lift + Impact Armor**).

---

### 5. Keeping It Balanced Across All 4 Chassis Classes

To avoid over-correcting (where either Cars wreck constantly or Trucks win every track by straight-lining everything):

- **Groove Speed Reward for Cars**: Inside the groove, the smooth low-resistance dirt + strong camber assist should let a skilled Car driver carry **higher cornering speed** than a heavy rig, rewarding precision. The groove is *longer* because it winds, so Cars win by carrying speed and taking zero wear when driven cleanly—and lose big if they miss an apex and jump the berm.
- **Line-Cutting Tax for Heavy Rigs**: Trucks/SUVs take the **shorter straight-line distance** over the mounds and shrug off the landings/roughness, *but* their lower top speed/handling on asphalt sections, heavier braking distances, and higher fuel/wear pressure if they stay on boost keep lap times neck-and-neck.
- **Compacts & SUVs Sit Naturally in the Middle** (matching `goals.md:57-67`):
  - **Compacts** ride the groove like Cars, but have enough Lift/suspension travel to survive a mistake when they get bumped over a berm without wrecking.
  - **SUVs** have the flexibility to either hug the groove on technical sections or launch straight across short mound cuts.
- **AI Parity (`public/src/ai.js`)**:
  - `scoreCandidateLane` (`public/src/ai.js:325-348`) already samples `fwdSlope`, `stepSlope`, and `spike` per lane. Updating `ai.js` with the same low-lift terrain-impact and landing-risk heuristics will automatically make low-lift AI bots (`MOAB VIPER`, `APEX NOMAD`) hunt the winding groove while lifted bots (`DUNE HAWK`, `RIDGE CRAWLER`, `CANYON RUNNER`) cut straight over the mounds—and you can benchmark the resulting lap times and DNF rates directly with `node tools/test-blue-square-balance.mjs`.

---

If you want to iterate on any of these—like exact formulas for the slope-matched landing damage or the Torque/Power/Gear resistance model—let me know, or switch to Agent mode whenever you're ready to prototype and run the balance sim against it.

