All of the physics, parts, and AI overhauls feel awful

We need to return to the core game principles and handling.

# Stats

## Power

- How fast can the vehicle be pushed without resistance (top speed)

## Torque

- How much resistance can the vehicle overcome

## Handling

- How fast can the vehicle turn on pavement

## Traction/Grip

- How fast can the vehicle turn on offroad surfaces (excluding grass)

## Lift

- Decreases resistance and damage from sharp changes in grade. Decrease terrain damage.

## Durability

- More wear armor

## Defense

- Decreases damage from impacts (impact armor)

## Attack

- Increase damage done to vehicle impacted

## Resistance factors

- Weight of vehicle
- surface resistance (pavement has the least, dirt track, then dirt, and rock the most)
- grade (uphill has more, downhill has less)

# Damage

## Terrain Damage

- Dirt, Rough, and rocky terrain does damage simply from travelling over it. The faster you go, the more it does. This is mitigated by lift.
- Sudden change in grades (sudden upward slope. Landing into a hill) cause the front bumper to hit. Also mitigated by lift
- Fall damage is mitigate by lift as well

## Wear damage

- Damage from boosting, drifting, chugging or redlining an engine.

## Impact damage

- Damage from hitting walls, boulders, and other vehicles. On impact, the heavier vehicle does more damage to the lighter vehicle.

## Weight

- In addition to resistance, weight makes boosting cost more, and reduces handling

# Terrain

Change the name of "Offroad" surface to "Rough". "Offroad" now refers to anything off pavement.

## Pavement

- Low resistance, 100% handling bonus

## Dirt track

- Medium resistance, medium handling and traction bonus

## Dirt

- Terrain damage, no handling. Full traction bonus. High resistance

## Rough

- Dirt with More terrain damage.

## Rocky

- Dirt with More terrain damage.
- Spawns boulders

## Mud/Mud layer

- Less lateral friction (slide around like grass). No handling bonus. Traction bonus. No damage.

## Grass

- No damage, no handling, no traction, less lateral frictions (slide around)

# Vehicle archetypes

Cars should be fast and agile on pavement. Fragile. Frequent, responsive drifting, drift boosting for extra speed. Must take the pavement or the"dirt trail" to avoid damage and maximize handling. Terrible and vulnerable offroad.

Compacts are cars with better access to upgrades. Heavier makes them worse handling but better survivability. Reward technical driving skill on many terrains.

SUVs are all-rounders. Durable, upgradeable. Not particularly fast or agile on pavement, but excel once offroad and can afford to take risks

Trucks are slower and have terrible handling on pavement due to heavy weight. Dominant offroad. Do not need to consider terrain. Long boost times from high power. Will boost in a straight line through the most difficult terrain because there is little reason to play safe. Great speed on inclines and dirt from high torque. Great attack from weight and upgrades. Great durability from heavy duty parts.

Gameplay is typically cars and compacts trying to excel where they can to get ahead of the SUVs and Trucks before they can get caught offroad. Trucks and SUVs play more aggressively and will purposefully hit other vehicles. Will catch up to cars and compacts offroad and get ahead.

# Chassis

Chassis should not have special handling properties or option slot limits anymore. Keep the qualities, but they have no effect anymore. We will add quality effects later. Car has the lowest weight capacity and initial weight. Chassis can handle more weight and weigh more (naturally reducing handling and speed) as they go up the scale (compact, suv, truck). Trucks can handle enormous amounts of weight for towing. Remove overweight. Chassis will not accept parts if it will put it over weight.

# Parts

Parts have a benefit or effect, and a cost. Bigger benefits have bigger cots. Sometimes the benefit is less of a particular cost, which is compensated for with another cost. For example, engines weigh a lot, but a better engine would be the same power and torque with less weight, which costs more to purchase and more complexity.

Flat stat benefit:

\+ Handling, +Traction, +Durability, etc.

Effect:

+traction on mud, convert power to torque, +impact armor but only on landing, +impact armor but only from side collisions, etc

Flat stat tradeoff:

+Lift means -handling, etc.

Weight cost:

stronger benefits can weigh more

Purchase cost:

buying the parts may cost more

Complexity cost:

more questions required to install, repair, remove

### Engines

4x3 engines. Inline 4, V6, V8, Diesel x High Power/Low torque (for light builds), Low Power/High Torque (for heavy builds), high power/high torque/high costs (for performance builds).

### Transmissions

3x3 transmission types + 1. These convert power to torque by ratio:

- Manual: Must manually shift gears. Has a 5<sup>th</sup> gear overdrive
- Automatic: Automatic shifting. Only 4 drive gears
- Overdrive Auto: Automatic shifting. 5<sup>th</sup> gear overdrive

Each transmission also comes in a gearing variety. High, Medium, Low.

Low converts substantially more power to torque across all gears. This makes the max speed much slower, but much greater torque. Great for offroad.

High converts the least power to torque across all gears. Greater maximum speed but less torque.

Medium is well balance.

### Drivetrains

Drivetrains all have effects to change the way the car drives

- FWD: "Normal" handling and torque. Poor handling while accelerating
- 2WD: Better drifting (costs less integrity and is more effective)
- 4WD: Poor handling on pavement. Great traction and torque
- Selectable 4 High (S4H): Can switch between 2WD and 4WD
- Selectable 4 Low (S4L): Can switch between 4WD and 4L (greatly reduced power, greatly increased torque, poor handling, good traction)

