/**
 * `ownEnv`: a copy that holds the named vars and leaves the process alone.
 * `changedEnvNames`: what the process holds at another value than a copy. Then
 * `withEnv` and `applyEnv` against the real process: each named var holds for its
 * span and is back as it was after it. Those calls change `process.env` because
 * that change is what they are for, so no own copy can stand in.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, changedEnvNames, run } = require('@omega.js/devkit/test');

const { withEnv, applyEnv } = require('../../../src/test/with-env.js');
const { isCI } = require('../../../src/ci.js');

// The shell the ownEnv cases copy from, a runner's: set once for this file's whole process.
applyEnv({ CI: 'true', GITHUB_ACTIONS: 'true', OMEGA_OWN_SET: undefined, OMEGA_OWN_CLEARED: 'shell' });

describe('ownEnv', () => {
  test('the copy holds a var it is given, has no name for one given undefined, and process.env is unchanged', () => {
    const before = { ...process.env };

    const env = ownEnv({ OMEGA_OWN_SET: '1', OMEGA_OWN_CLEARED: undefined });

    assert.strictEqual(env.OMEGA_OWN_SET, '1');
    assert.strictEqual('OMEGA_OWN_CLEARED' in env, false);
    assert.strictEqual(env.PATH, process.env.PATH, 'every other name rides along');
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('a list of names removes each, so isCI of the copy is false on a runner', () => {
    assert.strictEqual(isCI(process.env), true, 'this process is a runner, or the case proves nothing');

    assert.strictEqual(isCI(ownEnv(['CI', 'GITHUB_ACTIONS'])), false);
  });
});

describe('changedEnvNames', () => {
  test('names each var set, changed or removed since the copy, and no other', () => {
    const before = { ...process.env };

    const changed = withEnv({ OMEGA_OWN_SET: '1', CI: 'changed', OMEGA_OWN_CLEARED: undefined }, () => changedEnvNames(before));

    assert.deepStrictEqual(changed.sort(), ['CI', 'OMEGA_OWN_CLEARED', 'OMEGA_OWN_SET']);
  });
});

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

  test('two applyEnv layers on one name, undone oldest first, end at the original', () => {
    process.env.OMEGA_WITH_LAYER_OLDEST = 'original';
    try {
      const undoFirst = applyEnv({ OMEGA_WITH_LAYER_OLDEST: 'first' });
      const undoSecond = applyEnv({ OMEGA_WITH_LAYER_OLDEST: 'second' });

      undoFirst();
      assert.strictEqual(process.env.OMEGA_WITH_LAYER_OLDEST, 'second', 'the newer layer is still in force');
      undoSecond();
      assert.strictEqual(process.env.OMEGA_WITH_LAYER_OLDEST, 'original');
    } finally {
      delete process.env.OMEGA_WITH_LAYER_OLDEST;
    }
  });

  test('two applyEnv layers on one name, undone newest first, end at the original', () => {
    process.env.OMEGA_WITH_LAYER_NEWEST = 'original';
    try {
      const undoFirst = applyEnv({ OMEGA_WITH_LAYER_NEWEST: 'first' });
      const undoSecond = applyEnv({ OMEGA_WITH_LAYER_NEWEST: 'second' });

      undoSecond();
      assert.strictEqual(process.env.OMEGA_WITH_LAYER_NEWEST, 'first', 'the older layer shows again');
      undoFirst();
      assert.strictEqual(process.env.OMEGA_WITH_LAYER_NEWEST, 'original');
    } finally {
      delete process.env.OMEGA_WITH_LAYER_NEWEST;
    }
  });

  test('two applyEnv layers on an absent name leave it absent, undone in either order', () => {
    delete process.env.OMEGA_WITH_LAYER_ABSENT;
    for (const order of ['oldest first', 'newest first']) {
      const undoFirst = applyEnv({ OMEGA_WITH_LAYER_ABSENT: 'first' });
      const undoSecond = applyEnv({ OMEGA_WITH_LAYER_ABSENT: 'second' });
      const undos = order === 'oldest first' ? [undoFirst, undoSecond] : [undoSecond, undoFirst];

      undos.forEach((undo) => undo());
      assert.strictEqual('OMEGA_WITH_LAYER_ABSENT' in process.env, false, `undone ${order}`);
    }
  });

  test('applyEnv given a list of names clears each, and its restore puts each back', () => {
    process.env.OMEGA_WITH_LIST_A = 'a';
    process.env.OMEGA_WITH_LIST_B = 'b';
    try {
      const restore = applyEnv(['OMEGA_WITH_LIST_A', 'OMEGA_WITH_LIST_B']);
      assert.strictEqual('OMEGA_WITH_LIST_A' in process.env, false);
      assert.strictEqual('OMEGA_WITH_LIST_B' in process.env, false);

      restore();
      assert.deepStrictEqual([process.env.OMEGA_WITH_LIST_A, process.env.OMEGA_WITH_LIST_B], ['a', 'b']);
    } finally {
      delete process.env.OMEGA_WITH_LIST_A;
      delete process.env.OMEGA_WITH_LIST_B;
    }
  });

  test('a child spawned inside fn sees the set value', () => {
    const script = 'process.stdout.write(String(process.env.OMEGA_WITH_SET))';
    const child = withEnv({ OMEGA_WITH_SET: 'child' }, () => run(process.execPath, ['-e', script]).stdout);

    assert.strictEqual(child, 'child');
  });
});
