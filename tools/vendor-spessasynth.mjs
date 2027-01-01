// Copy the browser-ready SpessaSynth bundle and AudioWorklet processor into public/.
// The game client has no bundler, so the library is pre-bundled here.
//   node tools/vendor-spessasynth.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'vendor', 'spessasynth');
const ENTRY = path.join(ROOT, 'tools', 'vendor-spessasynth-entry.js');

function packageVersion(name) {
  return JSON.parse(fs.readFileSync(require.resolve(`${name}/package.json`), 'utf8')).version;
}

fs.mkdirSync(OUT_DIR, { recursive: true });

await build({
  absWorkingDir: ROOT,
  entryPoints: [ENTRY],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2020'],
  outfile: path.join(OUT_DIR, 'spessasynth.js'),
  minify: true,
  legalComments: 'inline',
  logLevel: 'info',
});

const processorSrc = path.join(ROOT, 'node_modules', 'spessasynth_lib', 'dist', 'spessasynth_processor.min.js');
fs.copyFileSync(processorSrc, path.join(OUT_DIR, 'spessasynth_processor.min.js'));

const versions = {
  spessasynth_lib: packageVersion('spessasynth_lib'),
  spessasynth_core: packageVersion('spessasynth_core'),
};
fs.writeFileSync(
  path.join(OUT_DIR, 'VERSION.json'),
  `${JSON.stringify(versions, null, 2)}\n`,
);
console.info('Vendored SpessaSynth', versions);
