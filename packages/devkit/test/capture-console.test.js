/**
 * `captureConsole(t, methods)` from the door: inside the case it captured, each
 * named console method's calls land in the answered lines, in call order, and
 * once that case ends each method is the function it was before.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole, silenceConsole } = require('@omega.js/devkit/test');

const METHODS = ['log', 'info', 'warn', 'error'];

/** Each console method as it is now, to compare against after a case. */
const snapshot = () => Object.fromEntries(METHODS.map((method) => [method, console[method]]));

describe('captureConsole', () => {
  test('captures console.log by default and puts it back after the case', async (t) => {
    // Recorders under the helper: a call that got past it would land here.
    const under = Object.fromEntries(METHODS.map((method) => [method, t.mock.method(console, method, () => {})]));
    let lines;

    await t.test('the captured case', (inner) => {
      lines = captureConsole(inner);
      console.log('first', 2, undefined);
      console.log();
      console.warn('a warning');
    });

    assert.deepStrictEqual(lines, ['first 2 undefined', '']);
    assert.strictEqual(console.log, under.log, 'console.log is back as it was');
    assert.strictEqual(under.log.mock.callCount(), 0, 'console.log reached past the helper');
    assert.strictEqual(under.warn.mock.callCount(), 1, 'console.warn was captured though it was not named');
  });

  test('captures every named method into one list, in call order', async (t) => {
    t.mock.method(console, 'info', () => {});
    let lines;

    await t.test('the captured case', (inner) => {
      lines = captureConsole(inner, ['log', 'error']);
      console.log('one');
      console.error('two');
      console.info('not named');
      console.log('three');
    });

    assert.deepStrictEqual(lines, ['one', 'two', 'three']);
  });

  test('two captures and a silencer in one case each work and leave the console as it was', async (t) => {
    const before = snapshot();
    let all;
    let errors;

    await t.test('the case captured twice and silenced', (inner) => {
      silenceConsole(inner);
      all = captureConsole(inner, ['log', 'error']);
      errors = captureConsole(inner, ['error']);
      silenceConsole(inner);
      console.log('a line');
      console.error('an error');
    });

    assert.deepStrictEqual(all, ['a line', 'an error']);
    assert.deepStrictEqual(errors, ['an error']);
    for (const method of METHODS) assert.strictEqual(console[method], before[method], `console.${method} is back as it was`);
  });
});
