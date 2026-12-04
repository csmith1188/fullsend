# Untitled document discussion
_Exported on 12/3/2026 at 18:58:00 EST from Grok Build (3.32.25)_

---

**User**

@Untitled-1 (3-7) 

---

**Grok Build**

You want drivetrains that change how the car behaves, and how those choices sit next to the existing front and rear part slots. I’ll look at how builds, axles, and handling work today so the options fit the game you already have.

A drivetrain should decide **which end puts power down**. The front and rear slots should decide **how that end behaves**. Today those slots only add into the same handling, lift, and armor totals, so a front heavy axle and a rear heavy axle feel the same.

## Three ways to build it

**1. A new required slot with a behavior flag.** Add one Drivetrain slot next to Transmission: FWD transaxle, RWD, part-time transfer case, and maybe a light full-time AWD. CSV stats cover weight, cost, complexity, and a small always-on handling or torque shift. Physics reads a drive split the sheet cannot express: front `1`, rear `0`, or both. That matches how every other part already works, and it gives the radial wheel a real twelfth node only if you want one. It can also live as a transmission family (a transaxle versus a gearbox) if you want to avoid another required slot.

**2. Split the existing axle stats by which end is driven.** Keep one handling number for the HUD, and derive two hidden values from parts you already have:

- Front plant comes from the front axle, front suspension, and front brakes.
- Rear plant comes from the rear axle, rear suspension, and rear brakes.
- Traction is `frontDrive × frontPlant + rearDrive × rearPlant`.
- Rotation is steering through the front, plus throttle through whatever share of drive is on the rear.

Independent axles and coilovers count as planted in a corner and loose under power. Straight and heavy axles count as planted under power and dull in a corner. No new stat columns. The same part then means something different depending on whether that axle is driven.

**3. Let a broken axle kill drive to that end.** Broken parts already contribute nothing. A broken driven axle should also stop putting power down: broken front on FWD is a crawl, broken rear on RWD cannot climb, broken rear on 4WD turns the truck into a pushing front-drive until you fix it. That ties the new slot to the repair loop you already have.

The stat-only version (FWD `+handling`, RWD `+drift`, 4WD `+torque −handling`) will not make the front and rear slots interact. They will keep summing.

## What each end should do

| | FWD | RWD | 4WD |
|---|---|---|---|
| Front axle, suspension, brakes | This is the driven end. Independent and coilovers turn in and put power down. A heavy front axle pushes the nose and scrubs speed. Discs matter because trail-brake is the main way this car rotates. | This is the steering end. Independent front and discs are what catch a slide. A heavy front cannot save a spin once the tail is out. | Half the traction. Turn-in still comes from here, but with both axles driven the car resists rotation. |
| Rear axle, suspension, brakes | This is the stabilizer. Independent rear allows a little rotation when you lift. Heavy rear never rotates: durable, cheap to drive, and it will not drift. | This is the driven end. Independent rear breaks loose and drifts. Heavy rear hooks up, climbs, and gives up angle. | The other half. Two heavy axles are the torque build. Two independents still rotate a little. One heavy and one independent should bind and cost handling. |
| Tires | Street tires on pavement are the whole point. Off road, only two tires pull, so mud and climbs bog unless torque is high. | Mud tires plus throttle are the drift build, and they still climb if the rear axle is heavy. | Big tires are why you bought the case. The bonus should show up on dirt, mud, rocks, and climbs. |
| Diff lockers | Only a front locker does anything. | A rear locker is straight-line grip and less drift. | Both ends, and this is where the big loose-surface torque belongs. |
| Wear | Slides do little, because the tail is not driven. Boosting while the front is scrubbing is what cooks it. | Drifting wears the rear axle and tires, which matches the wear-for-drifting idea. | The case is heavy, expensive, and high complexity. Extra wear comes from driving it locked on pavement, not from slides. |

FWD itself should be the light, cheap, durable part: low weight, low complexity, no drift authority. RWD is the middle weight and is the only layout whose drift button kicks the tail and keeps the drift-exit speed you already have. The transfer case is the heavy, high-complexity part: a permanent handling cost, and a torque gain only while both axles are actually driving and the surface is loose.

## The transfer case

Engaged as literal front-wheel drive, and disengaged as rear-wheel drive, removes the rear axle just when the player asks for more traction. The reading that still matches your note: **disengaged is rear-wheel, engaged is front-biased four-wheel.** The rear keeps driving, but the front starts pulling, the slide dies, and the car pushes. The player feels it go front-wheel. On dirt and climbs that pull is the torque bonus. On asphalt it is drag and understeer, so Fang-style hairpins still belong to RWD and to light FWD cars that can trail-brake.

A full-time AWD, the Impreza case, should be a different lighter part with a fixed front bias and no button. Low-gear transmissions already turn power into climb torque, so the case should not also be a low range.

The Y-button switch fits the part-time case only. A short engage delay keeps it a corner decision. Lockers as a second live switch is the “very complex” version; as a passive option they already change torque and handling, and they start meaning more the moment only the driven axle receives them.

## Chassis

Cars get FWD and the light AWD. Compacts and SUVs get all three. Trucks get RWD and the heavy case. A car’s weight budget makes the truck case a bad fit on its own, which lines up with the class notes: cars win on handling and low weight, trucks spend weight to ignore the lane.

