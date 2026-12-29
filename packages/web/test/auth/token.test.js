/**
 * `/token`, the one page a program signs in through: the brand's app, its browser
 * extension and any program that connects through OAuth get the same question, and
 * nothing before the person presses "Allow" (docs/backend/mcp.md, docs/desktop/auth.md,
 * docs/extension/auth.md).
 *
 * A case walks the built pages as a person does, over the real client and the real
 * Firebase SDK. A token's text says whose it is.
 */
const assert = require('node:assert/strict');
const { describe, test, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite, signedIn, signinWith, addressOf, tokenFor, TOKEN, ACTIVITY, ACCOUNT, ORIGIN } = require('../lib/auth-site.js');
const { googleTrip, session, claimsOf, AUTH } = require('../lib/google-auth.js');
const { notAgreed, askedToAgree, agree, NOT_AGREED } = require('../lib/terms.js');

const wait = { timeout: SPAWN_TIMEOUT };

const A = 'a@brand.test';
const B = 'b@brand.test';

const APP = 'myapp://auth/token';
const CALLBACK = 'https://assistant.test/callback';
const ASKED_BACK = `GET ${CALLBACK}`;
const STATE = 's1 a+b/=';

const tokenPage = (query) => `/token?${new URLSearchParams(query)}`;

// The address each kind of program opens.
const PROGRAMS = {
  app: tokenPage({ returnUrl: APP }),
  extension: tokenPage({ state: 'n1' }),
  oauth: tokenPage({ mcp: 'true', redirect_uri: CALLBACK, state: STATE }),
};

const ALLOW = '#token-allow';
const CANCEL = '#token-cancel';
const SWITCH = '#token-switch';
const ERROR = '#token-error';
const SIGN_UP = 'main a[href="/signup"]';

/** Open the page as this program does, and wait for its question. */
async function ask(tab, program) {
  await tab.open(PROGRAMS[program]);
  return tab.question();
}

/** Press "Use another account", and wait for the sign-in form. */
async function switchAccount(tab) {
  await tab.press(SWITCH);
  await tab.form('/signin');
}

// Where each program that waits for a token finds it.
const HANDED = {
  app: async (tab) => (await tab.seen()).sentTo[0],
  extension: async (tab) => tab.page.url(),
};

/** The token the program was handed, once it was. */
const handed = (t, tab, program) => t.waitFor(async () => {
  const token = new URL(await HANDED[program](tab)).searchParams.get('authToken');
  assert.ok(token, 'the program is handed a token');
  return token;
}, wait);

/** The query an OAuth program's address was opened with, once it was. */
const sentBack = (t, requests) => t.waitFor(() => {
  assert.strictEqual(requests(ASKED_BACK).length, 1);
  return requests(ASKED_BACK)[0].query;
}, wait);

const wordsOn = (tab) => tab.page.evaluate(() => document.querySelector('main').innerText);

