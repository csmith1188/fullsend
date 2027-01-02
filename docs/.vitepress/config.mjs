import { defineConfig } from 'vitepress';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import texmath from 'markdown-it-texmath';
import katex from 'katex';
import { serveGameEsm } from './plugins/serve-game-esm.mjs';
import { markdownCompat } from './plugins/markdown-compat.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = process.env.DOCS_BASE || '/';

function mermaidFence(md) {
  const defaultFence = md.renderer.rules.fence.bind(md.renderer.rules);
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const info = (token.info || '').trim();
    if (info === 'mermaid') {
      const encoded = encodeURIComponent(token.content);
      return `<MermaidDiagram encoded="${encoded}" />\n`;
    }
    return defaultFence(tokens, idx, options, env, self);
  };
}

export default defineConfig({
  title: 'Full Send',
  description: 'Living technical documentation for Full Send: mechanics, physics, parts, AI, and development.',
  lang: 'en-US',
  base,
  lastUpdated: true,
  appearance: true,
  cleanUrls: true,
  ignoreDeadLinks: false,
  markdown: {
    lineNumbers: true,
    config(md) {
      md.use(texmath, {
        engine: katex,
        delimiters: 'dollars',
        katexOptions: { throwOnError: false, strict: 'ignore' },
      });
      mermaidFence(md);
      markdownCompat(md);
    },
  },
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'Mechanics', link: '/MECHANICS' },
      { text: 'Physics', link: '/PHYSICS' },
      { text: 'Parts', link: '/PARTS' },
      { text: 'AI', link: '/AI' },
      { text: 'Development', link: '/DEVELOPMENT' },
    ],
    sidebar: [
      {
        text: 'Overview',
        items: [
          { text: 'Home', link: '/' },
          { text: 'Mechanics', link: '/MECHANICS' },
          { text: 'Physics', link: '/PHYSICS' },
          { text: 'Parts', link: '/PARTS' },
          { text: 'AI', link: '/AI' },
          { text: 'Architecture', link: '/ARCHITECTURE' },
          { text: 'Music playback', link: '/audio' },
          { text: 'Development', link: '/DEVELOPMENT' },
        ],
      },
      {
        text: 'Interactive mechanics',
        items: [
          { text: 'Terrain resistance', link: '/mechanics/terrain' },
          { text: 'Hill climbing', link: '/mechanics/hills' },
          { text: 'Integrity and damage', link: '/mechanics/damage' },
          { text: 'Stats and diminishing returns', link: '/mechanics/stats' },
          { text: 'Part progression', link: '/mechanics/parts' },
          { text: 'Power, torque, and gearing', link: '/mechanics/drivetrain' },
          { text: 'Drifting and handling', link: '/mechanics/drift' },
          { text: 'Airborne physics', link: '/mechanics/flight' },
          { text: 'Grooves and faces', link: '/mechanics/grooves' },
          { text: 'Boost', link: '/mechanics/boost' },
          { text: 'AI decision-making', link: '/mechanics/ai' },
          { text: 'Map chunks', link: '/mechanics/map-chunks' },
          { text: 'Fog', link: '/mechanics/fog' },
          { text: 'Trigger gates and doodads', link: '/mechanics/doodads' },
          { text: 'Tournament pit stop', link: '/mechanics/pit-stop' },
          { text: 'Judges review', link: '/mechanics/judges-review' },
          { text: 'Notoriety and the Gazette', link: '/mechanics/notoriety' },
          { text: 'Server connection', link: '/mechanics/connection' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'Full rules (MECHANICS.md)', link: '/reference/mechanics' },
          { text: 'Physics tuning', link: '/reference/physics-tuning' },
          { text: 'Physics rollout', link: '/reference/physics-rollout' },
          { text: 'Developer console', link: '/reference/dev-console' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/csmith1188/fullsend' }],
    editLink: {
      pattern: 'https://github.com/csmith1188/fullsend/edit/main/docs/:path',
      text: 'Edit this page on GitHub',
    },
    lastUpdated: { text: 'Last updated' },
    outline: { level: [2, 3] },
    footer: {
      message: 'Documentation runs the same isomorphic game modules as the race simulation.',
      copyright: 'Full Send',
    },
  },
  vite: {
    plugins: [serveGameEsm()],
    server: { fs: { allow: [ROOT] } },
    resolve: {
      alias: {
        '@rig': path.join(ROOT, 'tools/rig-lab/public'),
        '@balance': path.join(ROOT, 'tools/balance-sim/public'),
      },
    },
  },
});
