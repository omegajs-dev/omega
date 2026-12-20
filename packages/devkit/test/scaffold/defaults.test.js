// Unit tests for src/defaults-engine.js — the shared defaults-scaffolding engine.
//
// Each test builds a defaults tree + consumer dir under .temp/ programmatically
// (no committed fixtures — trees are tiny and per-test isolation matters), runs
// applyDefaults, and asserts on the consumer tree + the returned summary.

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
require('../lib/_sweep-temp.js');
const path = require('path');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const { applyDefaults } = require('../../src/defaults-engine');
const { DEFAULT_MARKER, CUSTOM_MARKER } = require('../../src/merge-line-files');

const TEMP = path.join(__dirname, '..', '..', '.temp', `defaults-engine-${process.pid}`);
let caseIndex = 0;

// Fresh defaults/consumer pair per test.
function stage(defaultsFiles, consumerFiles) {
  const root = path.join(TEMP, `case-${caseIndex++}`);
  const defaultsDir = path.join(root, 'defaults');
  const outputDir = path.join(root, 'consumer');
  jetpack.dir(defaultsDir);
  jetpack.dir(outputDir);
  for (const [rel, contents] of Object.entries(defaultsFiles || {})) {
    jetpack.write(path.join(defaultsDir, rel), contents);
  }
  for (const [rel, contents] of Object.entries(consumerFiles || {})) {
    jetpack.write(path.join(outputDir, rel), contents);
  }
  return { defaultsDir, outputDir };
}

const quiet = { log: () => {}, warn: () => {}, error: () => {} };

// The consumer's config/omega.json5 is hand-edited: comments, blank lines and
// the trailing newline are theirs, so the merge writes only the differing keys
// through the comment-preserving editor instead of re-stringifying the file.
const COMMENTED_CONSUMER = [
  '// Consumer notes: hand edited, keep these comments.',
  '{',
  '  theme: {',
  "    id: 'custom', // the brand's own theme",
  '  },',
  '',
  '  port: 1000,',
  '}',
].join('\n');

const COMMENTED_DEFAULTS = [
  '{',
  '  theme: {',
  "    id: 'classy',",
  '  },',
  '  port: 1000,',
  '  fresh: true,',
  '}',
  '',
].join('\n');

const COMMENTED_MERGED = [
  '// Consumer notes: hand edited, keep these comments.',
  '{',
  '  theme: {',
  "    id: 'custom', // the brand's own theme",
  '  },',
  '',
  '  port: 1000,',
  '  fresh: true,',
  '}',
  '',
].join('\n');

// An older omega's generated CLAUDE.md: the marker grammar, content no current
// template renders, and a Custom section carrying the old boilerplate.
const OLD_GENERATED_DOC = [
  DEFAULT_MARKER,
  '# OMEGA Backend (@omega.js/backend) — consumer project',
  '',
  '## Framework',
  '',
  'This project consumes **OMEGA Backend** (@omega.js/backend).',
  '',
  CUSTOM_MARKER,
  '- **`node_modules/backend-manager/CLAUDE.md`** — full framework reference',
  '',
  '## Project-specific notes',
  '',
  'Add anything specific to THIS project here. Edits below this line are preserved across `npx omega setup` runs.',
  '',
].join('\n');

