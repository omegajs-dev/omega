/**
 * `silenceConsole(t)` from the door: inside the case it silenced, `log`,
 * `info`, `warn` and `error` reach nothing and record their calls; once that
 * case ends, each is the function it was before.
 */
const assert = require('node:assert/strict');
const { describe, test, silenceConsole } = require('@omega.js/devkit/test');

const METHODS = ['log', 'info', 'warn', 'error'];

describe('silenceConsole', () => {
  test('silences the four methods for the case and puts each back after it', async (t) => {
    // Recorders under the helper: a call that got past it would land here.
    const under = Object.fromEntries(METHODS.map((method) => [method, t.mock.method(console, method, () => {})]));

    await t.test('the silenced case', (inner) => {
      silenceConsole(inner);
      for (const method of METHODS) console[method](`${method} line`);

      for (const method of METHODS) {
        assert.deepStrictEqual(console[method].mock.calls.map((call) => call.arguments), [[`${method} line`]]);
      }
    });

    for (const method of METHODS) {
      assert.strictEqual(console[method], under[method], `console.${method} is back as it was`);
      assert.strictEqual(under[method].mock.callCount(), 0, `console.${method} reached past the helper`);
    }
  });

  test('a second call in the same case still leaves each method as it was after the case', async (t) => {
    const before = Object.fromEntries(METHODS.map((method) => [method, console[method]]));

    await t.test('the case silenced twice', (inner) => {
      silenceConsole(inner);
      silenceConsole(inner);
    });

    for (const method of METHODS) assert.strictEqual(console[method], before[method], `console.${method} is back as it was`);
  });
});
