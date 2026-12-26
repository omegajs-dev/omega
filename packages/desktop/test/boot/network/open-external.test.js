// The booted app hands no address to the developer's browser in a test run: the
// boot harness replaces shell.openExternal before any case, and the replacement
// settles and prints the address's origin alone, since a path can carry a token.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('shell.openExternal in the booted app (boot)', () => {
  inApp('boot', ({ test, frameworkDistRoot, require }) => {
    test('the real shell.openExternal settles, opens nothing and prints the origin alone', async () => {
      // The case travels as text, so the helper is reached from the framework's own root.
      const { printedDuring } = require(require('path').join(frameworkDistRoot, '..', 'test', 'lib', '_printed-during.js'));
      const printed = await printedDuring(() => require('electron').shell.openExternal('https://brand.test/a?token=x'));
      return { lines: printed.split('\n').filter((line) => line.includes('brand.test')), token: printed.includes('token') };
    }, ({ lines, token }) => {
      assert.strictEqual(lines.length, 1, lines.join('\n'));
      assert.ok(lines[0].trim().endsWith('Test run: not opened in the browser: https://brand.test'), lines[0]);
      assert.strictEqual(token, false);
    });
  });
});
