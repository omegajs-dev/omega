// A test app hands no address to the developer's browser: the harness replaces
// shell.openExternal before any case, and the replacement settles and prints the
// address's origin alone, since a path can carry a token. A case that swaps the
// function for a recorder of its own still hears every address.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { printedDuring } = require('../../lib/_printed-during.js');

const ADDRESS = 'https://brand.test/a?token=x';

describe('shell.openExternal in a test app (main)', () => {
  inApp('main', ({ test }) => {
    test('the real shell.openExternal settles, opens nothing and prints the origin alone', async () => {
      const printed = await printedDuring(() => require('electron').shell.openExternal(ADDRESS));
      return { lines: printed.split('\n').filter((line) => line.includes('brand.test')), token: printed.includes('token') };
    }, ({ lines, token }) => {
      assert.strictEqual(lines.length, 1, lines.join('\n'));
      assert.ok(lines[0].trim().endsWith('Test run: not opened in the browser: https://brand.test'), lines[0]);
      assert.strictEqual(token, false);
    });

    test('a case that swaps shell.openExternal for a recorder hears the address', async () => {
      const { shell } = require('electron');
      const contained = shell.openExternal;
      const heard = [];
      shell.openExternal = async (url) => { heard.push(url); };
      try {
        await shell.openExternal(ADDRESS);
      } finally {
        shell.openExternal = contained;
      }
      return heard;
    }, (heard) => assert.deepStrictEqual(heard, [ADDRESS]));
  });
});
