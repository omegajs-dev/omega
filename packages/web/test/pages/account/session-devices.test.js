/**
 * The account page's ACTIVE SESSIONS list (`core/js/pages/dashboard/account/
 * sections/security.js`) and the device mark it draws per session.
 *
 * The builder's device map carries the FULL Font Awesome class string and the
 * emit adds only the size, so a platform mark lands in the brands family: the
 * solid family has no `apple`, and a row asking it for one would draw nothing.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { sessionRows } = require('../../lib/account-page.js');

/** The current session's activity, as the stored document holds it. */
const activityOf = (client) => ({ client });

describe('security-session-devices', () => {
  test('the current session is dated by when the account was last active', async (t) => {
    const updated = { timestamp: '2026-03-05T12:00:00.000Z', timestampUNIX: 1772712000 };

    const [current] = await sessionRows(t, activityOf({ platform: 'mac' }), {}, { updated });

    assert.match(current.text, /\bMar(ch)? 5\b|\b3\/5\/(20)?26\b/, 'midday in UTC is the same day in most zones');
  });

  test('another session on platform `mac` reads macOS and draws the apple brand mark', async (t) => {
    const rows = await sessionRows(
      t,
      activityOf({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', platform: 'windows' }),
      { 'session-mac': { platform: 'mac', ip: '203.0.113.7', timestamp: '2026-01-02T00:00:00.000Z', timestampUNIX: 1767312000 } },
    );
    const row = rows.find(({ text }) => text.includes('203.0.113.7'));

    assert.ok(row, 'the other session has a row of its own');
    assert.strictEqual(row.label, 'macOS', 'the client\'s platform word reads as its label');
    assert.strictEqual(row.mark, 'fa-brands fa-apple fa-xl', 'and the mark is the brands-family apple, emitted verbatim');
  });

  test('an unrecognized platform keeps the solid default, class string and all', async (t) => {
    const rows = await sessionRows(t, activityOf({ userAgent: 'Mozilla/5.0 (Unknown)', platform: 'FreeBSD' }));

    assert.deepStrictEqual(rows.map(({ mark }) => mark), ['fa-solid fa-desktop fa-xl'], 'the default is one class string too, and nothing wraps it a second time');
  });
});
