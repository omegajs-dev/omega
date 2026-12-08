/**
 * withoutCI: a case runs with the CI flags lifted and gets them back as they
 * were, whether its body returns, throws, or settles a promise later. The real
 * process.env, set and restored by each case around the call it makes.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { withoutCI } = require('@omega.js/devkit/test/without-ci');

const FLAGS = ['CI', 'GITHUB_ACTIONS'];

/** Set each flag to `value` (undefined deletes it), handing the shell's own back after the case. */
function setFlags(t, value) {
  const prior = FLAGS.map((name) => [name, process.env[name]]);
  t.after(() => {
    for (const [name, old] of prior) {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    }
  });
  for (const name of FLAGS) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Which flags are present, and as what. */
const present = () => FLAGS.filter((name) => name in process.env).map((name) => `${name}=${process.env[name]}`);

describe('without-ci', () => {
  test('CI and GITHUB_ACTIONS set: both are absent inside fn and both are back after it', (t) => {
    setFlags(t, 'true');

    let inside = null;
    const result = withoutCI(() => {
      inside = present();
      return 'answer';
    });

    assert.deepStrictEqual(inside, [], 'inside fn');
    assert.strictEqual(result, 'answer', 'fn\'s return comes back');
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'after fn');
  });

  test('both absent before: both are still absent after fn, never an "undefined" string', (t) => {
    setFlags(t, undefined);

    withoutCI(() => {});

    assert.deepStrictEqual(present(), []);
  });

  test('fn throws: both flags are restored and the error propagates', async (t) => {
    setFlags(t, 'true');
    const boom = new Error('the case body failed');

    assert.throws(() => withoutCI(() => { throw boom; }), { message: /the case body failed/ });
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'after a sync throw');

    await assert.rejects(withoutCI(async () => { throw boom; }), { message: /the case body failed/ });
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'after an async rejection');
  });

  test('fn returns a promise: the restore waits for it to settle', async (t) => {
    setFlags(t, 'true');

    let afterAwait = null;
    const pending = withoutCI(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      afterAwait = present();
      return 'settled';
    });

    assert.deepStrictEqual(present(), [], 'still lifted while the promise is pending');
    assert.strictEqual(await pending, 'settled', 'the promise resolves to fn\'s value');
    assert.deepStrictEqual(afterAwait, [], 'lifted across fn\'s own await');
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'restored once it settled');
  });
});
