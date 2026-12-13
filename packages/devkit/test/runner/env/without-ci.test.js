/**
 * withoutCI: a case runs with the CI flags lifted and gets them back as they
 * were, whether its body returns, throws, or settles a promise later. The real
 * process.env, set and restored by each case around the call it makes.
 */
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { describe, test, withEnv } = require('@omega.js/devkit/test');

const { withoutCI } = require('@omega.js/devkit/test/without-ci');

const FLAGS = ['CI', 'GITHUB_ACTIONS'];

/** Each flag set to `value` (undefined deletes it), as withEnv takes them. */
const flagsAt = (value) => Object.fromEntries(FLAGS.map((name) => [name, value]));

/** Which flags are present, and as what. */
const present = () => FLAGS.filter((name) => name in process.env).map((name) => `${name}=${process.env[name]}`);

describe('without-ci', () => {
  test('CI and GITHUB_ACTIONS set: both are absent inside fn and both are back after it', () => withEnv(flagsAt('true'), () => {
    let inside = null;
    const result = withoutCI(() => {
      inside = present();
      return 'answer';
    });

    assert.deepStrictEqual(inside, [], 'inside fn');
    assert.strictEqual(result, 'answer', 'fn\'s return comes back');
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'after fn');
  }));

  test('both absent before: both are still absent after fn, never an "undefined" string', () => withEnv(flagsAt(undefined), () => {
    withoutCI(() => {});

    assert.deepStrictEqual(present(), []);
  }));

  test('fn throws: both flags are restored and the error propagates', () => withEnv(flagsAt('true'), async () => {
    const boom = new Error('the case body failed');

    assert.throws(() => withoutCI(() => { throw boom; }), { message: /the case body failed/ });
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'after a sync throw');

    await assert.rejects(withoutCI(async () => { throw boom; }), { message: /the case body failed/ });
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'after an async rejection');
  }));

  test('fn returns a promise: the restore waits for it to settle', () => withEnv(flagsAt('true'), async () => {
    let afterAwait = null;
    const pending = withoutCI(async () => {
      await delay(10);
      afterAwait = present();
      return 'settled';
    });

    assert.deepStrictEqual(present(), [], 'still lifted while the promise is pending');
    assert.strictEqual(await pending, 'settled', 'the promise resolves to fn\'s value');
    assert.deepStrictEqual(afterAwait, [], 'lifted across fn\'s own await');
    assert.deepStrictEqual(present(), ['CI=true', 'GITHUB_ACTIONS=true'], 'restored once it settled');
  }));
});
