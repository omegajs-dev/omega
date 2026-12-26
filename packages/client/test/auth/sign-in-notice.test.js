/**
 * The line that says a sign-in waits: `omega.auth.setSignInWaiting(value)`, which a desktop window
 * and an extension page call with what the owner of the session tells them. It stands while a
 * sign-in waits and nobody is signed in on the page. The signed-in cases sign a real account in on
 * the suite's own Auth emulator.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, needs, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');
const { WAITING_LINE } = require('@omega.js/devkit/test/sign-in-trips');
const { startFirebase } = require('../lib/emulator.js');

const modules = { auth: path.join(__dirname, '..', 'lib', 'page', 'auth.js') };

// Each notice the page shows, by its text.
const notices = ({ call }) => call(() => Array.from(document.querySelectorAll('.alert'), ({ textContent }) => textContent.trim()));

// Tell the page whether a sign-in waits, and let every step already due run.
const tell = ({ call }, value) => call(async ({ omega, auth }, waiting) => {
  await omega.auth.setSignInWaiting(waiting);
  await auth.turn();
}, value);

// Wait until the page shows exactly these.
const shows = (t, opened, expected) => t.waitFor(async () => assert.deepStrictEqual(await notices(opened), expected), { timeout: SPAWN_TIMEOUT });

describe('the line of a sign-in that waits', () => {
  test('a signed-out page shows it once however often it is told, for as long as the sign-in waits', async () => {
    const opened = await clientPage({ modules, config: PAGE_CONFIG });
    await tell(opened, true);
    await tell(opened, true);

    // Far past the time a notice stays by itself
    await opened.clock.pause();
    await opened.clock.advance(60 * 1000);
    const waiting = await notices(opened);
    await opened.call(({ omega }) => { omega.auth.setSignInWaiting(false); });
    await opened.clock.advance(1000);

    assert.deepStrictEqual(waiting, [WAITING_LINE]);
    assert.deepStrictEqual(await notices(opened), []);
  });

  test('a person can close it, and the end of the wait after that changes nothing', async (t) => {
    const opened = await clientPage({ modules, config: PAGE_CONFIG });
    await tell(opened, true);
    await shows(t, opened, [WAITING_LINE]);

    // What the × does on a surface, whose theme brings the Bootstrap that hears it
    await opened.call(() => { document.querySelector('.alert:has([data-bs-dismiss="alert"])').remove(); });
    await tell(opened, false);

    assert.deepStrictEqual(await notices(opened), []);
  });
});

describe('the line of a sign-in that waits, beside a real session', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('sign-in-notice'); });
  after(() => firebase?.stop());

  test('a signed-in page shows none, one appears once the person signs out, and the next sign-in takes it away', async (t) => {
    const account = await firebase.account();
    const opened = await firebase.page({ modules });
    const signIn = () => opened.call(({ omega, auth }, given) => auth.signIn(omega, given), account);

    await signIn();
    await tell(opened, true);
    assert.deepStrictEqual(await notices(opened), [], 'somebody is signed in');

    await opened.call(({ omega }) => omega.auth.signOut());
    await shows(t, opened, [WAITING_LINE]);

    await signIn();
    await shows(t, opened, []);
  });
});
