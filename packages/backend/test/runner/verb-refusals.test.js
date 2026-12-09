/**
 * `omega test` on a backend target refuses each retired scope word and runner
 * flag by name before any work: no stage, no emulator, no suite. Each run is
 * the real verb in a scratch target, as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, SPAWN_DEADLINE } = require('@omega.js/backend/test');
const { backendTarget, runVerb, MARK_SUITE } = require('./_backend-target.js');

const REFUSED = [
  ['--layer=emulator', '--layer'],
  ['--reporter=json', '--reporter'],
  ['--isolation=process', '--isolation'],
  ['--root=test', '--root'],
  ['--log=out.log', '--log'],
  ['--offline test/mark.test.js', '--offline'],
  ['--seed-campaigns test/mark.test.js', '--seed-campaigns'],
  ['framework:', 'framework:'],
  ['project:', 'project:'],
  ['brand:', 'brand:'],
  ['full:', 'full:'],
  ['mgr:', 'mgr:'],
  ['backend:', 'backend:'],
  ['backend:routes', 'backend:routes'],
];

describe('omega test on a backend target', () => {
  test('a scope word or a retired runner flag is refused by name, and nothing runs', { timeout: SPAWN_DEADLINE * REFUSED.length }, async () => {
    const dir = backendTarget({ 'test/mark.test.js': MARK_SUITE });

    for (const [arg, name] of REFUSED) {
      // A refusal comes before any work, so one spawn deadline bounds it.
      const result = await runVerb(dir, arg.split(' '), { deadline: SPAWN_DEADLINE });
      assert.strictEqual(result.status, 1, `${arg} is refused\n${result.output}`);
      assert.ok(result.output.includes(name), `the refusal names ${name}\n${result.output}`);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${arg} staged nothing, so booted no emulator`);
      assert.ok(!fs.existsSync(path.join(dir, 'suite-ran.txt')), `${arg} ran no suite`);
    }
  });
});
