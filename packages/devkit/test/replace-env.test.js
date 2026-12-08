/**
 * `replaceEnv` against the real process: afterwards `process.env` holds
 * exactly the given set, and a child spawned after it sees that same set.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { spawnSync } = require('node:child_process');

const { replaceEnv } = require('../src/test/replace-env.js');

// The names a child sees in its own env, for the two this file sets.
function childSees() {
  const script = 'process.stdout.write(JSON.stringify([process.env.OMEGA_REPLACE_KEEP, process.env.OMEGA_REPLACE_DROP]))';
  return JSON.parse(spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout);
}

describe('replaceEnv', () => {
  test('process.env holds exactly the given set, and a later child sees it', () => {
    const saved = { ...process.env };
    process.env.OMEGA_REPLACE_DROP = 'stale';
    try {
      const next = { ...saved, OMEGA_REPLACE_KEEP: 'kept' };
      replaceEnv(next);

      assert.deepStrictEqual(Object.keys(process.env).sort(), Object.keys(next).sort());
      assert.deepStrictEqual(childSees(), ['kept', null]);
    } finally {
      replaceEnv(saved);
    }
    assert.strictEqual(process.env.OMEGA_REPLACE_KEEP, undefined);
  });
});
