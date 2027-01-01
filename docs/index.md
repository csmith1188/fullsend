---
layout: home
hero:
  name: Full Send
  text: Living technical documentation
  tagline: Mechanics, physics, parts, and AI — with interactive demonstrations that run the real game modules.
  actions:
    - theme: brand
      text: Mechanics
      link: /MECHANICS
    - theme: alt
      text: Development
      link: /DEVELOPMENT
features:
  - title: Single source of truth
    details: Interactive pages import public/src constants and functions. They do not keep a second physics engine.
  - title: Existing references stay put
    details: MECHANICS.md, AGENTS.md, and the physics guides remain at their canonical paths. This site publishes them.
  - title: Built for agents and humans
    details: Each chapter cites files and functions, and Markdown stays readable without VitePress.
---

# Full Send documentation

Full Send is an SNES Mode 7-inspired arcade rallycross racer with a parts-driven vehicle builder. This site is the living reference for developers, designers, and coding agents.

- Player and rules bible: [Full rules](/reference/mechanics) (canonical file: `MECHANICS.md` at the repo root)
- Interactive chapters: [Mechanics](/MECHANICS)
- Force model and tuning: [Physics](/PHYSICS)
- Catalog and templates: [Parts](/PARTS)
- Bot driving: [AI](/AI)
- Code map: [Architecture](/ARCHITECTURE)
- Race music: [Music playback](/audio)
- Cutscene gates and cameras: [Trigger gates and doodads](/mechanics/doodads)
- Garage between tournament rounds: [Tournament pit stop](/mechanics/pit-stop)
- Build, host, and agent protocol: [Development](/DEVELOPMENT)

```mermaid
flowchart LR
  shared[Shared game logic]
  game[Game runtime]
  rig[Rig Lab]
  bal[Balance Sim]
  docs[This documentation]
  shared --> game
  shared --> rig
  shared --> bal
  shared --> docs
  rig --> docs
```
