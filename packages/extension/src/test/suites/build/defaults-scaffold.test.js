// Build-layer tests for the defaults scaffold — the gulp task's guts now run through
// the shared devkit defaults engine; these tests run the REAL scaffold (the extension's actual
// FILE_MAP + site-token transform) into a temp consumer dir and verify the wiring:
// `_.` renames, omega.json5 defaults merge (consumer keys survive — the setup
// data-loss regression), preserve-if-exists rules, .nvmrc templating, convergence.

require('@omega.js/devkit/test/temp-home');
const path = require('path');
const fs = require('fs');
const os = require('os');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { scaffoldDefaults } = require('../../../gulp/tasks/defaults.js');
const defineCases = require('@omega.js/devkit/test/define-cases');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { sectionMarkers } = require('@omega.js/devkit/merge-line-files');

const SRC = path.join(__dirname, '..', '..', '..');
// The consumer Node the scaffold pins: .nvmrc and the composed workflow render it.
const NODE_RUNTIME = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'package.json'), 'utf8')).omega.nodeRuntime;

// The defaults task reads the consumer config from cwd at REQUIRE time, so a
// case that needs a REAL brand config stages one, chdirs in, and requires the
// task fresh — the same model as package-task.test.js's inProject().
function scaffoldWithBrand(brand) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-brand-'));
  jetpack.write(path.join(tmp, 'config', 'omega.json5'), `${JSON.stringify({ brand, targets: { extension: { type: 'extension' } } }, null, 2)}\n`);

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

// The scaffolded config/messages.json is JSON5 — read it the way the build does.
function readMessages(dir) {
  return JSON5.parse(jetpack.read(path.join(dir, 'config', 'messages.json')));
}

function readAppDescription(dir) {
  return readMessages(dir).appDescription.message;
}

const { defaultMarker: MD_DEFAULT, customMarker: MD_CUSTOM } = sectionMarkers('README.md');

