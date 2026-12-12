// Boot two-launch test: the fixture app quits through omega.quit() inside its
// `second-instance` listener, and `secondLaunch` launches it twice from Node.
// These cases run in Node: `exits` lists each process that exited on its own, in
// exit order; one the helper had to end is absent.

const assert = require('node:assert/strict');
const { describe, test, before, secondLaunch, fixtureOnly } = require('@omega.js/desktop/test');

// Only the fixture quits on a forwarded launch (its quit-on-forward switch), so both cases skip elsewhere.
describe('second-instance quit: a forwarded launch exits as a duplicate', { skip: fixtureOnly() }, () => {
  let exits;

  // The fixture main.js logs the line once initialize() resolved. Windowless, its quit
  // lands within a millisecond, the race a hidden window's close would hide.
  before(async () => {
    exits = await secondLaunch({
      afterLine: 'fixture consumer main initialized',
      env: { OMEGA_TEST_FIXTURE_WINDOWLESS: '1', OMEGA_TEST_FIXTURE_QUIT_ON_FORWARD: '1' },
    });
  });

  test('the second launch exits before the primary, and the primary exits on its own', () => {
    assert.deepStrictEqual(exits.map((exit) => exit.role), ['duplicate', 'primary']);
  });

  test('the duplicate launch exits 0', () => {
    const duplicate = exits.find((exit) => exit.role === 'duplicate');
    assert.deepStrictEqual(duplicate, { role: 'duplicate', code: 0, signal: null });
  });
});