describe('defaults-engine', () => {
  test('throws without defaultsDir/outputDir', () => {
    assert.throws(() => applyDefaults({}), { message: /defaultsDir and outputDir are required/ });
  });

  test('fresh scaffold: copies files, strips `_.`, skips archive dirs and .DS_Store, .gitkeep creates dir only', () => {
    const { defaultsDir, outputDir } = stage({
      'README.md': 'readme',
      '_.gitignore': 'node_modules/',
      '_.env': `${DEFAULT_MARKER}\nKEY=""\n${CUSTOM_MARKER}\n`,
      '_mas/reference.plist': 'archive material',
      'src/.DS_Store': 'junk',
      'src/assets/.gitkeep': '',
      'test/_init.js': 'module.exports = {};',
    }, {});

    const result = applyDefaults({ defaultsDir, outputDir, logger: quiet });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'README.md')), 'readme');
    assert.strictEqual(jetpack.read(path.join(outputDir, '.gitignore')), 'node_modules/');
    assert.ok(jetpack.exists(path.join(outputDir, '.env')));
    assert.strictEqual(jetpack.exists(path.join(outputDir, '_mas')), false);
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'src', '.DS_Store')), false);
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'src', 'assets')), 'dir');
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'src', 'assets', '.gitkeep')), false);
    // `_`-prefixed FILENAMES are not archives — they ship.
    assert.strictEqual(jetpack.read(path.join(outputDir, 'test', '_init.js')), 'module.exports = {};');
    assert.strictEqual(result.merged.length, 0);
  });

  test('overwrite rules: default overwrites, `overwrite: false` preserves the consumer file', () => {
    const { defaultsDir, outputDir } = stage({
      'always.txt': 'framework',
      'docs/page.md': 'framework',
    }, {
      'always.txt': 'consumer',
      'docs/page.md': 'consumer',
    });

    applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { '**/*.md': { overwrite: false } },
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'always.txt')), 'framework');
    assert.strictEqual(jetpack.read(path.join(outputDir, 'docs', 'page.md')), 'consumer');
  });

  test('skip and overwrite accept functions receiving the item', () => {
    const { defaultsDir, outputDir } = stage({
      'pages/a.html': 'a',
      'pages/b.html': 'b',
    }, {});

    applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'pages/**/*': { skip: (item) => item.name === 'b.html' } },
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'pages', 'a.html')), 'a');
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'pages', 'b.html')), false);
  });

  test('name and path rules rewrite the destination', () => {
    const { defaultsDir, outputDir } = stage({ 'tpl/file.txt': 'x' }, {});

    applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: {
        'tpl/file.txt': {
          name: (item) => item.name.replace('file', 'renamed'),
          path: () => 'moved',
        },
      },
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'moved', 'renamed.txt')), 'x');
  });

  test('template rule renders {{ key.path }}; unknown keys (GitHub ${{ }}) survive', () => {
    const { defaultsDir, outputDir } = stage({
      '.nvmrc': 'v{{ versions.node }}',
      'wf.yml': 'node: {{ versions.node }}\ntoken: ${{ secrets.GH_TOKEN }}',
    }, {});

    applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { '{.nvmrc,wf.yml}': { template: { versions: { node: '22' } } } },
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, '.nvmrc')), 'v22');
    assert.strictEqual(jetpack.read(path.join(outputDir, 'wf.yml')), 'node: 22\ntoken: ${{ secrets.GH_TOKEN }}');
  });

  test('mergeLines rule: consumer custom values survive, new framework keys arrive, a retired line leaves', () => {
    const { defaultsDir, outputDir } = stage({
      '_.env': `${DEFAULT_MARKER}\nGH_TOKEN=""\nNEW_KEY=""\n${CUSTOM_MARKER}\n`,
      '_.gitignore': `${DEFAULT_MARKER}\nnode_modules/\nconfig/certs/*\n${CUSTOM_MARKER}\n`,
    }, {
      '.env': `${DEFAULT_MARKER}\nGH_TOKEN="mine"\n${CUSTOM_MARKER}\nCUSTOM="kept"\n`,
      '.gitignore': `${DEFAULT_MARKER}\nnode_modules/\nconfig/certs/\n${CUSTOM_MARKER}\nmy-secret-dir/\n`,
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { '{_.env,_.gitignore}': { mergeLines: true } },
      logger: quiet,
    });

    const env = jetpack.read(path.join(outputDir, '.env'));
    assert.match(env, /GH_TOKEN="mine"/);
    assert.match(env, /NEW_KEY=""/);
    assert.match(env, /CUSTOM="kept"/);

    // The framework block is fully managed: a line the new block drops
    // leaves the consumer instead of moving under the Custom marker.
    const gitignore = jetpack.read(path.join(outputDir, '.gitignore'));
    assert.doesNotMatch(gitignore, /^config\/certs\/$/m);
    assert.match(gitignore, /^config\/certs\/\*$/m);
    assert.match(gitignore, /my-secret-dir\//);

    assert.deepStrictEqual(result.merged.slice().sort(), ['.env', '.gitignore']);
  });

  test('merge rule (JSON5): a brand value and a brand-only key stay, a missing framework key arrives, a rerun writes nothing', () => {
    const { defaultsDir, outputDir } = stage({
      'config/app.json5': JSON5.stringify({ theme: { id: 'classy' }, port: 1000, fresh: true }, null, 2),
    }, {
      'config/app.json5': JSON5.stringify({
        theme: { id: 'custom', brandOnly: 'keep-me' },
        port: 2000,
        consumerOnly: { nested: 1 },
      }, null, 2),
    });
    const config = {
      defaultsDir,
      outputDir,
      fileMap: { 'config/app.json5': { merge: true } },
      logger: quiet,
    };

    applyDefaults(config);

    const merged = JSON5.parse(jetpack.read(path.join(outputDir, 'config', 'app.json5')));
    assert.deepStrictEqual(merged, {
      theme: { id: 'custom', brandOnly: 'keep-me' },
      port: 2000,
      consumerOnly: { nested: 1 },
      fresh: true,
    });
    assert.deepStrictEqual(applyDefaults(config).merged, [], 'the rerun writes nothing');
  });

  test('merge rule (JSON5): a brand scalar where the framework seeds an object stays the brand\'s', () => {
    const { defaultsDir, outputDir } = stage({
      'config/app.json5': JSON5.stringify({ theme: { id: 'classy' } }, null, 2),
    }, {
      'config/app.json5': JSON5.stringify({ theme: 'custom' }, null, 2),
    });

    applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'config/app.json5': { merge: true } },
      logger: quiet,
    });

    assert.strictEqual(JSON5.parse(jetpack.read(path.join(outputDir, 'config', 'app.json5'))).theme, 'custom');
  });

  test('merge rule (JSON5): comments, blank lines and formatting survive, the file ends with one newline', () => {
    const { defaultsDir, outputDir } = stage({
      'config/app.json5': COMMENTED_DEFAULTS,
    }, {
      // No trailing newline: the merge adds the one the consumer's editor dropped.
      'config/app.json5': COMMENTED_CONSUMER,
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'config/app.json5': { merge: true } },
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'config', 'app.json5')), COMMENTED_MERGED);
    assert.deepStrictEqual(result.merged, [path.join('config', 'app.json5')]);
  });

  test('merge rule (JSON5): a rerun with nothing to change writes nothing', () => {
    const { defaultsDir, outputDir } = stage({
      'config/app.json5': COMMENTED_DEFAULTS,
    }, {
      'config/app.json5': COMMENTED_CONSUMER,
    });
    const config = {
      defaultsDir,
      outputDir,
      fileMap: { 'config/app.json5': { merge: true } },
      logger: quiet,
    };

    applyDefaults(config);
    const second = applyDefaults(config);

    assert.deepStrictEqual(second.merged, []);
    assert.deepStrictEqual(second.skipped, [path.join('config', 'app.json5')]);
    assert.strictEqual(jetpack.read(path.join(outputDir, 'config', 'app.json5')), COMMENTED_MERGED);
  });

  test('files subset (watch single-file mode) processes only the listed source', () => {
    const { defaultsDir, outputDir } = stage({ 'a.txt': 'a', 'b.txt': 'b' }, {});

    applyDefaults({
      defaultsDir,
      outputDir,
      files: [path.join(defaultsDir, 'a.txt')],
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'a.txt')), 'a');
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'b.txt')), false);
  });

  test('global transform hook runs on text files, never on binaries', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    const { defaultsDir, outputDir } = stage({ 'page.md': 'Hello [site.name]' }, {});
    jetpack.write(path.join(defaultsDir, 'img.png'), png);

    applyDefaults({
      defaultsDir,
      outputDir,
      transform: (contents) => contents.replace('[site.name]', 'Acme'),
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'page.md')), 'Hello Acme');
    assert.deepStrictEqual(jetpack.read(path.join(outputDir, 'img.png'), 'buffer'), png);
  });

  test('idempotency: a second run writes and merges nothing', () => {
    const { defaultsDir, outputDir } = stage({
      'a.txt': 'a',
      // Blank line before the Custom marker matters: the merge protocol normalizes
      // to that shape, so a template without it gets one merge-write before stabilizing.
      '_.env': `${DEFAULT_MARKER}\nKEY=""\n\n${CUSTOM_MARKER}\n`,
      'config/app.json5': JSON5.stringify({ x: 1 }, null, 2),
    }, {});
    const config = {
      defaultsDir,
      outputDir,
      fileMap: {
        '_.env': { mergeLines: true },
        'config/app.json5': { merge: true },
      },
      logger: quiet,
    };

    applyDefaults(config);
    const second = applyDefaults(config);

    assert.strictEqual(second.written.length, 0);
    assert.strictEqual(second.merged.length, 0);
  });

  test('template rule renders through the one token renderer: a number prints, an object prints as JSON', () => {
    const { defaultsDir, outputDir } = stage({ 'wf.yml': 'v{{ v.n }} {{ v }}' }, {});

    applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'wf.yml': { template: { v: { n: 1 } } } },
      logger: quiet,
    });

    assert.strictEqual(jetpack.read(path.join(outputDir, 'wf.yml')), 'v1 {"n":1}');
  });

  test('retire rule: never scaffolds the file when the consumer lacks it', () => {
    const { defaultsDir, outputDir } = stage({ 'CLAUDE.md': 'framework doc' }, {});

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'CLAUDE.md': { retire: true } },
      logger: quiet,
    });

    assert.strictEqual(jetpack.exists(path.join(outputDir, 'CLAUDE.md')), false);
    assert.deepStrictEqual(result.removed, []);
    assert.deepStrictEqual(result.skipped, ['CLAUDE.md']);
  });

  test('retire rule: deletes a marker-less copy identical to the rendered template, pruning emptied dirs', () => {
    const { defaultsDir, outputDir } = stage({
      'docs/README.md': 'Docs for v{{ versions.node }}',
    }, {
      'docs/README.md': 'Docs for v22',
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'docs/**/*': { retire: true, template: { versions: { node: '22' } } } },
      logger: quiet,
    });

    assert.deepStrictEqual(result.removed, [path.join('docs', 'README.md')]);
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'docs')), false, 'emptied docs/ dir should be pruned');
  });

  test('retire rule: a marker-less copy the consumer edited is kept, with a warning', () => {
    const warnings = [];
    const { defaultsDir, outputDir } = stage({
      'CHANGELOG.md': '# CHANGELOG\n',
    }, {
      'CHANGELOG.md': '# CHANGELOG\n\n## 1.0.0\n- consumer release notes\n',
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'CHANGELOG.md': { retire: true } },
      logger: { ...quiet, warn: (m) => warnings.push(m) },
    });

    assert.deepStrictEqual(result.removed, []);
    assert.match(jetpack.read(path.join(outputDir, 'CHANGELOG.md')), /consumer release notes/);
    assert.ok(warnings.some((m) => m.includes('consumer content')), 'should warn to move consumer content to the brand root');
  });

  test('retire rule: marker files are judged by their Custom section (pristine boilerplate or whitespace-only = framework-owned)', () => {
    const template = `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\n\n## Project-specific notes\n\nAdd anything specific to THIS project here.\n`;
    const { defaultsDir, outputDir } = stage({
      'CLAUDE.md': template,
    }, {
      // Pristine boilerplate custom section — even with a STALE default section.
      'CLAUDE.md': `${DEFAULT_MARKER}\nold framework guidance\n\n${CUSTOM_MARKER}\n\n## Project-specific notes\n\nAdd anything specific to THIS project here.\n`,
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'CLAUDE.md': { retire: true } },
      logger: quiet,
    });

    assert.deepStrictEqual(result.removed, ['CLAUDE.md']);
    assert.strictEqual(jetpack.exists(path.join(outputDir, 'CLAUDE.md')), false);

    // Whitespace-only custom section is framework-owned too.
    const ws = stage({ 'CLAUDE.md': template }, {
      'CLAUDE.md': `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\n\n  \n`,
    });
    const wsResult = applyDefaults({
      defaultsDir: ws.defaultsDir,
      outputDir: ws.outputDir,
      fileMap: { 'CLAUDE.md': { retire: true } },
      logger: quiet,
    });
    assert.deepStrictEqual(wsResult.removed, ['CLAUDE.md']);
  });

  test('retire rule: a marker file with real consumer notes is kept, with a warning', () => {
    const warnings = [];
    const template = `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\n\n## Project-specific notes\n\nAdd anything specific to THIS project here.\n`;
    const { defaultsDir, outputDir } = stage({
      'CLAUDE.md': template,
    }, {
      'CLAUDE.md': `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\n\n## Project-specific notes\n\nOur deploy needs the VPN up.\n`,
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'CLAUDE.md': { retire: true } },
      logger: { ...quiet, warn: (m) => warnings.push(m) },
    });

    assert.deepStrictEqual(result.removed, []);
    assert.match(jetpack.read(path.join(outputDir, 'CLAUDE.md')), /VPN/);
    assert.ok(warnings.some((m) => m.includes('consumer content')));
  });

  test('retire rule: a marked copy of an unmarked template is the brand\'s, kept with a warning even with an empty Custom section', () => {
    const warnings = [];
    const marked = `${DEFAULT_MARKER}\nold framework guidance\n\n${CUSTOM_MARKER}\n`;
    const { defaultsDir, outputDir } = stage({
      'CLAUDE.md': '@AGENTS.md\n',
    }, {
      'CLAUDE.md': marked,
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'CLAUDE.md': { retire: true } },
      logger: { ...quiet, warn: (m) => warnings.push(m) },
    });

    assert.deepStrictEqual(result.removed, []);
    assert.strictEqual(jetpack.read(path.join(outputDir, 'CLAUDE.md')), marked);
    assert.ok(warnings.some((m) => m.includes('consumer content')));

    const same = stage({ 'CLAUDE.md': '@AGENTS.md\n' }, { 'CLAUDE.md': '@AGENTS.md\n' });
    const sameResult = applyDefaults({ defaultsDir: same.defaultsDir, outputDir: same.outputDir, fileMap: { 'CLAUDE.md': { retire: true } }, logger: quiet });
    assert.deepStrictEqual(sameResult.removed, ['CLAUDE.md'], 'a copy equal to the rendered template is still deleted');
  });

  test('retire rule: a consumer-authored file with NO framework markers is kept against a marker-less template', () => {
    const warnings = [];
    const { defaultsDir, outputDir } = stage({
      'CLAUDE.md': '@AGENTS.md\n',
    }, {
      'CLAUDE.md': '# Notes\n\nOur deploy needs the VPN up.\n',
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'CLAUDE.md': { retire: true } },
      logger: { ...quiet, warn: (m) => warnings.push(m) },
    });

    assert.deepStrictEqual(result.removed, []);
    assert.match(jetpack.read(path.join(outputDir, 'CLAUDE.md')), /VPN/);
    assert.ok(warnings.some((m) => m.includes('consumer content')));
  });

  test('overwrite:false keeps a marked file byte for byte when the template carries no markers', () => {
    const { defaultsDir, outputDir } = stage({
      'CLAUDE.md': '@AGENTS.md\n',
    }, {
      'CLAUDE.md': OLD_GENERATED_DOC,
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { '**/*': { overwrite: false } },
      logger: quiet,
    });

    assert.deepStrictEqual(result.skipped, ['CLAUDE.md']);
    assert.strictEqual(jetpack.read(path.join(outputDir, 'CLAUDE.md')), OLD_GENERATED_DOC);
  });

  test('overwrite:false still preserves a consumer file with no framework markers', () => {
    const { defaultsDir, outputDir } = stage({
      'CLAUDE.md': '@AGENTS.md\n',
    }, {
      'CLAUDE.md': '# Notes\n\nOur deploy needs the VPN up.\n',
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { '**/*': { overwrite: false } },
      logger: quiet,
    });

    assert.deepStrictEqual(result.skipped, ['CLAUDE.md']);
    assert.match(jetpack.read(path.join(outputDir, 'CLAUDE.md')), /VPN/);
  });

  test('retire rule: compares through the global transform (an untouched transformed copy is framework-owned)', () => {
    const { defaultsDir, outputDir } = stage({
      'docs/README.md': 'Docs for [site.name]',
    }, {
      'docs/README.md': 'Docs for Acme',
    });

    const result = applyDefaults({
      defaultsDir,
      outputDir,
      fileMap: { 'docs/**/*': { retire: true } },
      transform: (contents) => contents.replace('[site.name]', 'Acme'),
      logger: quiet,
    });

    assert.deepStrictEqual(result.removed, [path.join('docs', 'README.md')]);
  });
});
