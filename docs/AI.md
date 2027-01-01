# AI

Bots drive the same physics as players. Predictions come from `route-model.js`, the terrain footprint, the damage model, and `predictFlight`. Cup assist is the only extra help, and it never adds power or armor.

## Overview

Once racing, a bot follows a corridor plan, chooses routes at forks, and above Green Circle compares cornering techniques. Personalities scale wear price, risk, boost reserve, and contact appetite by chassis class.

## Gameplay purpose

Fill the grid with drivers whose choices follow from the car they actually have.

## Inputs

Spec, track, weather, cup difficulty, slot skill, nearby rivals.

## Calculation

Decision payloads are emitted through `setAIDecisionObserver` in `public/src/ai/trace.js` (`route`, `line`, `maneuver`, `controls`). Tracing is read-only.

## Cedar Valley traffic

Outside the town fence, world traffic does not use the racing-line planner, which would cut across the whole road. `computeAIInput` in `public/src/ai.js` holds each car to its own lane (`racer.worldLane`, from `WORLD_LANE_OFFSET` in `public/src/world-pois.js`):

- `trafficLook` and `trafficLanePoint` aim at a near point on the lane itself, a true distance from the car, so bends are followed instead of cut.
- `trafficLaneSpeed` brakes for the bends of that lane, using the shared cornering and braking models.
- `trafficLaneWanted` moves a car toward its own shoulder before a bend on its inside that is tighter than the car can turn.

`tools/test-open-world.mjs` checks that no traffic car crosses the centre line.

## Interactive demonstration

[AI decision-making](/mechanics/ai) runs `computeAIInput` on a PNG-free oval fixture and shows the recorded decisions.

## Sources

`public/src/ai.js`, `public/src/ai/skill.js`, `public/src/ai/driver-profile.js`, `public/src/ai/boost-policy.js`, `public/src/ai/maneuver.js`.

## Limitations

A full 8-car race on a shipped map needs decoded surface and height PNGs. The docs demo uses an in-memory fixture so the static site needs no Balance Sim server.
