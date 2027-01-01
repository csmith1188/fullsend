# Architecture

Shared simulation modules in `public/src/` run in the browser and in Node. The Express app serves them as native ESM. Documentation does the same.

```mermaid
flowchart TB
  parts[parts-data / parts-registry]
  config[config.js applyBuildToSpec]
  physics[physics.js stepRacerPhysics]
  world[sim/world-step.js]
  ai[ai.js]
  parts --> config --> physics --> world
  physics --> ai
  world --> client[Browser client]
  world --> server[Online server]
  world --> docs[VitePress demos]
```

## Runtime split

- Backend: `app.js`, `routes/api.js`, SQLite, Formbar session
- Shared: `config.js`, `parts-data.js`, `physics.js`, `ai.js`, `track.js`
- Client: `main.js`, Mode 7 renderers, canvas UI, `audio.js` / `midi-music.js`
- Tools: Rig Lab, Balance Sim, Garage Studio, map editor, physics-lab

## Documentation

VitePress lives in `docs/`. A plugin serves `public/src`, `public/data`, and a generated `parts-manifest.json` so the parts catalog can load in the browser. Docs dependencies stay in `devDependencies` and are not imported by `app.js`.

The agent handbook remains [`AGENTS.md`](https://github.com/csmith1188/fullsend/blob/main/AGENTS.md) at the repository root.
