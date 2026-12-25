// Build the GitHub Pages entry from the canonical offline-capable index.html.
// The Pages shell stays tiny; immutable assets are accelerated by jsDelivr's
// GitHub CDN. Pin a full commit SHA so CDN cache never mixes releases.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIN = process.env.YULE_PAGES_PIN || '8986471a8e68e08c6b8286d5d6dc3b5162fada9d';
if (!/^[0-9a-f]{40}$/.test(PIN)) throw new Error('YULE_PAGES_PIN must be a full commit SHA');
const BASE = `https://testingcf.jsdelivr.net/gh/StarrySkyJia/yule-hearth-threejs@${PIN}/`;
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const replacements = [
  ['  <link rel="stylesheet" href="./styles.css">',
   `  <link rel="preconnect" href="https://testingcf.jsdelivr.net" crossorigin>\n  <link rel="stylesheet" href="${BASE}styles.css">`],
  ['"three": "./vendor/three.module.js", "three/addons/": "./vendor/addons/"',
   `"three": "${BASE}vendor/three.module.js", "three/addons/": "${BASE}vendor/addons/"`],
  ['<script type="module" src="./src/main.js"></script>',
   `<script type="module" src="${BASE}src/main.js"></script>`],
];
for (const [from, to] of replacements) {
  if (!html.includes(from)) throw new Error(`Expected entry in canonical index.html not found: ${from}`);
  html = html.replace(from, to);
}
const docs = path.join(ROOT, 'docs');
fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(docs, 'index.html'), html, 'utf8');
fs.writeFileSync(path.join(docs, '.nojekyll'), '', 'utf8');
console.log(`Built docs/index.html using immutable GitHub files @ ${PIN}`);
