// A sign-in across real launches of the built fixture app: closed while the person is on the
// website, then opened by the link of the answer, or by hand; and what its real runtime.log
// holds of a sign-in link, by each road one can come. The link is on a start line, as Windows
// and Linux hand it over: that macOS starts the app for one is checked by hand, on a packaged app.
// These cases run in Node (test/lib/_link-app.js): each has an app and a data folder of its own.

const assert = require('node:assert/strict');
const { describe, test, fixtureOnly } = require('@omega.js/desktop/test');
const { answerOf, valueOf, WAITING_LINE } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { linkApp, BRAND_ID } = require('../../lib/_link-app.js');

const ADDRESS = `${BRAND_ID}://auth/token`;

// An answer as the app's own link: a development app names its local server, which ends with it.
const asLink = (opened, token) => `${ADDRESS}${new URL(answerOf(opened, { token })).search}`;

// Only the fixture holds the switch that starts a sign-in and tells how it ends.
describe('a sign-in across launches of the built app', { skip: fixtureOnly() }, () => {
  // An app that pressed "Sign in" and was closed: it, and the address it opened.
  async function closedWaiting(t) {
    const app = linkApp(t, { signIn: { press: true } });
    const { address } = await app.reached('opened');
    await app.reached('started');
    await app.close();
    return { app, address };
  }

  test('the link of an answer opens the closed app that started the sign-in, and signs it in', async (t) => {
    const { app: closed, address } = await closedWaiting(t);

    const opened = linkApp(t, { signIn: {} }, { argv: [asLink(address, 'token-of-b')], closed });

    assert.strictEqual((await opened.reached('signed in')).token, 'token-of-b');
  });

  test('an app opened again while its sign-in waits says so in its window', async (t) => {
    const { app: closed } = await closedWaiting(t);

    const opened = linkApp(t, { signIn: {} }, { windowless: false, closed });

    assert.strictEqual((await opened.reached('notice')).text, WAITING_LINE);
  });

  // Each road has a token and a value of its own, so a line that shows one names its road.
  test('runtime.log names a sign-in link up to its ?, whichever road it came by, and holds no token and no one-time value', async (t) => {
    const roads = ['start-line', 'before-the-start', 'during-the-start', 'open-url', 'second-launch'];
    const [startLine, before, during, after, second] = roads.map((road) => `${ADDRESS}?state=value-${road}&authToken=token-${road}`);
    const app = linkApp(t, { signIn: { press: true }, sends: { before: [before], during: [during], after: [after] } }, { argv: [startLine] });
    const { address } = await app.reached('opened');

    await app.again([second]);
    await app.again([asLink(address, 'token-taken')]);
    await app.reached('signed in');

    const secrets = [...roads.flatMap((road) => [`value-${road}`, `token-${road}`]), 'token-taken', valueOf(address)];
    const lines = app.logged();
    assert.deepStrictEqual([...lines, ...app.shown()].filter((line) => secrets.some((secret) => line.includes(secret))), [], 'nor does the terminal');
    const named = lines.filter((line) => line.includes(ADDRESS)).length;
    assert.ok(named > roads.length, `runtime.log names the link of each road and the one that was taken: ${named}`);
  });
});
