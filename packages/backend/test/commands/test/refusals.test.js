/**
 * `omega test` on a backend target refuses a prefix word, a retired or mistyped
 * flag, an unknown `--scope`, a `--target`, a pool width but its one, and a `--lane`
 * beside a scope other than the framework's, by name before any work: no stage, no
 * emulator, no suite; the package's own run refuses `--scope` and the flags alike.
 * Each run is the real verb, as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/backend/test');
const { backendTarget, runVerb, MARK_SUITE } = require('../../lib/_backend-target.js');

// The backend package: its own run starts here.
const BACKEND = path.resolve(__dirname, '..', '..', '..');

// The verb reads devkit's one reader, whose suite holds every word and flag; one of each proves the wiring.
const REFUSED = [
  ['--layer=emulator', ['--layer', '--target', '--scope', '--filter']],
  ['--offline test/mark.test.js', ['--offline', '--target', '--scope', '--filter']],
  ['backend:routes', ['backend:', '--scope']],
  ['--scope=other', ['--scope', 'brand', 'framework', 'all']],
  ['--target=backend', ['--target', 'brand root']],
  ['--lane=stripe-live --scope=brand', ['--lane=stripe-live', 'drop --scope=brand']],
  ['--fliter=x', ['refuses --fliter', '--filter=<text>']],
  ['--pool=2', ['--pool=2', 'the one width is --pool=1']],
];

describe('omega test on a backend target', () => {
  test('the package\'s own run refuses --scope, an unknown flag and a second pool width by name, and runs nothing', { timeout: SPAWN_TIMEOUT * 3 }, async () => {
    for (const [flag, refusal] of [
      ['--scope=brand', 'refuses --scope in a framework package\'s own run'],
      ['--fliter=x', 'refuses --fliter'],
      ['--pool=2', 'the one width is --pool=1'],
    ]) {
      const result = await runVerb(BACKEND, [flag, 'test/runtime/sanitize.test.js'], { timeout: SPAWN_TIMEOUT });

      assert.strictEqual(result.status, 1, result.output);
      assert.ok(result.output.includes(refusal), result.output);
      assert.ok(!result.output.includes('strips-script-tags'), `no suite ran\n${result.output}`);
    }
  });

  test('a prefix word, a retired or mistyped flag, an unknown --scope, a --target, a second pool width or a laned brand scope is refused by name with what to type, and nothing runs', { timeout: SPAWN_TIMEOUT * REFUSED.length }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE });

    for (const [arg, names] of REFUSED) {
      // A refusal comes before any work, so one spawn timeout bounds it.
      const result = await runVerb(dir, arg.split(' '), { timeout: SPAWN_TIMEOUT });
      assert.strictEqual(result.status, 1, `${arg} is refused\n${result.output}`);
      for (const name of names) assert.ok(result.output.includes(name), `the ${arg} refusal names ${name}\n${result.output}`);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${arg} staged nothing, so booted no emulator`);
      assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), `${arg} ran no suite`);
    }
  });
});
