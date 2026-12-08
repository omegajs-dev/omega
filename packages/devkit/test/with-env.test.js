/**
 * `withEnv` against the real process: the named vars hold inside `fn`, for a
 * sync, async or throwing body, and each is back as it was afterwards.
 */
const assert = require('node:assert/strict');
const { describe, test, run } = require('@omega.js/devkit/test');

const { withEnv, applyEnv } = require('../src/test/with-env.js');

// The two vars this file sets, as the live process holds them.
function seen() {
  return [process.env.OMEGA_WITH_SET, process.env.OMEGA_WITH_CLEAR];
}

describe('withEnv', () => {
  test('sets and deletes the named vars inside fn, and puts each back after', () => {
    delete process.env.OMEGA_WITH_SET;
    process.env.OMEGA_WITH_CLEAR = 'before';
    try {
      const inside = withEnv({ OMEGA_WITH_SET: 'set', OMEGA_WITH_CLEAR: undefined }, () => {
        assert.strictEqual('OMEGA_WITH_CLEAR' in process.env, false);
        return seen();
      });

      assert.deepStrictEqual(inside, ['set', undefined]);
      assert.deepStrictEqual(seen(), [undefined, 'before']);
      assert.strictEqual('OMEGA_WITH_SET' in process.env, false);
    } finally {
      delete process.env.OMEGA_WITH_CLEAR;
    }
  });

  test('an async fn keeps the vars until its promise settles', async () => {
    delete process.env.OMEGA_WITH_SET;
    const pending = withEnv({ OMEGA_WITH_SET: 'async' }, async () => {
      await new Promise((resolve) => setImmediate(resolve));
      return process.env.OMEGA_WITH_SET;
    });

    assert.strictEqual(process.env.OMEGA_WITH_SET, 'async');
    assert.strictEqual(await pending, 'async');
    assert.strictEqual('OMEGA_WITH_SET' in process.env, false);
  });

  test('a throwing fn puts the vars back and the error reaches the caller', () => {
    process.env.OMEGA_WITH_SET = 'kept';
    try {
      assert.throws(() => withEnv({ OMEGA_WITH_SET: 'thrown' }, () => { throw new Error('boom'); }), { message: /boom/ });
      assert.strictEqual(process.env.OMEGA_WITH_SET, 'kept');
    } finally {
      delete process.env.OMEGA_WITH_SET;
    }
  });

  test('applyEnv sets and deletes the named vars at once, and its restore puts each back', () => {
    delete process.env.OMEGA_WITH_SET;
    process.env.OMEGA_WITH_CLEAR = 'before';
    try {
      const restore = applyEnv({ OMEGA_WITH_SET: 'set', OMEGA_WITH_CLEAR: undefined });
      assert.deepStrictEqual(seen(), ['set', undefined]);
      assert.strictEqual('OMEGA_WITH_CLEAR' in process.env, false);

      restore();
      assert.deepStrictEqual(seen(), [undefined, 'before']);
      assert.strictEqual('OMEGA_WITH_SET' in process.env, false);
    } finally {
      delete process.env.OMEGA_WITH_CLEAR;
    }
  });

  test('a child spawned inside fn sees the set value', () => {
    const script = 'process.stdout.write(String(process.env.OMEGA_WITH_SET))';
    const child = withEnv({ OMEGA_WITH_SET: 'child' }, () => run(process.execPath, ['-e', script]).stdout);

    assert.strictEqual(child, 'child');
  });
});
