/**
 * A page left in the middle of its start never keeps the next one from the account. Chrome keeps
 * the page for Back, and a database Firebase was making in it stands still with it, while every
 * tab of the site waits for that database (docs/client/architecture.md).
 *
 * The moment is milliseconds long, so a tab of the case's own holds the making of the database:
 * nothing a page asks of it is answered until that tab lets go. It does once the page is put away
 * and the next one has asked too, so the answer goes to the page Chrome keeps.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { authSite, signedIn, addressOf } = require('../lib/auth-site.js');

// Well under the 30 seconds after which Firebase gives up on the database, and any page finds its account.
const LANDS_WITHIN = 8000;

const A = 'a@brand.test';

// What Firebase makes in every page's start to see whether it can, and where it keeps the sign-in.
const TRIAL = 'validate-browser-context-for-indexeddb-analytics-module';
const SIGN_IN = 'firebaseLocalStorageDb';

// A page of the site with no client on it, which asks for no database by itself.
const EMPTY = '/empty';
const SITE = {
  pages: { '/blog': ['/pricing', '/signin', EMPTY].map((at) => `<a href="${at}">${at}</a>`).join(' ') },
  routes: { [`GET ${EMPTY}`]: { body: '' } },
};

// In every page, ahead of its scripts: the databases it still waits for, and a word as Chrome puts it away for Back.
function watch() {
  window.__waitsFor = [];
  const { open } = IDBFactory.prototype;
  IDBFactory.prototype.open = function watched(name, ...rest) {
    const request = open.call(this, name, ...rest);
    window.__waitsFor.push(name);
    ['success', 'error'].forEach((answer) => request.addEventListener(answer, () => {
      window.__waitsFor.splice(window.__waitsFor.indexOf(name), 1);
    }));
    return request;
  };
  document.addEventListener('freeze', () => { localStorage.setItem('case:putAway', location.pathname); });
}

/** The tabs of an open site, `watch` in every page they open from now on. */
async function watched({ tab, newTab }) {
  const start = async (opened) => {
    await opened.page.evaluateOnNewDocument(watch);
    return opened;
  };
  return { tab: await start(tab), newTab: async () => start(await newTab()) };
}

/** Wait for this, its name in the failure: a look that never answers leaves the runner's own words with nothing to say. */
const until = (t, what, look, timeout = SPAWN_TIMEOUT) => t.waitFor(look, { timeout }).catch((error) => {
  throw new Error(`${timeout} ms went by without this: ${what}`, { cause: error.cause });
});

/** Have the page make this database and never end it, up to `__letGo`. The answer is whether it does. */
const startMaking = (page, name) => page.evaluate((wanted) => new Promise((resolve) => {
  const request = indexedDB.open(wanted);
  // Another page's, which that page deletes in a moment: nothing is made then, so nothing is held.
  request.onsuccess = () => {
    request.result.close();
    resolve(false);
  };
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore('held');
    // The making goes on for as long as something is asked of it.
    const keep = () => {
      if (window.__letGo) request.transaction.abort();
      else store.get(1).onsuccess = keep;
    };
    keep();
    resolve(true);
  };
}), name);

/** Hold the making of this database in a tab of its own. The answer lets it go. */
async function hold(t, { newTab }, name) {
  const { page, open } = await newTab();
  await open(EMPTY);
  await until(t, `the other tab holds ${name}`, async () => assert.ok(await startMaking(page, name), 'another page\'s database is still there'));
  return () => page.evaluate(() => { window.__letGo = true; });
}

/** Wait until the page at this address waits for the database that is held. */
const waitsFor = (t, tab, at, name) => until(t, `${at} waits for ${name}`, async () => {
  const seen = await tab.page.evaluate(() => ({ at: location.pathname, waitsFor: window.__waitsFor }));
  assert.strictEqual(seen.at, at);
  assert.ok(seen.waitsFor.includes(name), `the page waits for [${seen.waitsFor}]`);
});

/** Follow the page's link, and wait until Chrome has put the page away: until then it runs on, and could take its answer. */
async function goOn(t, tab, to) {
  const from = new URL(tab.page.url()).pathname;
  await tab.page.bringToFront();
  await tab.press(`a[href="${to}"]`);
  await tab.lands(to);
  await until(t, `Chrome puts ${from} away`, async () => (
    assert.strictEqual(await tab.page.evaluate(() => localStorage.getItem('case:putAway')), from)
  ));
}

