# Wear armor balance proposal
_Exported on 12/3/2026 at 18:57:45 EST from Grok Build (3.32.25)_

---

**User**

- Fix the wear cap. Boosting should do more wear damage by weight, causing heavy builds to cancel out wear armor when boosting. All builds should have access to wear armor, but it should increase with quality/price of parts. Propose new parts that could be added, or current parts that can be tweaked, that could increase the balance of wear armor.


---

**Grok Build**

I'll look through the wear, boost, and parts systems so the proposal matches how damage and armor actually work today.

---

**User**

also propose how the wear cap/scaling should be fixed

---

**Grok Build**

The 70% wear cap is reached at 5 raw points, so a normal off-road build is already maxed and every point past that does nothing. Boost drain ignores weight, so that capped armor is also a long, cheap boost. Heavy trucks should spend their armor just to boost as expensively as a light car.

## What is wrong

Wear armor is a straight line into a hard ceiling:

```727:727:public/src/parts-data.js
  const wearArmor = clamp(totals.wearArmor * 0.14, 0, 0.70);
```

`5 × 0.14 = 0.70`. High quality multiplies positive stats by `1.35`, so the same ceiling arrives at about `3.7` nominal points. A 4-door SUV on springs, straight axles, and hydraulic steering is already at the cap before tires, engine, or options. An AI truck sits around 10 raw points and a max durability stack around 18. Both display 70%.

Manual boost then uses only that percentage:

```286:286:public/src/physics.js
    racer.integrity = Math.max(0, racer.integrity - 51 * wearMitigation * dt);
```

At 70% armor that is `15.3` integrity per second, about `6.0s` of boost from a full bar down to the cutoff. A street car whose only wear part is a skid plate (2 raw points, 28%) pays `36.7/s`, about `2.5s`. `weightFactor` (`totalWeight / 4600`, clamped to `0.72–1.60`) never enters this line. `weightWearMult` only exists for overweight braking, so a legal-weight 6,400 lb truck boosts exactly as cheaply as a 4,800 lb SUV.

The handling line also grants no wear at all: coilovers, independent axles, disc brakes, rack and pinion, every engine except the diesel, 28" and 32" tires, every transmission, turbo, and supercharger are all `0`. Quality cannot raise a stat that is zero.

## Cap and scaling

Replace the linear clamp with a soft ceiling. Seventy percent stays the asymptote, and points past 5 still buy armor:

```javascript
const wearArmor = 0.70 * (1 - Math.exp(-totals.wearArmor / 12));
```

| Raw points (after quality) | Armor | Worth of the next point |
| --- | ---: | ---: |
| 5 (today's cap) | 24% | ~4.0% |
| 9 | 37% | ~2.8% |
| 13 | 46% | ~2.0% |
| 20 | 57% | ~1.1% |
| 22 | 59% | ~0.9% |

The first points are the big ones. A stacked truck still climbs toward 70% and never quite gets there, so a skid plate on a naked car is worth about 12 points of armor and the same plate on a max truck is worth about 2.

Keep overweight wear on armor alone: `overweightRatio * 14 * moveScale * (1 - wearArmor)`. That is the heavy build's real use for the stat. Do not multiply it by weight.

## Boost drain scales with weight

Apply weight only to manual boost, with a floor so a very light car does not boost for free:

```javascript
const boostWearMult = clamp(1 + (weightFactor - 1) * 2.2, 0.60, 2.60);
const drainPerSec = 51 * (1 - wearArmor) * boostWearMult;
```

At 4,600 lb the multiplier is `1`. A loaded truck (`weightFactor` 1.60) pays `2.32×`. Matched to the curve above, a max-armor truck boosts at about the same cost as a 4,600 lb car with no armor. `audio.js` recomputes `51 * wearMitigation` for the boost sound, so the same multiplier has to live there too.

Usable boost is about 92 integrity (100 down to the cutoff at 8). With the part values in the next section:

| Build | Armor | Weight factor | Drain | Boost time | Today |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pricey street car | 46% | 0.74 | 16/s | 5.6s | 2.5s |
| Cheap car (leafs, drums, straight axles) | 37% | 0.72 | 19/s | 4.8s | ~2.5s |
| Mid SUV, no options | 40% | 1.04 | 34/s | 2.7s | 6.0s |
| AI truck | 57% | 1.40 | 41/s | 2.2s | 6.0s |
| Max wear truck | 59% | 1.60 | 49/s | 1.9s | 6.0s |

High quality moves the pricey street car from 46% to about 54% armor and about `6.5s` of boost. Low quality drops it to about 37% and `4.8s`. Quality matters again because those builds no longer sit on the ceiling.

## Part changes

Quality already scales every positive `wearArmor` point by `0.70 / 1.00 / 1.35`. Price should decide the base point, inside each slot. Anything that currently has `0` and costs about `$450` or more gets `1`. The top-priced part in a slot sits one point higher. Cheap durability parts keep the point they already have, so a low-budget build is not naked.

| Part | Cost | Wear now | Proposed |
| --- | ---: | ---: | ---: |
| Front / rear coilovers | $700 / $720 | 0 | 1 |
| Front / rear bypass | $1,080 / $1,100 | 1 | 2 |
| Front / rear independent axle | $620 / $640 | 0 | 1 |
| Front / rear disc brakes | $480 / $440 | 0 | 1 |
| Rack and pinion | $500 | 0 | 1 |
| Hydraulic assist steering | $860 | 1 | 2 |
| Inline-4 | $520 | 0 | 1 |
| V6 | $860 | 0 | 1 |
| Performance V8 | $1,320 | 0 | 2 |
| Heavy diesel | $1,380 | 1 | 2 |
| 32" all-terrain | $560 | 0 | 1 |
| 36" mud-terrain | $880 | 1 | 2 |
| 40" crawler | $1,260 | 1 | 2 |
| All manual transmissions | ~$460 | 0 | 1 |
| All auto transmissions | ~$900 | 0 | 2 |
| Diff lockers | $660 | 0 | 1 |
| Turbocharger | $980 | 0 | 1 |
| Supercharger | $1,060 | 0 | 2 |

Leafs, springs, straight axles, drums, and the Pitman arm stay at `1`. Heavy axles stay at `2`. Drums and discs end on equal wear; discs still win on handling, drums stay the cheap low-complexity way to get that point. Skid plate stays at `2` and panel armor stays at `2`. Those two remain the dedicated wear pieces, above what their price alone would earn. Sway bars, the cold-air intake, and 28" street tires stay at `0`.

No chassis wear. Cars stay fragile through lift and impact armor. A complete cheap car still lands near 37% wear armor from the parts above.

## New parts

Two options cover the holes that retuning current parts does not.

**Radiator guard.** About `$360`, `45 lbs`, complexity 1, `+1` wear armor, no handling penalty. A street car can buy one point without the skid plate's `130 lbs`. The skid plate remains the better bulk purchase (`+2` for `130 lbs`).

**Nitro.** About `$900`, `40 lbs`, complexity 3. This is the boost part already noted in `goals.md`: more boost thrust, and extra wear only while boosting (a separate `boostWear` of about `+0.40`, so drain is `×1.40`). It should not be negative wear armor, or it would also weaken overweight protection. High quality softens that boost-wear penalty the same way it softens other negative effects (`1.35×` at low, `1.00×` at standard, `0.65×` at high). Turbo and supercharger stay power parts with the small wear armor from the table above.

