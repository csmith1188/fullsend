# Full Send

Read and follow [`AGENTS.md`](AGENTS.md). That file is the agent handbook for this repository.

## Living documentation

The VitePress site lives in `docs/`. Canonical rules stay in `MECHANICS.md`. Physics guides stay in `assets/claude/`.

- Significant mechanics get documentation.
- Mechanic pull requests include the matching docs change.
- Pages are Markdown, with Mermaid diagrams and Vue demos.
- Reuse `docs/components/shared/`.
- Import game logic through `docs/lib/load-game.mjs`. Do not copy physics constants, gear tables, part stats, or AI numbers.
- Label demos **Live game logic** or **Illustrative**.
- Cite files and functions. Keep Markdown readable without VitePress.
- Run `npm run docs:build` after relevant changes.
- Keep docs in the same commit as the gameplay change.

To keep an ad-hoc chart, turn it into a `docs/components/` demo that calls the real game functions, then embed that component in the matching Markdown chapter.
