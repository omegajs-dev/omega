// Build-layer tests for the defaults scaffold: the gulp task's guts run through
// the shared devkit defaults engine; these tests run the REAL scaffold (the extension's actual
// FILE_MAP + site-token transform) into a temp consumer dir and verify the wiring:
// `_.` renames, omega.json5 defaults merge (consumer keys survive), preserve-if-exists
// rules, .nvmrc templating, convergence.

require('../../dist/vendor/devkit/test/temp-home.js');
const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { scaffoldDefaults } = require('../../dist/gulp/tasks/defaults.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/extension/test');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');
const { sectionMarkers } = require('../../dist/vendor/devkit/merge-line-files.js');

const SRC = path.join(__dirname, '..', '..', 'dist');
// The consumer Node the scaffold pins: .nvmrc and the composed workflow render it.
const NODE_RUNTIME = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'package.json'), 'utf8')).omega.nodeRuntime;

// The defaults task reads the consumer config from cwd at REQUIRE time, so a
// case that needs a REAL brand config stages one, chdirs in, and requires the
// task fresh: the same model as package-task.test.js's inProject().
function scaffoldWithBrand(brand) {
  const tmp = mkTmp('extension-defaults-brand-');
  jetpack.write(path.join(tmp, 'config', 'omega.json5'), `${JSON.stringify({ brand, targets: { extension: { type: 'extension' } } }, null, 2)}\n`);

  // The process has one cwd and the task takes no root in its place: borrow it, hand it back.
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(SRC + path.sep)) delete require.cache[key];
    }
  };

  flush();
  try {
    process.chdir(tmp);
    require(path.join(SRC, 'gulp', 'tasks', 'defaults.js')).scaffoldDefaults({ outputDir: tmp });
  } finally {
    process.chdir(oldCwd);
    flush();
  }

  return tmp;
}

// The scaffolded config/messages.json is JSON5: read it the way the build does.
function readMessages(dir) {
  return JSON5.parse(jetpack.read(path.join(dir, 'config', 'messages.json')));
}

function readAppDescription(dir) {
  return readMessages(dir).appDescription.message;
}

const { defaultMarker: MD_DEFAULT, customMarker: MD_CUSTOM } = sectionMarkers('README.md');

