# Stats and diminishing returns

## Overview

Raw Handling, Lift, Power, and Torque become physics norms through `softStatNorm`. The mapping is linear between the lower knee and each stat's `kneeHi`, then eases toward a ceiling of 1.15 or a floor of 0.

## Gameplay purpose

Every extra point is still worth a little, so late High parts help without a hard cap.

## Inputs

Raw stat totals, chassis Lift clearance offset, part quality.

## Calculation

`STAT_NORM_CONFIG` and `statDetail` in `public/src/parts-data.js`. Stars map from the effective norm (`normToStars`).

$$
n_{\text{linear}} = \text{base} + \text{raw} \times \text{slope} + \text{offset}
$$

## Interactive demonstration

<SoftCapDemo />

## Vehicle differences

Chassis ride height offsets Lift before the cap. A car cannot carry a truck's Lift budget.

## Interactions

Soft-capped norms feed `applyBuildToSpec`. Armor uses different linear mappings and hard caps (Lift Armor 92%, Impact and Wear 70%).

## Sources

`parts-data.js` (`softStatNorm`, `statDetail`, `computeBuildStats`), `sim/constants.js` (`STAT_SOFT_*`).

## Balance

All-LOW and all-STANDARD builds stay on the linear segment. Five-star ratings need mostly High parts.

## Limitations

The chart samples one stat at a time. Build tables use the live catalog.

<details>
<summary>Implementation notes</summary>

`statDetail` returns raw, linear, effective, and the gain from one more point (`marginal`). Stars come from `normToStars` inside `computeBuildStats`.
</details>