describe('auth-token-page', () => {
  test('token: the question names who is asking and the account, and no token is asked for before it is answered', async (t) => {
    const { tab, requests } = await signedIn(t);

    for (const [program, name] of [['app', /\bMyApp app\b/], ['extension', /\bMyApp browser extension\b/], ['oauth', /\bassistant\.test\b/]]) {
      const { who, account } = await ask(tab, program);
      assert.match(who, name);
      assert.ok(account.includes(A), `${program}: the question shows the account (it shows "${account}")`);
    }

    assert.deepStrictEqual(requests(TOKEN), []);
  });

  test('token: no question stands for the account the browser saved, until the record has been read', async (t) => {
    let answer = Promise.resolve();
    const { tab } = await signedIn(t, { routes: { [ACCOUNT]: async () => { await answer; return { json: {} }; } } });
    const { promise, resolve: arrive } = Promise.withResolvers();
    t.after(arrive);
    answer = promise;

    await tab.open(PROGRAMS.app);
    // The premise: whoever draws has the saved account
    await tab.page.waitForFunction(() => window.__omega?.bindings.getContext().auth?.saved === true, wait);
    assert.strictEqual(await happensWithin(t, async () => assert.ok(await tab.shows(ALLOW)), { timeout: 750, interval: 50 }), false);

    arrive();
    assert.ok((await tab.question()).account.includes(A));
  });

  test('token: in development the app asks from an address on this computer, and is named the same', async (t) => {
    const { tab } = await signedIn(t, { environment: 'development' });

    await tab.open(tokenPage({ returnUrl: 'http://127.0.0.1:49152/auth/token?state=n1' }));
    assert.match((await tab.question()).who, /\bMyApp app\b/);
  });

  test('token: "Allow" opens the app\'s address with the account\'s token, and offers it again as a link', async (t) => {
    const { tab } = await signedIn(t);
    await ask(tab, 'app');
    await tab.press(ALLOW);

    // The shape older apps read rides beside the token
    const opened = addressOf(`${APP}?${new URLSearchParams({ authToken: tokenFor(A), payload: JSON.stringify({ token: tokenFor(A) }) })}`);
    await t.waitFor(async () => assert.deepStrictEqual((await tab.seen()).sentTo.map(addressOf), [opened]), wait);
    await t.waitFor(async () => {
      const links = await tab.page.$$eval('a[href^="myapp:"]', ($links) => $links.filter(($link) => $link.checkVisibility()).map(({ href }) => href));
      assert.deepStrictEqual(links.map(addressOf), [opened]);
    }, wait);
  });

  test('token: "Allow" for the extension leaves the account\'s token in the page\'s own address, and goes nowhere', async (t) => {
    const { tab } = await signedIn(t);
    // An address the tab keeps from an earlier sign-in page is none of this page's.
    await tab.page.evaluate(() => { window.__omega.storage.session.set('returnUrl', '/pricing'); });
    await ask(tab, 'extension');
    await tab.press(ALLOW);

    assert.strictEqual(await handed(t, tab, 'extension'), tokenFor(A));
    assert.deepStrictEqual(addressOf(tab.page.url()), addressOf(tokenPage({ state: 'n1', authToken: tokenFor(A) })));
    assert.deepStrictEqual((await tab.seen()).sentTo, []);
  });

  test('token: "Allow" for an OAuth program opens its address with the account\'s code and the program\'s state', async (t) => {
    const { tab, requests } = await signedIn(t, { routes: { [ASKED_BACK]: { body: 'Connected' } } });
    await ask(tab, 'oauth');
    await tab.press(ALLOW);

    const { code, ...rest } = await sentBack(t, requests);
    assert.strictEqual(claimsOf(code).email, A);
    assert.deepStrictEqual(rest, { state: STATE });
  });

  test('token: "Cancel" gives nothing away: an OAuth program hears the refusal, and the others\' page can be closed', async (t) => {
    const { tab, requests } = await signedIn(t, { routes: { [ASKED_BACK]: { body: 'Cancelled' } } });

    for (const program of ['app', 'extension']) {
      await ask(tab, program);
      assert.doesNotMatch(await wordsOn(tab), /\bclosed?\b/i, 'precondition: the question says nothing of it');
      await tab.press(CANCEL);

      await t.waitFor(async () => assert.match(await wordsOn(tab), /\bclosed?\b/i), wait);
      assert.strictEqual(await tab.shows(ALLOW), false);
      assert.deepStrictEqual((await tab.seen()).sentTo, []);
      assert.deepStrictEqual(addressOf(tab.page.url()), addressOf(PROGRAMS[program]));
    }

    await ask(tab, 'oauth');
    await tab.press(CANCEL);
    await t.waitFor(() => assert.deepStrictEqual(requests(ASKED_BACK).map(({ query }) => query), [{ error: 'access_denied', state: STATE }]), wait);

    assert.deepStrictEqual(requests(TOKEN), []);
  });

  test('token: an error that a question follows leaves the page able to say what the answer did', async (t) => {
    let agreed = false;
    const { tab } = await signedIn(t, { account: () => (agreed ? {} : NOT_AGREED), routes: { [ACTIVITY]: { status: 500, body: 'Internal error' } } });
    await tab.open(PROGRAMS.extension);
    await tab.page.waitForSelector(ERROR, { visible: true, ...wait });

    // The person agrees somewhere else, and the open page hears of it
    agreed = true;
    await tab.accountChanged();
    await tab.question();
    await tab.press(CANCEL);

    await t.waitFor(async () => assert.match(await wordsOn(tab), /\bclosed?\b/i), wait);
  });

  // A session can end while the question stands, and the page hears of it a moment later. Until then only
  // Firebase knows, which the case tells it: the SDK gives nobody that moment on demand.
  test('token: "Allow" for an OAuth program once the session has ended sends nobody anywhere, and the page says that nobody is signed in', async (t) => {
    const { tab, requests } = await signedIn(t, { routes: { [ASKED_BACK]: { body: 'Connected' } } });
    await ask(tab, 'oauth');
    await tab.page.evaluate(() => { window.__omega.firebaseAuth.currentUser = null; });

    await tab.press(ALLOW);

    await tab.page.waitForSelector(ERROR, { visible: true, ...wait });
    assert.match(await tab.page.$eval(ERROR, ($error) => $error.innerText), /\bsigned in\b/i);
    assert.deepStrictEqual((await tab.seen()).sentTo, []);
    assert.deepStrictEqual(requests(ASKED_BACK), []);
  });

  // Firebase tells the page of the next person at once, and their record comes later: the question names the last one until then.
  for (const program of Object.keys(PROGRAMS)) {
    test(`token: "Allow" for the ${program} once somebody else has signed in over the person it names gives nothing away, and the question comes back for the next one`, async (t) => {
      const { tab, requests } = await signedIn(t, { routes: { [ASKED_BACK]: { body: 'Connected' } } });
      await ask(tab, program);
      const arrive = await tab.signInOver(B, { isHeld: true });
      assert.ok((await tab.question()).account.includes(A), 'the premise: the question still names the first person');

      await tab.press(ALLOW);

      const given = () => [...requests(TOKEN), ...requests(ASKED_BACK)].map(({ url }) => url);
      const told = await t.waitFor(async () => {
        const messages = await tab.messages();
        assert.notStrictEqual(messages.length + given().length, 0, 'the press is answered');
        return messages;
      }, wait);
      assert.deepStrictEqual([given(), (await tab.seen()).sentTo], [[], []]);
      assert.ok(told.some((message) => message.includes('nothing was sent')), JSON.stringify(told));

      arrive();
      await t.waitFor(async () => assert.ok((await tab.question()).account.includes(B)), wait);
      await tab.press(ALLOW);
      if (program === 'oauth') assert.strictEqual(claimsOf((await sentBack(t, requests)).code).email, B);
      else assert.strictEqual(await handed(t, tab, program), tokenFor(B));
    });
  }

  test('token: "Use another account" signs the person out, and asks again for the next one at the same address', async (t) => {
    const { tab } = await signedIn(t);
    await ask(tab, 'oauth');
    await switchAccount(tab);
    assert.strictEqual(await tab.who(), null);

    await tab.signIn(B);
    await tab.lands(PROGRAMS.oauth);
    const { account } = await tab.question();
    assert.ok(account.includes(B) && !account.includes(A), `the question shows the new account (it shows "${account}")`);
  });

  test('token: a program that was allowed before is asked about again', async (t) => {
    const { tab, requests } = await signedIn(t);
    await ask(tab, 'extension');
    await tab.press(ALLOW);
    await handed(t, tab, 'extension');

    await ask(tab, 'extension');
    assert.strictEqual(requests(TOKEN).length, 1, 'the second token waits for a second answer');
  });

  test('token: a program is named by the host of its address, never by a name it gives itself', async (t) => {
    const { tab } = await signedIn(t);
    const claimed = { client_name: 'Your Bank', app_name: 'Your Bank', name: 'Your Bank' };
    await tab.open(tokenPage({ mcp: 'true', redirect_uri: CALLBACK, state: STATE, ...claimed }));

    assert.match((await tab.question()).who, /\bassistant\.test\b/);
    assert.doesNotMatch(await wordsOn(tab), /Your Bank/);
  });

  test('token: a refused address shows the error and no question', async (t) => {
    const { tab, requests } = await signedIn(t);
    const refused = [
      { returnUrl: 'https://other.test/x' },
      { returnUrl: 'another-app://auth/token' },
      ...['http://assistant.test/callback', 'assistant://callback', 'javascript:alert(1)'].map((address) => (
        { mcp: 'true', redirect_uri: address, state: STATE })),
    ];

    for (const query of refused) {
      await tab.open(tokenPage(query));
      await tab.page.waitForSelector(ERROR, { visible: true, ...wait });
      assert.strictEqual(await tab.shows(ALLOW), false);
      assert.deepStrictEqual((await tab.seen()).sentTo, []);
    }
    assert.deepStrictEqual(requests(TOKEN), []);
  });

  test('token: an OAuth program on this computer is asked about without https', async (t) => {
    const { tab } = await signedIn(t);

    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      await tab.open(tokenPage({ mcp: 'true', redirect_uri: `http://${host}:49152/callback`, state: STATE }));
      const { who } = await tab.question();
      assert.ok(who.includes(host), `the question names ${host} (it says "${who}")`);
    }
  });

  test('token: inside a frame of another page it shows an error and no button', async (t) => {
    const { tab } = await signedIn(t, { pages: { '/blog': `<iframe src="${PROGRAMS.extension}" width="800" height="600"></iframe>` } });
    await tab.open('/blog');

    const frame = await t.waitFor(() => {
      const found = tab.page.frames().find((one) => one.url() === `${ORIGIN}${PROGRAMS.extension}`);
      assert.ok(found, 'the frame is there');
      return found;
    }, wait);
    await frame.waitForSelector(ERROR, { visible: true, ...wait });

    const buttons = await frame.$$eval('main button', ($buttons) => $buttons.filter(($button) => $button.checkVisibility()).map(({ id }) => id));
    assert.deepStrictEqual(buttons, []);
  });

  test('token: a person who signs up on the way comes back to the program\'s whole address, and is asked', async (t) => {
    const { tab } = await authSite(t);
    await tab.open(PROGRAMS.oauth);
    await tab.signUp(B);

    await tab.lands(PROGRAMS.oauth);
    assert.ok((await tab.question()).account.includes(B));
  });

  for (const program of ['app', 'oauth']) {
    test(`token: a person who has not agreed to the terms meets them before the question of the ${program}, and the question after`, async (t) => {
      const answered = Promise.withResolvers();
      const { tab, requests } = await authSite(t, notAgreed({ before: () => answered.promise }));
      await tab.open(signinWith({ returnUrl: PROGRAMS[program] }));
      await tab.signIn(B);
      await tab.lands(PROGRAMS[program]);
      await t.waitFor(() => assert.strictEqual(requests(ACTIVITY).length, 1), wait);

      const askedEarly = await happensWithin(t, async () => assert.ok(await tab.shows(ALLOW)), { timeout: 500, interval: 1 });
      answered.resolve();
      await askedToAgree(t, tab, PROGRAMS[program]);
      await agree(tab);
      await tab.lands(PROGRAMS[program]);

      assert.strictEqual(askedEarly, false, 'nothing can be allowed while the backend has not answered');
      assert.ok((await tab.question()).account.includes(B));
    });
  }

  for (const program of ['app', 'extension']) {
    test(`token: after "Use another account" the ${program} is handed the new person's token, and the website is theirs too`, async (t) => {
      const { tab } = await signedIn(t);
      await ask(tab, program);
      await switchAccount(tab);
      await tab.signIn(B);
      await tab.lands(PROGRAMS[program]);
      await tab.question();
      await tab.press(ALLOW);

      assert.strictEqual(await handed(t, tab, program), tokenFor(B));
      await tab.open('/pricing');
      assert.strictEqual(await tab.who(), B);
    });
  }

  test('token: a tab closed between the two accounts sent nothing, and leaves the browser signed out', async (t) => {
    const { tab, newTab, requests } = await signedIn(t);
    await ask(tab, 'app');
    await switchAccount(tab);

    const other = await newTab();
    await tab.page.close();
    await other.open('/pricing');
    assert.strictEqual(await other.who(), null);
    assert.deepStrictEqual(requests(TOKEN), []);
  });

  test('token: a sign-in that fails after a switch sends nothing, and the form still leads back to the program', async (t) => {
    const refusals = ['auth/user-cancelled'];
    const { tab, requests } = await signedIn(t, {
      routes: {
        ...googleTrip({}, () => refusals.shift() ?? null),
        [AUTH.password]: ({ body }) => (body.password === 'wrong'
          ? { status: 400, json: { error: { code: 400, message: 'INVALID_LOGIN_CREDENTIALS' } } }
          : session({ uid: body.email, email: body.email })),
      },
    });
    await ask(tab, 'app');
    await switchAccount(tab);

    await tab.signIn(B, 'wrong');
    await t.waitFor(() => assert.strictEqual(requests(AUTH.password).length, 2), wait);
    await tab.pressGoogle();
    await t.waitFor(() => assert.strictEqual(requests(AUTH.handler).length, 1), wait);
    await tab.form('/signin');
    assert.strictEqual(await tab.who(), null, 'precondition: both sign-ins failed');
    assert.deepStrictEqual(requests(TOKEN), []);

    await tab.signIn(B);
    await tab.lands(PROGRAMS.app);
    assert.ok((await tab.question()).account.includes(B));
  });

  test('token: Google is asked for its account list after "Use another account", and at no other sign-in', async (t) => {
    const { tab, requests } = await signedIn(t);
    const prompts = () => requests(AUTH.handler).map(({ query }) => JSON.parse(query.customParameters ?? '{}').prompt);

    await ask(tab, 'app');
    await switchAccount(tab);
    await tab.pressGoogle();
    await tab.lands(PROGRAMS.app);
    assert.deepStrictEqual(prompts(), ['select_account']);

    await tab.open('/signin?authSignout=true');
    await tab.pressGoogle();
    await tab.lands('/');
    assert.deepStrictEqual(prompts(), ['select_account', undefined]);
  });

  test('token: after "Use another account" a new person can sign up, and is asked at the same address', async (t) => {
    const { tab } = await signedIn(t);
    await ask(tab, 'app');
    await switchAccount(tab);
    await tab.press(SIGN_UP);
    await tab.signUp(B);

    await tab.lands(PROGRAMS.app);
    assert.ok((await tab.question()).account.includes(B));
  });

  test('token: the program that comes again after a switch is asked about the new account', async (t) => {
    const { tab } = await signedIn(t);
    await ask(tab, 'extension');
    await switchAccount(tab);
    await tab.signIn(B);
    await tab.lands(PROGRAMS.extension);
    await tab.question();
    await tab.press(ALLOW);
    await handed(t, tab, 'extension');

    assert.ok((await ask(tab, 'extension')).account.includes(B));
  });

  test('token: Back to the page out of the browser\'s cache loads it again, and asks again', async (t) => {
    for (const answer of [CANCEL, ALLOW]) {
      const { tab, requests } = await signedIn(t);
      await ask(tab, 'extension');
      await tab.press(answer);
      if (answer === ALLOW) await handed(t, tab, 'extension');
      else await t.waitFor(async () => assert.strictEqual(await tab.shows(ALLOW), false), wait);
      const given = requests(TOKEN).length;

      await tab.page.evaluate(() => { window.__asLeft = true; });
      await tab.open('/pricing');
      await tab.backFromCache();
      await tab.page.waitForFunction(() => !window.__asLeft, wait);

      assert.ok((await tab.question()).account.includes(A));
      assert.strictEqual(requests(TOKEN).length, given, 'nothing more is asked for before the new answer');
    }
  });

  test('token: a sign-out in another tab after "Allow" takes the token neither to the sign-in page nor to the console', async (t) => {
    const { tab, newTab } = await signedIn(t);
    const readPrinted = await tab.keepPrinted();
    await ask(tab, 'extension');
    await tab.press(ALLOW);
    await handed(t, tab, 'extension');

    const other = await newTab();
    await other.open('/signin?authSignout=true');
    await other.form('/signin');

    // The page hears the sign-out, and sends the person to sign in again.
    await tab.form('/signup');
    assert.ok(!tab.page.url().includes(tokenFor('')), 'the sign-in page\'s address holds no token');

    await tab.signUp(B);
    await tab.question();
    const printed = await readPrinted();
    assert.notStrictEqual(printed.length, 0, 'precondition: the console was read');
    assert.deepStrictEqual(printed.filter((line) => line.includes(tokenFor(''))), []);
  });

  // The app's one-time value stands behind the `?`, and only the answer may bring it back.
  test('token: the console names the app\'s address up to its ?, and nothing of what stands behind it', async (t) => {
    const { tab } = await signedIn(t);
    await tab.open(tokenPage({ returnUrl: `${APP}?state=one-time-value` }));
    await tab.question();

    const { printed } = await tab.seen();
    assert.ok(printed.some((line) => line.includes(APP)), JSON.stringify(printed));
    assert.deepStrictEqual(printed.filter((line) => line.includes('one-time-value')), []);
  });

  test('token: no line of the console holds what a program is handed', async (t) => {
    // The program's page never comes, so the page that sent the code is there to be read.
    const { newTab, requests } = await signedIn(t, { routes: { [ASKED_BACK]: { abort: true } } });
    const code = async () => (await sentBack(t, requests)).code;

    for (const [program, given] of [['app', (tab) => handed(t, tab, 'app')], ['extension', (tab) => handed(t, tab, 'extension')], ['oauth', code]]) {
      // A tab for each: Chrome takes no press in one it has asked whether to open an app
      const tab = await newTab();
      await ask(tab, program);
      await tab.press(ALLOW);
      const secret = await given(tab);

      const { printed } = await tab.seen();
      assert.notStrictEqual(printed.length, 0, 'precondition: the console was read');
      const leaked = printed.filter((line) => [secret, encodeURIComponent(secret)].some((form) => line.includes(form)));
      assert.deepStrictEqual(leaked, [], program);
    }
  });
});