describe('defaults scaffold (devkit engine)', () => {
  test('fresh scaffold: `_.` renames land, omega.json5 + AGENTS.md ship, no CLAUDE.md, .nvmrc renders', () => {
    const tmp = mkTmp('extension-defaults-');
    scaffoldDefaults({ outputDir: tmp });

    // No `.env` scaffolds: a target .env is a human-only override; keys live
    // in the brand root .env and every verb delivers them.
    assert.strictEqual(jetpack.exists(path.join(tmp, ENV_FILE)), false);
    assert.ok(jetpack.exists(path.join(tmp, '.gitignore')));
    // A standalone project root gets the same AGENTS.md a brand root does:
    // the manager import under Default, its notes under Custom. Claude Code reads
    // AGENTS.md natively, so no CLAUDE.md scaffolds beside it.
    assert.strictEqual(jetpack.read(path.join(tmp, 'AGENTS.md')), '<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\n');
    assert.strictEqual(jetpack.exists(path.join(tmp, 'CLAUDE.md')), false);
    assert.ok(jetpack.exists(path.join(tmp, 'config', 'omega.json5')));

    // .nvmrc template rendered ({{ versions.node }} → omega.nodeRuntime), no raw tokens left.
    const nvmrc = jetpack.read(path.join(tmp, '.nvmrc'));
    assert.ok(nvmrc.includes(`v${NODE_RUNTIME}`), `expected ${JSON.stringify(nvmrc)} to include "v${NODE_RUNTIME}"`);
    assert.strictEqual(nvmrc.includes('{{'), false);
  });

  // Every context module exports ONE ready-made instance: the
  // scaffolded entry imports it and initializes it, and never writes `new`.
  test('every scaffolded component entry imports its context instance and initializes it', () => {
    const tmp = mkTmp('extension-defaults-');
    scaffoldDefaults({ outputDir: tmp });

    const entries = { background: 'background', content: 'content', offscreen: 'offscreen', options: 'options', pages: 'page', popup: 'popup', sidepanel: 'sidepanel' };
    for (const [component, context] of Object.entries(entries)) {
      const entry = jetpack.read(path.join(tmp, 'src', 'assets', 'js', 'components', component, 'index.js'));
      assert.ok(entry.includes(`import omega from '@omega.js/extension/${context}';`), `expected ${JSON.stringify(entry)} to include "import omega from '@omega.js/extension/${context}';"`);
      assert.ok(entry.includes('omega.initialize()'), `expected ${JSON.stringify(entry)} to include ${JSON.stringify('omega.initialize()')}`);
      assert.strictEqual(/\} = omega;/.test(entry), true);
      assert.strictEqual(/\bnew\b|Manager|manager/.test(entry), false);
    }
  });

  test('omega.json5 merge: consumer values and consumer-only keys survive re-scaffold', () => {
    const tmp = mkTmp('extension-defaults-');
    jetpack.write(path.join(tmp, 'config', 'omega.json5'), JSON5.stringify({
      brand: { id: 'my-brand' },
      liveReloadPort: 40000,
      targets: { extension: { type: 'extension', custom: true } },
    }, null, 2));

    scaffoldDefaults({ outputDir: tmp });

    const merged = JSON5.parse(jetpack.read(path.join(tmp, 'config', 'omega.json5')));
    assert.strictEqual(merged.brand.id, 'my-brand');
    assert.strictEqual(merged.liveReloadPort, 40000);
    assert.strictEqual(merged.targets.extension.custom, true);
    // Framework template sections the consumer lacked arrive in the merge.
    assert.strictEqual(typeof merged.theme, 'object');
  });

  test('preserve-if-exists rules: consumer config/description.md is never overwritten', () => {
    const tmp = mkTmp('extension-defaults-');
    jetpack.write(path.join(tmp, 'config', 'description.md'), 'consumer description');

    scaffoldDefaults({ outputDir: tmp });

    assert.strictEqual(jetpack.read(path.join(tmp, 'config', 'description.md')), 'consumer description');
  });

  // The legacy-1.7.4 regression: no FILE_MAP rule matched test/**, so shipped
  // test files fell through to the engine's overwrite: true default and every
  // setup rerun reset the consumer's fixture hook to the stub.
  test('test/** is copy-once: consumer test/_init.js survives re-scaffold', () => {
    const tmp = mkTmp('extension-defaults-');
    scaffoldDefaults({ outputDir: tmp });

    // Seeded on first run
    assert.ok(jetpack.exists(path.join(tmp, 'test', '_init.js')));

    // Consumer customizes the fixture hook; a rerun must not clobber it
    jetpack.write(path.join(tmp, 'test', '_init.js'), '// consumer fixture hook\n');
    scaffoldDefaults({ outputDir: tmp });

    assert.strictEqual(jetpack.read(path.join(tmp, 'test', '_init.js')), '// consumer fixture hook\n');
  });

  // The framework owns the Default section of test/README.md, so a stale
  // one is rewritten from the source; the project's own notes under the
  // Custom marker are kept verbatim.
  test('test/README.md: the framework section heals to the source, the Custom section stays', () => {
    const tmp = mkTmp('extension-defaults-');
    scaffoldDefaults({ outputDir: tmp });
    const readme = path.join(tmp, 'test', 'README.md');
    const fresh = jetpack.read(readme);
    const custom = "## This project's suites\n\n- `build/notes.test.js`: our notes.\n";

    jetpack.write(readme, `${MD_DEFAULT}\n# Project tests\n\nAn older framework text.\n\n${MD_CUSTOM}\n${custom}`);
    scaffoldDefaults({ outputDir: tmp });

    assert.strictEqual(jetpack.read(readme), `${fresh}${custom}`);
  });

  test('converges: after the first re-run the tree is stable', () => {
    const tmp = mkTmp('extension-defaults-');
    // Run 1 scaffolds; run 2 is the first merge pass (JSON5 comments strip on
    // merge-stringify). Stable from then on.
    scaffoldDefaults({ outputDir: tmp });
    scaffoldDefaults({ outputDir: tmp });
    const snapshot = jetpack.inspectTree(tmp, { checksum: 'md5' });
    const third = scaffoldDefaults({ outputDir: tmp });

    assert.strictEqual(JSON.stringify(jetpack.inspectTree(tmp, { checksum: 'md5' })), JSON.stringify(snapshot));
    assert.strictEqual(third.written.length, 0);
  });

  test('brand target scaffolds NO config file (cp121c/cp122d: brand targets.* is the home; local file = standalone escape hatch)', () => {
    const tmp = mkTmp('extension-defaults-');
    jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const targetDir = path.join(tmp, 'brand', 'targets', 'extension');
    jetpack.dir(targetDir);

    // Fresh scaffold AND every-build reruns: the local config never appears
    // (the old targets-only seed kept resurrecting deleted local files)
    scaffoldDefaults({ outputDir: targetDir });
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'config', 'omega.json5')), false);

    scaffoldDefaults({ outputDir: targetDir });
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'config', 'omega.json5')), false);
  });

  test('an old-template AGENTS.md converges, keeping the consumer notes under the Custom marker', () => {
    const tmp = mkTmp('extension-defaults-');
    jetpack.write(path.join(tmp, 'AGENTS.md'),
      '# ========== Default Values ==========\n# OMEGA Extension consumer project\nframework guidance\n\n# ========== Custom Values ==========\n\n## Project-specific notes\n\nAdd anything specific to THIS project here. Edits below this line are preserved across framework re-syncs.\n\nOur deploy needs the VPN up.\n');
    const result = scaffoldDefaults({ outputDir: tmp });

    assert.strictEqual(jetpack.read(path.join(tmp, 'AGENTS.md')), '<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\nOur deploy needs the VPN up.\n');
    assert.strictEqual(result.merged.includes('AGENTS.md'), true);
  });

  test('brand target scaffolds NO per-target docs (brand doc unification: the brand root is the doc home)', () => {
    const tmp = mkTmp('extension-defaults-');
    jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const targetDir = path.join(tmp, 'brand', 'targets', 'extension');
    jetpack.dir(targetDir);

    scaffoldDefaults({ outputDir: targetDir });
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'AGENTS.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CLAUDE.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CHANGELOG.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'docs')), false);
    // The non-doc defaults still land.
    assert.ok(jetpack.exists(path.join(targetDir, '.gitignore')));
  });

  test('brand setup sweeps framework-owned per-target docs, preserves consumer content with a warning', () => {
    const DEFAULT_MARKER = '# ========== Default Values ==========';
    const CUSTOM_MARKER = '# ========== Custom Values ==========';
    const tmp = mkTmp('extension-defaults-');
    const targetDir = path.join(tmp, 'brand', 'targets', 'extension');
    jetpack.dir(targetDir);

    // Standalone scaffold first (no brand config yet): per-target docs land.
    scaffoldDefaults({ outputDir: targetDir });
    assert.ok(jetpack.exists(path.join(targetDir, 'AGENTS.md')));

    // Wrap it in a brand monorepo: the next scaffold sweeps the untouched docs.
    jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const swept = scaffoldDefaults({ outputDir: targetDir });
    assert.strictEqual(swept.removed.slice().sort().join(','), 'AGENTS.md,CHANGELOG.md,docs/README.md');
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'AGENTS.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CLAUDE.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'docs')), false);

    // Consumer content is never destroyed: real notes below the Custom marker keep the file.
    jetpack.write(path.join(targetDir, 'AGENTS.md'),
      `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\nOur deploy needs the VPN up.\n`);
    scaffoldDefaults({ outputDir: targetDir });
    const agents = jetpack.read(path.join(targetDir, 'AGENTS.md'));
    assert.ok(agents.includes('VPN'), `expected ${JSON.stringify(agents)} to include ${JSON.stringify('VPN')}`);
  });

  // GitHub runs workflows from the repo root ONLY, so a per-target copy in a
  // brand monorepo would never fire: no CI build, no store publish.
  test('brand target scaffolds NO per-target .github/: its CI composes into the brand root', () => {
    const tmp = mkTmp('extension-defaults-');
    const brandRoot = path.join(tmp, 'brand');
    jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const targetDir = path.join(brandRoot, 'targets', 'extension');
    jetpack.dir(targetDir);

    scaffoldDefaults({ outputDir: targetDir });

    assert.strictEqual(jetpack.exists(path.join(targetDir, '.github')), false);

    const composed = path.join(brandRoot, '.github', 'workflows', 'extension-publish.yml');
    assert.strictEqual(jetpack.exists(composed), 'file');

    const contents = jetpack.read(composed);
    // Runs from the repo root, scoped to this target
    assert.ok(contents.includes('working-directory: targets/extension'), `expected ${JSON.stringify(contents)} to include ${JSON.stringify('working-directory: targets/extension')}`);
    // The site-token pass still renders (the pinned consumer Node version)
    assert.ok(contents.includes(`NODE_VERSION: '${NODE_RUNTIME}'`), `expected ${JSON.stringify(contents)} to include "NODE_VERSION: '${NODE_RUNTIME}'"`);
    assert.strictEqual(contents.includes('[versions.node]'), false);

    // Idempotent: a setup rerun updates that one file, never adds another
    scaffoldDefaults({ outputDir: targetDir });
    assert.deepStrictEqual(jetpack.list(path.join(brandRoot, '.github', 'workflows')), ['extension-publish.yml']);
  });

  test('standalone project keeps its own .github/workflows (its target dir IS the repo root)', () => {
    const tmp = mkTmp('extension-defaults-');

    scaffoldDefaults({ outputDir: tmp });

    assert.strictEqual(jetpack.exists(path.join(tmp, '.github', 'workflows', 'publish.yml')), 'file');
  });

  test('appDescription seeds from brand.description when it fits the store cap (#573)', () => {
    // A description with an apostrophe: the seed is a single-quoted JSON5
    // string, so an unescaped one would make the scaffolded file unparseable
    const description = `Save what you find \\u2014 the world's tidiest clipper.`;
    const tmp = scaffoldWithBrand({ id: 'acme', name: 'Acme', description });

    assert.strictEqual(readAppDescription(tmp), description);
  });

  test('appDescription falls back to today\'s phrasing over the cap, or with no description (#573)', () => {
    const tooLong = `${'x'.repeat(201)}`;
    const overCap = scaffoldWithBrand({ id: 'acme', name: 'Acme', description: tooLong });
    const none    = scaffoldWithBrand({ id: 'acme', name: 'Acme' });

    assert.strictEqual(readAppDescription(overCap), 'The official Acme browser extension.');
    assert.strictEqual(readAppDescription(none), 'The official Acme browser extension.');
  });

  test('every seeded message escapes the brand name: an apostrophe keeps the file parseable (#592)', () => {
    // appName/appNameShort/btnTooltip render `[ site.brand.name ]` into the same
    // single-quoted JSON5 as the description, so each is escaped too.
    const name = `Ian's Clipper`;
    const messages = readMessages(scaffoldWithBrand({ id: 'acme', name }));

    assert.strictEqual(messages.appName.message, name);
    assert.strictEqual(messages.appNameShort.message, name);
    assert.strictEqual(messages.btnTooltip.message, name);
    assert.strictEqual(messages.appDescription.message, `The official ${name} browser extension.`);
  });
});