/** The tab shows this page in time, and the page knows who is signed in, null for nobody. */
const knows = (t, tab, at, who) => until(t, `${at} knows that ${who ?? 'nobody'} is signed in`, async () => {
  assert.deepStrictEqual(addressOf(tab.page.url()), addressOf(at));
  assert.strictEqual(await tab.who(), who);
}, LANDS_WITHIN);

describe('auth-left-early', () => {
  test('left early: the next page knows a signed-in person at once', async (t) => {
    const site = await watched(await signedIn(t, SITE));
    const { tab } = site;
    const letGo = await hold(t, site, TRIAL);
    await tab.open('/blog');
    await waitsFor(t, tab, '/blog', TRIAL);

    await goOn(t, tab, '/pricing');
    await waitsFor(t, tab, '/pricing', TRIAL);
    await letGo();

    await knows(t, tab, '/pricing', A);
  });

  test('left early: on a first visit the next page says that nobody is signed in', async (t) => {
    const site = await watched(await authSite(t, SITE));
    const { tab } = site;
    const letGo = await hold(t, site, SIGN_IN);
    await tab.open('/blog');
    await waitsFor(t, tab, '/blog', SIGN_IN);

    await goOn(t, tab, '/pricing');
    await waitsFor(t, tab, '/pricing', SIGN_IN);
    await letGo();

    await knows(t, tab, '/pricing', null);
  });

  test('left early: somebody who goes on to the sign-in page signs in there, and is back where they came from', async (t) => {
    const site = await watched(await authSite(t, SITE));
    const { tab } = site;
    const letGo = await hold(t, site, TRIAL);
    await tab.open('/blog');
    await knows(t, tab, '/blog', null);
    await waitsFor(t, tab, '/blog', TRIAL);

    await goOn(t, tab, '/signin');
    await waitsFor(t, tab, '/signin', TRIAL);
    await tab.signIn(A);
    await letGo();

    await knows(t, tab, '/blog', A);
  });

  test('left early: a second tab opened after that knows the person at once', async (t) => {
    const site = await watched(await signedIn(t, SITE));
    const { tab, newTab } = site;
    const letGo = await hold(t, site, TRIAL);
    await tab.open('/blog');
    await waitsFor(t, tab, '/blog', TRIAL);
    await goOn(t, tab, EMPTY);

    const second = await newTab();
    await second.open('/pricing');
    await waitsFor(t, second, '/pricing', TRIAL);
    await letGo();

    await knows(t, second, '/pricing', A);
  });

  test('left early: a second tab that waited before the page was left knows the person at once', async (t) => {
    const site = await watched(await signedIn(t, SITE));
    const { tab, newTab } = site;
    const letGo = await hold(t, site, TRIAL);
    await tab.open('/blog');
    await waitsFor(t, tab, '/blog', TRIAL);
    const second = await newTab();
    await second.open('/pricing');
    await waitsFor(t, second, '/pricing', TRIAL);

    await goOn(t, tab, EMPTY);
    await letGo();

    await knows(t, second, '/pricing', A);
  });

  test('left early: a page left while messaging loads keeps nobody from the next one', async (t) => {
    const site = await watched(await signedIn(t, SITE));
    const { tab } = site;
    await tab.open('/blog');
    await knows(t, tab, '/blog', A);
    const letGo = await hold(t, site, TRIAL);
    // Never awaited: messaging's own look at the database is what is held.
    await tab.page.evaluate(() => { window.__omega.loadFirebaseMessaging(); });
    await waitsFor(t, tab, '/blog', TRIAL);

    await goOn(t, tab, '/pricing');
    await waitsFor(t, tab, '/pricing', TRIAL);
    await letGo();

    await knows(t, tab, '/pricing', A);
  });

  test('left early: Back brings a page whose start was over out of the browser\'s cache, messaging loaded, and it knows the person', async (t) => {
    const { tab } = await watched(await signedIn(t, SITE));
    await tab.open('/blog');
    await knows(t, tab, '/blog', A);
    await until(t, 'messaging loads', async () => (
      assert.ok(await tab.page.evaluate(async () => (await window.__omega.loadFirebaseMessaging()) !== null))
    ));
    await until(t, '/blog waits for no database', async () => assert.deepStrictEqual(await tab.page.evaluate(() => window.__waitsFor), []));

    await goOn(t, tab, '/pricing');
    await knows(t, tab, '/pricing', A);
    await tab.backFromCache();

    await knows(t, tab, '/blog', A);
  });
});
