// Tests for src/open.js: the one way an omega command hands an address or a file
// to the system. The opener it starts is a recording stand-in first on the PATH,
// so no case opens a page on the developer's screen.

const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const opener = require('../../src/open');
const { recordTools, NO_RECORDED_TOOLS } = require('../../src/test/recorded-tools');

// Shaped like Google's sign-in address: cmd.exe would cut it at its first `&`.
const ADDRESS = 'https://accounts.example.test/auth?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A1&scope=a%20b&state=s';

describe('open', () => {
  test('openExternal hands the opener the whole address as one argument, and answers true', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { env, calls } = recordTools({ open: {}, 'xdg-open': {} });

    assert.strictEqual(await opener.openExternal(ADDRESS, { env }), true);
    await t.waitFor(() => assert.deepStrictEqual(calls().map(({ args }) => args), [[ADDRESS]]), { timeout: SPAWN_TIMEOUT });
  });

  test('on Windows the address goes to rundll32 whole, as one argument, with no shell', () => {
    assert.deepStrictEqual(opener.openCommand(ADDRESS, 'win32'), ['rundll32', ['url.dll,FileProtocolHandler', ADDRESS]]);
  });
});
