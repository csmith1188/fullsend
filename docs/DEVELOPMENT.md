# Development

## Local documentation

```bash
npm install
npm run docs:dev
```

The dev server defaults to the VitePress port (usually `http://localhost:5173`). Interactive demos load `/src`, `/data`, and `/parts-manifest.json` from the same origin.

```bash
npm run docs:build
npm run docs:preview
```

`docs:build` writes a static site to `docs/.vitepress/dist`, including copies of the game modules so hosting needs no Node process.

## Adding a demonstration

1. Reuse a component in `docs/components/shared/` before adding a new primitive.
2. Put the demo in `docs/components/physics/`, `parts/`, or `ai/`.
3. Load game modules with `loadGame()` from `docs/lib/load-game.mjs`. Call real functions. Do not copy `GRAVITY`, gear tables, or part stats.
4. Register the component in `docs/.vitepress/theme/index.js` with `defineAsyncComponent`.
5. Embed it in Markdown as a Vue tag, for example the terrain chapter uses `TerrainResistanceDemo`.
6. Label the chrome **Live game logic** or **Illustrative**.
7. Run `npm run docs:build`.

To turn an ad-hoc chart into permanent docs, move the calculation into a Vue demo that imports game functions, keep the prose in Markdown, and delete the one-off numbers from the page.

## GitHub Pages

This repository is `csmith1188/fullsend`. Project Pages would be served under `/fullsend/`. Set:

```bash
DOCS_BASE=/fullsend/ npm run docs:build
```

The loader rewrites `/src`, `/data`, and `/parts-manifest.json` onto that base. Publish `docs/.vitepress/dist`. Do not enable Pages from this change unless the owner asks.

A user site or custom domain can keep the default `base` of `/`.

## Independent NGINX hosting

Build with the default base, then point the server root at `docs/.vitepress/dist`:

```nginx
server {
  listen 80;
  server_name docs.example;
  root /var/www/fullsend-docs;
  location / {
    try_files $uri $uri.html $uri/ /index.html;
  }
}
```

No documentation backend or database is required. Do not change the production game server to host these files unless asked.

## Gameplay freeze

Documentation work must not change physics, parts, AI, or `SIM_COMPAT_HASH`. After docs changes, `npm run test:physics` should still pass because those files were not edited.

## Agent protocol

See the repository `AGENTS.md` and `CLAUDE.md`. Significant mechanic changes need matching documentation in the same commit or pull request.
