// Build-layer tests for ensure-target's defaults scaffold: the REAL copyDefaults
// (@omega.js/desktop's file map, through devkit's defaults engine) into a temp consumer
// dir, checking the wiring: `_.` renames, `_mas/` archive skip, workflow templating,
// preserve-if-exists, marker merges, and idempotency.

const path = require('path');
const jetpack = require('fs-jetpack');

const build = require('../../dist/build.js');
const { renderSecretsBlock } = require('../../dist/vendor/config/env-delivery.js');
const { copyDefaults } = require('../../dist/commands/lib/ensure-target.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');
const { sectionMarkers } = require('../../dist/vendor/devkit/merge-line-files.js');
const package = build.getPackage('main');

const DEFAULT_MARKER = '# ========== Default Values ==========';
const CUSTOM_MARKER = '# ========== Custom Values ==========';

const { defaultMarker: MD_DEFAULT, customMarker: MD_CUSTOM } = sectionMarkers('README.md');

describe('defaults scaffold (devkit engine)', () => {
  test('fresh scaffold: `_.` renames, `_mas/` archive skipped, workflow YAML rendered', async () => {
    const tmp = mkTmp('desktop-defaults-');
    await copyDefaults(tmp);

    // No `.env` scaffolds: a target .env is a human-only override; keys live in the brand root
    // .env and every verb delivers them.
    assert.strictEqual(jetpack.exists(path.join(tmp, ENV_FILE)), false);
    assert.ok(jetpack.exists(path.join(tmp, '.gitignore')));
    // A standalone project root gets the same AGENTS.md a brand root does:
    // the manager import under Default, its notes under Custom. Claude Code reads
    // AGENTS.md natively, so no CLAUDE.md scaffolds beside it.
    assert.strictEqual(jetpack.read(path.join(tmp, 'AGENTS.md')), '<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\n');
    assert.strictEqual(jetpack.exists(path.join(tmp, 'CLAUDE.md')), false);
    assert.strictEqual(jetpack.exists(path.join(tmp, '_mas')), false);
    // `_`-prefixed FILENAMES are not archives: test/_init.js ships.
    assert.ok(jetpack.exists(path.join(tmp, 'test', '_init.js')));

    // Workflow rendered with @omega.js/desktop's pinned nodeRuntime; GitHub's `${{ }}` tokens survive.
    const workflow = jetpack.read(path.join(tmp, '.github', 'workflows', 'build.yml'));
    assert.ok(workflow.includes(String(package.omega.nodeRuntime)), `expected ${JSON.stringify(workflow)} to include ${JSON.stringify(String(package.omega.nodeRuntime))}`);
    assert.ok(!workflow.includes('{{ versions'), `expected ${JSON.stringify(workflow)} not to include ${JSON.stringify('{{ versions')}`);
  });

  // GitHub runs workflows from the repo ROOT only, so a per-target copy would never
  // fire and its secrets block would render into a dead file. Every framework
  // composes its workflow into the brand root.
  test('brand target scaffolds NO per-target .github/: its CI composes into the brand root (#265)', async () => {
    const tmp = mkTmp('desktop-defaults-');
    const brandRoot = path.join(tmp, 'brand');
    jetpack.write(path.join(brandRoot, 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const targetDir = path.join(brandRoot, 'targets', 'desktop');
    jetpack.dir(targetDir);

    await copyDefaults(targetDir);

    assert.strictEqual(jetpack.exists(path.join(targetDir, '.github')), false);

    const composed = path.join(brandRoot, '.github', 'workflows', 'desktop-build.yml');
    assert.strictEqual(jetpack.exists(composed), 'file');

    const contents = jetpack.read(composed);
    // Runs from the repo root, scoped to this target
    assert.ok(contents.includes('working-directory: targets/desktop'), `expected ${JSON.stringify(contents)} to include ${JSON.stringify('working-directory: targets/desktop')}`);
    // The template pass runs on the COMPOSED copy too: the generated env
    // block is there, and no raw token survives: the composed file is the
    // only one CI executes, so an unrendered token would break every build.
    assert.ok(contents.includes(renderSecretsBlock('desktop', { indent: '  ' })), `expected ${JSON.stringify(contents)} to include ${JSON.stringify(renderSecretsBlock('desktop', { indent: '  ' }))}`);
    assert.ok(!contents.includes('{{ githubSecrets }}'), `expected ${JSON.stringify(contents)} not to include ${JSON.stringify('{{ githubSecrets }}')}`);
    assert.ok(contents.includes(String(package.omega.nodeRuntime)), `expected ${JSON.stringify(contents)} to include ${JSON.stringify(String(package.omega.nodeRuntime))}`);
    assert.ok(!contents.includes('{{ versions'), `expected ${JSON.stringify(contents)} not to include ${JSON.stringify('{{ versions')}`);

    // Idempotent: a rerun updates that one file, never adds another.
    await copyDefaults(targetDir);
    assert.deepStrictEqual(jetpack.list(path.join(brandRoot, '.github', 'workflows')), ['desktop-build.yml']);
  });

  test('preserve-if-exists: consumer files are never overwritten', async () => {
    const tmp = mkTmp('desktop-defaults-');
    jetpack.write(path.join(tmp, 'src', 'main.js'), '// consumer-owned main');
    await copyDefaults(tmp);

    assert.strictEqual(jetpack.read(path.join(tmp, 'src', 'main.js')), '// consumer-owned main');
  });

  test('.gitignore re-scaffold: custom lines survive the marker merge', async () => {
    const tmp = mkTmp('desktop-defaults-');
    jetpack.write(
      path.join(tmp, '.gitignore'),
      `${DEFAULT_MARKER}\nuser-added-dir/\n\n${CUSTOM_MARKER}\nmy-secret-dir/\n`
    );
    await copyDefaults(tmp);

    const gitignore = jetpack.read(path.join(tmp, '.gitignore'));
    const customPart = gitignore.slice(gitignore.indexOf(CUSTOM_MARKER));
    assert.ok(customPart.includes('my-secret-dir/'), `expected ${JSON.stringify(customPart)} to include ${JSON.stringify('my-secret-dir/')}`);
    // The framework block is completely managed: a line inside it that
    // @omega.js/desktop's defaults do not carry leaves the file. Lines the
    // consumer owns go below the Custom marker.
    assert.ok(!gitignore.includes('user-added-dir/'), `expected ${JSON.stringify(gitignore)} not to include ${JSON.stringify('user-added-dir/')}`);
  });

  test('config/certs/: the target .gitignore hides the material and tracks the README (#913)', async () => {
    const { spawnSync } = require('child_process');

    const tmp = mkTmp('desktop-defaults-');
    await copyDefaults(tmp);

    const gitignore = jetpack.read(path.join(tmp, '.gitignore'));
    const defaultPart = gitignore.slice(0, gitignore.indexOf(CUSTOM_MARKER));
    assert.ok(defaultPart.includes('config/certs/*'), `expected ${JSON.stringify(defaultPart)} to include ${JSON.stringify('config/certs/*')}`);
    assert.ok(defaultPart.includes('!config/certs/README.md'), `expected ${JSON.stringify(defaultPart)} to include ${JSON.stringify('!config/certs/README.md')}`);
    // The framework section is a file consumers edit, and the dotfiles emdash
    // hook bounces one (built by code point so this file carries none either).
    assert.ok(!defaultPart.includes(String.fromCharCode(0x2014)), `expected ${JSON.stringify(defaultPart)} not to include ${JSON.stringify(String.fromCharCode(0x2014))}`);

    // The README the scaffold writes says the target .gitignore is what
    // hides this directory, so no sibling .gitignore ships beside it.
    assert.strictEqual(jetpack.exists(path.join(tmp, 'config', 'certs', 'README.md')), 'file');
    assert.strictEqual(jetpack.exists(path.join(tmp, 'config', 'certs', '.gitignore')), false);

    // git is the only authority on this: prove it against a real repo.
    jetpack.write(path.join(tmp, 'config', 'certs', 'foo.p12'), 'not a real cert');
    spawnSync('git', ['init', '-q'], { cwd: tmp });
    const ignored = (file) => spawnSync('git', ['check-ignore', '-q', file], { cwd: tmp }).status === 0;

    assert.strictEqual(ignored('config/certs/README.md'), false);
    assert.strictEqual(ignored('config/certs/foo.p12'), true);
  });

  test('config/certs/: a target scaffolded before #913 converges on the next verb run', async () => {
    // Three leftovers each keep the README hidden, so the next verb run heals
    // all three: the old `config/certs/` line (the marker merge DROPS it with
    // the rest of the retired framework block), the sibling `.gitignore` (a
    // nested ignore file beats the parent), and the README's sentence citing it.
    const tmp = mkTmp('desktop-defaults-');
    const sibling = path.join(tmp, 'config', 'certs', '.gitignore');
    const readme = path.join(tmp, 'config', 'certs', 'README.md');

    jetpack.write(
      path.join(tmp, '.gitignore'),
      `${DEFAULT_MARKER}\n.env\nconfig/certs/\n*.p12\n\n${CUSTOM_MARKER}\nmy-secret-dir/\n`
    );
    jetpack.write(sibling, '*\n!.gitignore\n');
    jetpack.write(readme, '# `config/certs/`\n\nThe `.gitignore` beside this file ignores everything it holds.\n');

    await copyDefaults(tmp);

    const gitignore = jetpack.read(path.join(tmp, '.gitignore'));
    assert.strictEqual(gitignore.split('\n').some((line) => line.trim() === 'config/certs/'), false);
    const defaultHalf = gitignore.slice(0, gitignore.indexOf(CUSTOM_MARKER));
    assert.ok(defaultHalf.includes('config/certs/*'), `expected ${JSON.stringify(defaultHalf)} to include ${JSON.stringify('config/certs/*')}`);
    assert.ok(defaultHalf.includes('!config/certs/README.md'), `expected ${JSON.stringify(defaultHalf)} to include ${JSON.stringify('!config/certs/README.md')}`);
    assert.ok(gitignore.includes('my-secret-dir/'), `expected ${JSON.stringify(gitignore)} to include ${JSON.stringify('my-secret-dir/')}`);
    assert.strictEqual(jetpack.exists(sibling), false);
    const readmeText = jetpack.read(readme);
    assert.ok(readmeText.includes("The target's `.gitignore` ignores everything here except this file"), `expected ${JSON.stringify(readmeText)} to include ${JSON.stringify("The target's `.gitignore` ignores everything here except this file")}`);

    // Anything else in that sibling is the consumer's, and is never destroyed.
    jetpack.write(sibling, '*\n!.gitignore\n!my-own-note.txt\n');
    await copyDefaults(tmp);
    assert.strictEqual(jetpack.exists(sibling), 'file');
  });

  // The framework owns the Default section of test/README.md, so a stale
  // one is rewritten from the source; the project's own notes under the
  // Custom marker are kept verbatim.
  test('test/README.md: the framework section heals to the source, the Custom section stays', async () => {
    const tmp = mkTmp('desktop-defaults-');
    await copyDefaults(tmp);
    const readme = path.join(tmp, 'test', 'README.md');
    const fresh = jetpack.read(readme);
    const custom = "## This project's suites\n\n- `build/notes.test.js`: our notes.\n";

    jetpack.write(readme, `${MD_DEFAULT}\n# Project tests\n\nAn older framework text.\n\n${MD_CUSTOM}\n${custom}`);
    await copyDefaults(tmp);

    assert.strictEqual(jetpack.read(readme), `${fresh}${custom}`);
  });

  test('converges: after the first re-run the tree is stable', async () => {
    const tmp = mkTmp('desktop-defaults-');
    // Run 1 scaffolds; run 2 is the first merge pass, which normalizes marker
    // files whose template carries a preamble ABOVE the Default marker (the
    // protocol moves it below). Stable from then on.
    await copyDefaults(tmp);
    await copyDefaults(tmp);
    const snapshot = jetpack.inspectTree(tmp, { checksum: 'md5' });
    await copyDefaults(tmp);

    assert.strictEqual(JSON.stringify(jetpack.inspectTree(tmp, { checksum: 'md5' })), JSON.stringify(snapshot));
  });

  test('brand target scaffolds NO config file (cp121c/cp122d: brand targets.* is the home; local file = standalone escape hatch)', async () => {
    const tmp = mkTmp('desktop-defaults-');
    jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const targetDir = path.join(tmp, 'brand', 'targets', 'desktop');
    jetpack.dir(targetDir);

    // Fresh scaffold AND reruns: the local config never appears (the old
    // targets-only seed kept resurrecting deleted local files)
    await copyDefaults(targetDir);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'config', 'omega.json5')), false);

    await copyDefaults(targetDir);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'config', 'omega.json5')), false);
  });

  test('an old-template AGENTS.md converges, keeping the consumer notes under the Custom marker', async () => {
    const tmp = mkTmp('desktop-defaults-');
    jetpack.write(path.join(tmp, 'AGENTS.md'),
      `${DEFAULT_MARKER}\n# OMEGA Desktop consumer project\nframework guidance\n\n${CUSTOM_MARKER}\n\n## Project-specific notes\n\nAdd anything specific to THIS project here. Edits below this line are preserved across framework re-syncs.\n\nOur deploy needs the VPN up.\n`);
    const warnings = [];
    const applied = await copyDefaults(tmp, { log: () => {}, warn: (m) => warnings.push(m), error: () => {} });

    assert.strictEqual(jetpack.read(path.join(tmp, 'AGENTS.md')), '<!-- ========== Default Values ========== -->\n@node_modules/@omega.js/manager/AGENTS.md\n\n<!-- ========== Custom Values ========== -->\nOur deploy needs the VPN up.\n');
    assert.ok(applied.merged.includes('AGENTS.md'), `expected ${JSON.stringify(applied.merged)} to include ${JSON.stringify('AGENTS.md')}`);
    assert.strictEqual(warnings.some((m) => m.includes('Converged AGENTS.md')), true);
  });

  test('brand target scaffolds NO per-target docs (brand doc unification: the brand root is the doc home)', async () => {
    const tmp = mkTmp('desktop-defaults-');
    jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    const targetDir = path.join(tmp, 'brand', 'targets', 'desktop');
    jetpack.dir(targetDir);

    await copyDefaults(targetDir);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'AGENTS.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CLAUDE.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CHANGELOG.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'docs')), false);
    // The non-doc defaults still land.
    assert.ok(jetpack.exists(path.join(targetDir, '.gitignore')));
  });

  test('brand setup sweeps framework-owned per-target docs, preserves consumer content with a warning', async () => {
    const tmp = mkTmp('desktop-defaults-');
    const targetDir = path.join(tmp, 'brand', 'targets', 'desktop');
    jetpack.dir(targetDir);

    // Standalone scaffold first (no brand config yet): per-target docs land.
    await copyDefaults(targetDir);
    assert.ok(jetpack.exists(path.join(targetDir, 'AGENTS.md')));

    // Wrap it in a brand monorepo: the next setup sweeps the untouched docs.
    jetpack.write(path.join(tmp, 'brand', 'config', 'omega.json5'), "{ brand: { id: 'acme', name: 'Acme' } }\n");
    await copyDefaults(targetDir);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'AGENTS.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CLAUDE.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'CHANGELOG.md')), false);
    assert.strictEqual(jetpack.exists(path.join(targetDir, 'docs')), false);

    // Consumer content is never destroyed: real notes below the Custom marker keep the file.
    jetpack.write(path.join(targetDir, 'AGENTS.md'),
      `${DEFAULT_MARKER}\nframework guidance\n\n${CUSTOM_MARKER}\nOur deploy needs the VPN up.\n`);
    await copyDefaults(targetDir);
    const agents = jetpack.read(path.join(targetDir, 'AGENTS.md'));
    assert.ok(agents.includes('VPN'), `expected ${JSON.stringify(agents)} to include ${JSON.stringify('VPN')}`);
  });
});
