/**
 * consumer-assets.js: the consumer asset-layer migration step (JS + CSS).
 *
 * JS: a consumer main.js SHADOWS the core one entirely. An untouched UJM seed is
 * deleted so the core main takes over; a customized one, or any other file
 * importing 'ultimate-jekyll-manager', is an error finding, because custom logic
 * is not mechanically separable from the seed.
 * CSS: the package `@use` becomes `omega:main`, whose `with (…)` still reaches the
 * theme variables. A page sheet's same-name `@use 'pages/<key>'` is dropped:
 * every layer's sheet already loads, so it would double every framework rule.
 */
const fs = require('node:fs');
const path = require('node:path');
const { isInside } = require('@omega.js/devkit/typed-path');

// The UJM consumer seed, as scaffolded into every consumer
const SEED_MAIN = `
import Manager from 'ultimate-jekyll-manager';
const manager = new Manager();
manager.initialize()
.then(() => {
  console.log('Ultimate Jekyll Manager initialized successfully');
});
`;

const UJM_IMPORT = /from\s+['"]ultimate-jekyll-manager['"]|require\(\s*['"]ultimate-jekyll-manager['"]\s*\)/;
const UJM_SCSS_USE = /(@(?:use|forward|import)\s+["'])ultimate-jekyll-manager(["'])/g;

/**
 * Comment- and whitespace-insensitive normalization for seed comparison.
 */
function normalizeJs(text) {
  return text
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const SEED_NORMALIZED = normalizeJs(SEED_MAIN);

/**
 * Migrate the consumer asset layer (JS deletion/flagging + scss rewrites).
 * @param {string} root - consumer project root
 * @param {object} [options]
 * @param {boolean} [options.execute] - write the changes (false = report only)
 * @returns {{ removed: string[], edits: object[], findings: object[] }}
 */
function migrateConsumerAssets(root, options = {}) {
  const assetsDir = path.join(root, 'src', 'assets');
  const removed = [];
  const edits = [];
  const findings = [];
  if (!fs.existsSync(assetsDir)) return { removed, edits, findings };

  for (const entry of fs.readdirSync(assetsDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const rel = path.relative(root, full);

    // ---- scss: rewrite the package reference to the layered importer, and
    // drop the page-css self-@use (theme page styles now load separately)
    if (entry.name.endsWith('.scss')) {
      const text = fs.readFileSync(full, 'utf8');
      let rewritten = text;

      if (UJM_SCSS_USE.test(rewritten)) {
        UJM_SCSS_USE.lastIndex = 0;
        rewritten = rewritten.replace(UJM_SCSS_USE, '$1omega:main$2');
        edits.push({ rule: 'scss-package-use', file: rel, before: "@use 'ultimate-jekyll-manager'", after: "@use 'omega:main'" });
      }

      if (isInside(path.join(assetsDir, 'css', 'pages'), full)) {
        const selfKey = path.relative(path.join(assetsDir, 'css'), full).replace(/\.scss$/, '').split(path.sep).join('/');
        const selfUse = new RegExp(`^\\s*@use\\s+["']${selfKey}["'][^\\n]*\\n?`, 'm');
        if (selfUse.test(rewritten)) {
          rewritten = rewritten.replace(selfUse, '');
          edits.push({ rule: 'scss-page-self-use', file: rel, before: `@use '${selfKey}'`, after: '(removed — every layer\'s page sheet already loads)' });
        }
      }

      if (rewritten !== text && options.execute) fs.writeFileSync(full, rewritten);
      continue;
    }

    if (!entry.name.endsWith('.js')) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (!UJM_IMPORT.test(text)) continue;

    if (rel === path.join('src', 'assets', 'js', 'main.js') && normalizeJs(text) === SEED_NORMALIZED) {
      if (options.execute) fs.rmSync(full);
      removed.push(rel);
      continue;
    }

    findings.push({
      file: rel, line: 1, check: 'ujm-import', severity: 'error',
      message: rel.endsWith(`${path.sep}main.js`)
        ? 'customized main.js imports ultimate-jekyll-manager — port manually: `import coreMain from \'__main_assets__/js/main.js\'` inside `export default async (context) => { await coreMain(context); /* custom code */ }`'
        : 'imports ultimate-jekyll-manager — no such module in @omega.js/web; port to @omega.js/client or a core module',
    });
  }

  return { removed, edits, findings };
}

module.exports = { migrateConsumerAssets };
