/**
 * The build's config contract: a FATAL config-validation finding stops
 * `omega build`, and the process it ran in exits NON-ZERO. A retired key is
 * the canonical fatal — renamed outright, so nothing reads the old name and
 * the settings under it are silently lost — and a build that printed the
 * findings, produced no usable output and still exited 0 reads as SUCCESS to
 * CI and to every scripted caller
 * ([#426](https://github.com/Omega-JS-Stack/omega/issues/426)).
 *
 * Driven against a real temp consumer with the real command, and once through
 * the real bin as its own process — the exit code IS the contract, and only a
 * spawned process can prove it.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/web/test');
const { webTarget, WEB, RETIRED_KEY_CONFIG } = require('./lib/web-target.js');

const build = require('../dist/commands/build.js');

// A temp web target whose config carries ONE retired key: the rest of the tree is
// a valid target, so nothing but that finding can fail the build. `extraFiles` are written over these.
function consumer(extraFiles) {
  return webTarget({ 'config/omega.json5': RETIRED_KEY_CONFIG, 'src/index.md': '# home', ...extraFiles }, 'omega-web-build-config-');
}

describe('build-config-fatal', () => {
  test('build: a retired config key is fatal: the command refuses, it never warns and builds', async (t) => {
    const root = consumer();
    const previous = process.cwd();
    process.chdir(root);
    t.after(() => process.chdir(previous));

    await assert.rejects(build({ logFile: false }), { message: /config\/omega\.json5 is invalid:[\s\S]*payment\.processors\.stripe is not a key the schema declares/ }, 'the finding comes back as a thrown fatal, not a printed warning');

    assert.strictEqual(fs.existsSync(path.join(root, 'dist')), false, 'a refused build writes no output');
  });

  test('bin: `omega build` exits non-zero on a fatal config finding (real process, real bin)', () => {
    const root = consumer();

    const run = spawnSync(process.execPath, [path.join(WEB, 'bin', 'omega'), 'build'], {
      cwd: root,
      stdio: 'pipe',
      encoding: 'utf8',
    });

    const output = `${run.stdout}${run.stderr}`;
    assert.match(output, /payment\.processors\.stripe is not a key the schema declares/, 'the finding is printed');
    assert.notStrictEqual(run.status, 0, 'CI and scripted callers must read the run as a failure');
    assert.strictEqual(fs.existsSync(path.join(root, 'dist')), false, 'a refused build writes no output');
  });

  /**
   * The environment overlay is part of the build's config: `omega build` IS the
   * production build, so it names `production` and the
   * `config/omega.production.json5` beside the base composes, on a machine whose
   * own ambient answer is `development`. Proven the way this file proves
   * everything else about the build's config: a retired key in the file that
   * composes is fatal, and the base here is clean, so only the overlay can throw.
   */
  test('build: the PRODUCTION overlay composes, never the machine ambient one (#856)', async (t) => {
    const root = consumer({
      'config/omega.json5': `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
  targets: { web: { type: 'web' } },
}`,
      'config/omega.production.json5': `{ payment: { processors: { stripe: {} } } }`,
      'config/omega.development.json5': `{ theme: { id: 'classy' } }`,
    });
    const previous = process.cwd();
    process.chdir(root);
    t.after(() => process.chdir(previous));

    // This machine says `development`, the way a terminal running a local build
    // does. The lane still builds for production, which is the whole point.
    t.after(applyEnv({ OMEGA_ENVIRONMENT: undefined, ENVIRONMENT: 'development' }));

    await assert.rejects(build({ logFile: false }), { message: /config\/omega\.json5 is invalid:[\s\S]*payment\.processors\.stripe is not a key the schema declares/ }, 'the production overlay is a layer of the build config, so its retired key refuses the build');
  });
});