module.exports = defineCases({
  type: 'group',
  layer: 'build',
  description: 'defaults scaffold (devkit engine)',
  tests: [
    {
      name: 'fresh scaffold: `_.` renames land, omega.json5 + AGENTS.md ship, no CLAUDE.md, .nvmrc renders',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        scaffoldDefaults({ outputDir: tmp });

        // No `.env` scaffolds ([#678](https://github.com/Omega-JS-Stack/omega/issues/678)):
        // a target .env is a human-only override; keys live in the brand root
        // .env and every verb delivers them.
        ctx.expect(jetpack.exists(path.join(tmp, ENV_FILE))).toBe(false);
        ctx.expect(jetpack.exists(path.join(tmp, '.gitignore'))).toBeTruthy();
        // A standalone project root gets the same AGENTS.md a brand root does:
        // the manager import under Default, its notes under Custom. Claude Code reads
        // AGENTS.md natively, so no CLAUDE.md scaffolds beside it.
        ctx.expect(jetpack.read(path.join(tmp, 'AGENTS.md'))).toBe('<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\n');
        ctx.expect(jetpack.exists(path.join(tmp, 'CLAUDE.md'))).toBe(false);
        ctx.expect(jetpack.exists(path.join(tmp, 'config', 'omega.json5'))).toBeTruthy();

        // .nvmrc template rendered ({{ versions.node }} → omega.nodeRuntime), no raw tokens left.
        const nvmrc = jetpack.read(path.join(tmp, '.nvmrc'));
        ctx.expect(nvmrc).toContain(`v${NODE_RUNTIME}`);
        ctx.expect(nvmrc.includes('{{')).toBe(false);
      },
    },
    {
      // Every context module exports ONE ready-made instance (#945): the
      // scaffolded entry imports it and initializes it, and never writes `new`.
      name: 'every scaffolded component entry imports its context instance and initializes it',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        scaffoldDefaults({ outputDir: tmp });

        const entries = { background: 'background', content: 'content', offscreen: 'offscreen', options: 'options', pages: 'page', popup: 'popup', sidepanel: 'sidepanel' };
        for (const [component, context] of Object.entries(entries)) {
          const entry = jetpack.read(path.join(tmp, 'src', 'assets', 'js', 'components', component, 'index.js'));
          ctx.expect(entry).toContain(`import omega from '@omega.js/extension/${context}';`);
          ctx.expect(entry).toContain('omega.initialize()');
          ctx.expect(/\} = omega;/.test(entry)).toBe(true);
          ctx.expect(/\bnew\b|Manager|manager/.test(entry)).toBe(false);
        }
      },
    },
    {
      name: 'omega.json5 merge: consumer values and consumer-only keys survive re-scaffold',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        jetpack.write(path.join(tmp, 'config', 'omega.json5'), JSON5.stringify({
          brand: { id: 'my-brand' },
          liveReloadPort: 40000,
          targets: { extension: { type: 'extension', custom: true } },
        }, null, 2));

        scaffoldDefaults({ outputDir: tmp });

        const merged = JSON5.parse(jetpack.read(path.join(tmp, 'config', 'omega.json5')));
        ctx.expect(merged.brand.id).toBe('my-brand');
        ctx.expect(merged.liveReloadPort).toBe(40000);
        ctx.expect(merged.targets.extension.custom).toBe(true);
        // Framework template sections the consumer lacked arrive in the merge.
        ctx.expect(typeof merged.theme).toBe('object');
      },
    },
    {
      name: 'preserve-if-exists rules: consumer config/description.md is never overwritten',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        jetpack.write(path.join(tmp, 'config', 'description.md'), 'consumer description');

        scaffoldDefaults({ outputDir: tmp });

        ctx.expect(jetpack.read(path.join(tmp, 'config', 'description.md'))).toBe('consumer description');
      },
    },
    {
      // The legacy-1.7.4 regression: no FILE_MAP rule matched test/**, so shipped
      // test files fell through to the engine's overwrite: true default and every
      // setup rerun reset the consumer's fixture hook to the stub.
      name: 'test/** is copy-once: consumer test/_init.js survives re-scaffold',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        scaffoldDefaults({ outputDir: tmp });

        // Seeded on first run
        ctx.expect(jetpack.exists(path.join(tmp, 'test', '_init.js'))).toBeTruthy();

        // Consumer customizes the fixture hook; a rerun must not clobber it
        jetpack.write(path.join(tmp, 'test', '_init.js'), '// consumer fixture hook\n');
        scaffoldDefaults({ outputDir: tmp });

        ctx.expect(jetpack.read(path.join(tmp, 'test', '_init.js'))).toBe('// consumer fixture hook\n');
      },
    },
    {
      // The framework owns the Default section of test/README.md, so a stale
      // one is rewritten from the source; the project's own notes under the
      // Custom marker are kept verbatim.
      name: 'test/README.md: the framework section heals to the source, the Custom section stays',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        scaffoldDefaults({ outputDir: tmp });
        const readme = path.join(tmp, 'test', 'README.md');
        const fresh = jetpack.read(readme);
        const custom = "## This project's suites\n\n- `build/notes.test.js`: our notes.\n";

        jetpack.write(readme, `${MD_DEFAULT}\n# Project tests\n\nAn older framework text.\n\n${MD_CUSTOM}\n${custom}`);
        scaffoldDefaults({ outputDir: tmp });

        ctx.expect(jetpack.read(readme)).toBe(`${fresh}${custom}`);
      },
    },
    {
      name: 'converges: after the first re-run the tree is stable',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        // Run 1 scaffolds; run 2 is the first merge pass (JSON5 comments strip on
        // merge-stringify — pre-existing behavior). Stable from then on.
        scaffoldDefaults({ outputDir: tmp });
        scaffoldDefaults({ outputDir: tmp });
        const snapshot = jetpack.inspectTree(tmp, { checksum: 'md5' });
        const third = scaffoldDefaults({ outputDir: tmp });

        ctx.expect(JSON.stringify(jetpack.inspectTree(tmp, { checksum: 'md5' })))
          .toBe(JSON.stringify(snapshot));
        ctx.expect(third.written.length).toBe(0);
      },
    },
    {
      name: 'brand target scaffolds NO config file (cp121c/cp122d: brand targets.* is the home; local file = standalone escape hatch)',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
        const targetDir = path.join(tmp, 'brand', 'targets', 'extension');
        jetpack.dir(targetDir);

        // Fresh scaffold AND every-build reruns: the local config never appears
        // (the old targets-only seed kept resurrecting deleted local files)
        scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(jetpack.exists(path.join(targetDir, 'config', 'omega.json5'))).toBe(false);

        scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(jetpack.exists(path.join(targetDir, 'config', 'omega.json5'))).toBe(false);
      },
    },
    {
      name: 'an old-template AGENTS.md converges, keeping the consumer notes under the Custom marker',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        jetpack.write(path.join(tmp, 'AGENTS.md'),
          '# ========== Default Values ==========\n# OMEGA Extension consumer project\nframework guidance\n\n# ========== Custom Values ==========\n\n## Project-specific notes\n\nAdd anything specific to THIS project here. Edits below this line are preserved across framework re-syncs.\n\nOur deploy needs the VPN up.\n');
        const result = scaffoldDefaults({ outputDir: tmp });

        ctx.expect(jetpack.read(path.join(tmp, 'AGENTS.md'))).toBe('<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\nOur deploy needs the VPN up.\n');
        ctx.expect(result.merged.includes('AGENTS.md')).toBe(true);
      },
    },
    {
      name: 'brand target scaffolds NO per-target docs (brand doc unification: the brand root is the doc home)',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
        const targetDir = path.join(tmp, 'brand', 'targets', 'extension');
        jetpack.dir(targetDir);

        scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(jetpack.exists(path.join(targetDir, 'AGENTS.md'))).toBe(false);
        ctx.expect(jetpack.exists(path.join(targetDir, 'CLAUDE.md'))).toBe(false);
        ctx.expect(jetpack.exists(path.join(targetDir, 'CHANGELOG.md'))).toBe(false);
        ctx.expect(jetpack.exists(path.join(targetDir, 'docs'))).toBe(false);
        // The non-doc defaults still land.
        ctx.expect(jetpack.exists(path.join(targetDir, '.gitignore'))).toBeTruthy();
      },
    },
    {
      name: 'brand setup sweeps framework-owned per-target docs, preserves consumer content with a warning',
      run: (ctx) => {
        const DEFAULT_MARKER = '# ========== Default Values ==========';
        const CUSTOM_MARKER = '# ========== Custom Values ==========';
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        const targetDir = path.join(tmp, 'brand', 'targets', 'extension');
        jetpack.dir(targetDir);

        // Standalone scaffold first (no brand config yet) — per-target docs land.
        scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(jetpack.exists(path.join(targetDir, 'AGENTS.md'))).toBeTruthy();

        // Wrap it in a brand monorepo: the next scaffold sweeps the untouched docs.
        jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
        const swept = scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(swept.removed.slice().sort().join(',')).toBe('AGENTS.md,CHANGELOG.md,docs/README.md');
        ctx.expect(jetpack.exists(path.join(targetDir, 'AGENTS.md'))).toBe(false);
        ctx.expect(jetpack.exists(path.join(targetDir, 'CLAUDE.md'))).toBe(false);
        ctx.expect(jetpack.exists(path.join(targetDir, 'docs'))).toBe(false);

        // Consumer content is never destroyed: real notes below the Custom marker keep the file.
        jetpack.write(path.join(targetDir, 'AGENTS.md'),
          `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\nOur deploy needs the VPN up.\n`);
        scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(jetpack.read(path.join(targetDir, 'AGENTS.md'))).toContain('VPN');
      },
    },
    {
      // GitHub runs workflows from the repo root ONLY, so the per-target copy a
      // brand monorepo used to get never fired: no CI build, no store publish (#265).
      name: 'brand target scaffolds NO per-target .github/ — its CI composes into the brand root',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));
        const brandRoot = path.join(tmp, 'brand');
        jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
        const targetDir = path.join(brandRoot, 'targets', 'extension');
        jetpack.dir(targetDir);

        scaffoldDefaults({ outputDir: targetDir });

        ctx.expect(jetpack.exists(path.join(targetDir, '.github'))).toBe(false);

        const composed = path.join(brandRoot, '.github', 'workflows', 'extension-publish.yml');
        ctx.expect(jetpack.exists(composed)).toBe('file');

        const contents = jetpack.read(composed);
        // Runs from the repo root, scoped to this target
        ctx.expect(contents).toContain('working-directory: targets/extension');
        // The site-token pass still renders (the pinned consumer Node version)
        ctx.expect(contents).toContain(`NODE_VERSION: '${NODE_RUNTIME}'`);
        ctx.expect(contents.includes('[versions.node]')).toBe(false);

        // Idempotent: a setup rerun updates that one file, never adds another
        scaffoldDefaults({ outputDir: targetDir });
        ctx.expect(jetpack.list(path.join(brandRoot, '.github', 'workflows'))).toEqual(['extension-publish.yml']);
      },
    },
    {
      name: 'standalone project keeps its own .github/workflows (its target dir IS the repo root)',
      run: (ctx) => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-defaults-'));

        scaffoldDefaults({ outputDir: tmp });

        ctx.expect(jetpack.exists(path.join(tmp, '.github', 'workflows', 'publish.yml'))).toBe('file');
      },
    },
    {
      name: 'appDescription seeds from brand.description when it fits the store cap (#573)',
      run: (ctx) => {
        // A description with an apostrophe: the seed is a single-quoted JSON5
        // string, so an unescaped one would make the scaffolded file unparseable
        const description = `Save what you find — the world's tidiest clipper.`;
        const tmp = scaffoldWithBrand({ id: 'acme', name: 'Acme', description });

        ctx.expect(readAppDescription(tmp)).toBe(description);
      },
    },
    {
      name: 'appDescription falls back to today\'s phrasing over the cap, or with no description (#573)',
      run: (ctx) => {
        const tooLong = `${'x'.repeat(201)}`;
        const overCap = scaffoldWithBrand({ id: 'acme', name: 'Acme', description: tooLong });
        const none    = scaffoldWithBrand({ id: 'acme', name: 'Acme' });

        ctx.expect(readAppDescription(overCap)).toBe('The official Acme browser extension.');
        ctx.expect(readAppDescription(none)).toBe('The official Acme browser extension.');
      },
    },
    {
      name: 'every seeded message escapes the brand name — an apostrophe keeps the file parseable (#592)',
      run: (ctx) => {
        // #573 escaped the description path only; appName/appNameShort/btnTooltip
        // rendered `[ site.brand.name ]` raw into the same single-quoted JSON5.
        const name = `Ian's Clipper`;
        const messages = readMessages(scaffoldWithBrand({ id: 'acme', name }));

        ctx.expect(messages.appName.message).toBe(name);
        ctx.expect(messages.appNameShort.message).toBe(name);
        ctx.expect(messages.btnTooltip.message).toBe(name);
        ctx.expect(messages.appDescription.message).toBe(`The official ${name} browser extension.`);
      },
    },
  ],
});
