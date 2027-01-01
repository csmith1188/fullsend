# AI decision-making

## Overview

A bot prices routes, plans a corridor line, and reports what it considered through the decision trace.

## Gameplay purpose

Inspect why a driver took a line, boosted, or chose a technique, using the real AI.

## Inputs

Template build, quality, cup, fixture surface.

## Calculation

`initAIProfile`, `computeAIInput`, `stepWorld`, `setAIDecisionObserver`. Personality and cup tables are imported, not copied.

## Interactive demonstration

<AiTablesDemo />

<AiDecisionDemo />

## Vehicle differences

`CLASS_PROFILES` scales wear, risk, groove bias, and ram appetite. The car itself is unchanged.

Each AI car has one named driver (`VEHICLES[].driver` in `config.js`). The driver only picks the radio voice and portrait (`resolveRivalVoice` in `audio.js`); driving style still comes from the chassis. `buildAiRacerSpec(vehicle, classId)` sets part quality from the event class, so a named car is not tied to one quality.

## Interactions

Blue and Black cups add techniques and `CUP_ASSIST`. Green drives grip only.

## Sources

`ai.js`, `ai/trace.js`, `ai/skill.js`, `ai/driver-profile.js`, Balance Sim `decision-trace.js`.

## Balance

No demonstration-only AI is added. The oval is a fixture so the static site needs no map server.

## Limitations

Shipped race maps need PNG decode. Full-field races stay in Balance Sim (`npm run balance-sim`). The fixture has no branches, so route events may be sparse.

<details>
<summary>Implementation notes</summary>

The oval is built like `tools/ai-lab/fixtures.mjs`: surface and height buffers, then `new Track(...)`. Decisions are recorded with Balance Sim's `DecisionRecorder` through `setAIDecisionObserver`.
</details>