### Tires/Wheels

4x4 tires/wheels combinations.

28", 32", 36", 40" x Street, Rally, Mud, Crawler

Street has better handling

Rally has better handling and torque

Mud does not slide as much on mud, ice, and grass. Better torque. Worse handling

Crawler has substantially better torque and worse handling

Tire size goes from low weight (less resistance means more speed and better handling) to more weight but better torque (overcoming resistance like weight and dirt)

### Suspension

3x3 types of suspension.

Leaf Springs: More weight and decreased handling. Less complexity. Less purchase cost. Increases weight capacity of chassis substantially.

Coils: More handling, less weight

Bypass: More handling, more traction, more purchase cost

Comes in Low, Standard, and High. Low has no lift bonus. Standard has some. High has a lot. Higher lift slightly increases weight and purchase cost.

Remove front/rear suspension. It is redundant. One suspension slot.

### Brakes

3x2 types of brakes.

Drum brakes: More weight, less complexity, less braking power.

Disc Brakes: Neutral

Performance: Greater braking power, more complexity.

Brakes in front and rear slots. Front affects the standard braking power. Rear affects the drift quality (turning radius).

Keep the changes to brake power. Brakes should be softer and weaker overall.

### Axles

Remove front and rear axles. Make one axle slot.

Independent: Less weight, More handling

Straight: More durability.

Reinforced Straight: More weight, more weight capacity, more wear armor, more impact armor

### Steering

Geometric Linkage: Formerly "Pitman arm". More durability. Worse handling

Rack and Pinion: Better handling, more complexity

Hydraulic Assist: Better traction, more complexity

### Options

Left bumper select button matches function intent on all parts when switched. For example, S4H and selectable lockers will toggle the mode for better handling or better traction together so they do not conflict.

- Cucaracha horn, light bar, crate, snorkel, tools, trailers: don't change current code
- Panel armor: Impact armor from front, rear, and side impacts
- Rock sliders: impact armor from side impacts
- Stinger Bumper: Impact armor from front impacts. Attack bonus when impacting with front
- Front Recovery bumper: Less weight than the stinger, but no attack bonus
- Rear Recovery Bumper: Impact armor from rear impacts
- Skid plate: Less terrain damage and less fall damage
- Slip Yoke Eliminator: Adds durability according to amount of lift already on vehicle
- Lockers: substantially Less handling, substantially more traction. Less complexity
- Auto Lockers: more traction, less handling. High purchase cost
- Selectable Lockers: Lockers that can be disabled. Very high purchase cost and complexity
- Sway bar: less traction, more handling
- Cold Air Intake: modest bonus to power
- Turbo: boosts power at high speeds/rpm
- Supercharger: boosts power at low speeds/rpm
- Spoiler: modest handling bonus
- Side skirts: reduced lift. More handling
- Fiber Body: Substantially reduced weight. Substantially increases impact damage
- Roll cage: High weight: impact armor from all sides
- Long arms: Less handling, more traction
- Anti-lock brakes: Better braking power for all brakes

## Part Quality

Standard provides 75% benefit. Low provides 50% of the benefits at higher chance of breaking in garage actions, higher weight and lower purchase costs. High provides full benefit at lower weight, higher complexity and higher purchase cost.

# Goal

The physics overhaul was a failure. We need to restore the old physics engine. We will take this in phases. Keep files for long-term memory/context as you go. Leave good comments in code for future agent work.

## Phase 1

Remove all code for part effects (unless listed as do-not-change-code), physics, and AI/pathfinding. Keep code for map splines, but remove anything related directly to physics calculations. The goal is to remove as much code complexity and spaghetti code as possible.

## Phase 2

Anaylze old game code, compare to new plan goals, and build from scratch. Keep physics engine as "elegant" as possible (minimal code complexity for maximum effect). Create a user checkpoint for testing before moving on for testing the physics feel.

## Phase 3

Rebuild AI. Prior versions of AI were too conservative. They make use more integrity, more effective drifting, boost drifting, and braking only when turns and crests are dangerous. Heavier vehicles should be willing to hit lighter vehicles, while lighter vehicles will avoid being hit. Use more of the integrity budget.

Rework spline/pathfinding for new physics. Cars should understand that they either need to take a pavement path that is longer, or the longer dirt track to avoid dirt damage. Heavier vehicles like Trucks should not care about pavement or dirt tracks or damage and blast through dirt in straight lines with boost. AI should calculate needing pit strips.

## Phase 4

Rebuild parts inventory according to new physics/plan. Remove all templates and rebuild from scratch with appropriate build archtypes. Low/Std/High class varieties, and Bot racer profiles.

## Phase 5

Rebuild balance-sim and rig-lab for user interaction. Run balancing simulations to adjust predicted outcomes. Compare chassis types, parts, quality builds, and bot AI difficulties. Use many different seeds to prevent recurring outcomes. Only use maps containing a dirt track branch for now. Parts and AI should be different enough to make substantial differences between difficulty, chassis, and class. Test with and without bot collision and AI interactions. Difference between chassis archtypes race outcomes of the same class and difficulty should be minimal, but difference between difficulty and class/quality should be substantial.

## Each Phase

Update @AGENTS.md and @MECHANICS.md as you go.

Since this is a very complex change, be sure to ask as many questions as possible to ensure complete understanding before starting any code.