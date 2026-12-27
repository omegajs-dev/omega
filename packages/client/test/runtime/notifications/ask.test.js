/**
 * The question about notifications: `omega.notifications.ask()` asks each time a page calls it,
 * and omega's own, `ask({ automatic: true })`, once in 7 days. Each waits for a click where the
 * browser wants one. Beside it, what `subscribe()` and `getToken()` ask
 * (docs/client/modules.md § Notifications).
 * The page, its permissions, its clicks and its worker are real. Staged: the browser's question
 * and the person who answers it (test/lib/push-page.js).
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { describe, test, happensWithin, writeTree, SPAWN_TIMEOUT } = require('../../lib/door.js');
const { openPushPage, pushPage, clickBrowser } = require('../../lib/push-page.js');

const wait = { timeout: SPAWN_TIMEOUT };
// A short look for a question that must not come
const briefly = { timeout: 750, interval: 50 };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// What a person can click: words, a link that leaves the document where it is, a form's field, and a button.
const WORDS = '#words';
const LINK = '#link';
const FIELD = '#field';
const BUTTON = '#button';
const CLICKABLE = `<p id="words">Plain words</p>
  <p><a href="#further"><span id="link">A link</span></a></p>
  <form><input id="field"></form>
  <button type="button" id="button">Tell me the news</button>`;

/** A page of a browser that wants a click, with something on it to click. */
const clickPage = (options) => pushPage({ open: clickBrowser, html: CLICKABLE, ...options });

/** Start `ask()` in the page, with its options. `window.__asking` settles as it does. */
const startAsking = (call, options = {}) => call(({ omega }, given) => { window.__asking = omega.notifications.ask(given); }, options);
const settled = (call) => call(async () => { await window.__asking; });

const timesAsked = (call) => call(({ question }) => question.timesAsked());

/** Whether the person is asked in a short while. */
const isAskedSoon = (t, call) => happensWithin(t, async () => assert.ok(await timesAsked(call) > 0), briefly);

/** The time of the last question as the browser keeps it, null for none. */
const stampOf = (call) => call(({ omega }) => omega.storage.get('pushNotifications.timestamp') ?? null);

/** What answers the worker's script, held until `arrive()`. */
function heldWorker(t, answer) {
  const { promise: arrived, resolve: arrive } = Promise.withResolvers();
  t.after(arrive);
  return { routes: { '/service-worker.js': async () => { await arrived; return answer; } }, arrive };
}

describe('notifications-ask', () => {
  test('ask > a browser nobody asked shows the question with no click, and keeps the time of it', async () => {
    const { call } = await pushPage();

    const seen = await call(async ({ omega, question }) => {
      const before = Date.now();
      await omega.notifications.ask();
      const stamp = omega.storage.get('pushNotifications.timestamp');
      return { asked: question.timesAsked(), isNow: before <= stamp && stamp <= Date.now() };
    });

    assert.deepStrictEqual(seen, { asked: 1, isNow: true });
  });

  for (const [days, asks] of [[6, 0], [7, 1]]) {
    test(`ask > ${days} days after a question omega's own asks ${asks ? 'again' : 'nothing'}`, async () => {
      const { call } = await pushPage();

      const asked = await call(async ({ omega, question }, ago) => {
        omega.storage.set('pushNotifications.timestamp', Date.now() - ago);
        await omega.notifications.ask({ automatic: true });
        return question.timesAsked();
      }, days * DAY);

      assert.strictEqual(asked, asks);
    });
  }

  test('ask > a page\'s own question starts the rest of omega\'s own', async () => {
    const { call } = await pushPage();

    const asked = await call(async ({ omega, question }) => {
      await omega.notifications.ask();
      await omega.notifications.ask({ automatic: true });
      return question.timesAsked();
    });

    assert.strictEqual(asked, 1);
  });

  for (const [named, optionsOf] of Object.entries({
    'with notifications off': () => ({ config: { pushNotifications: { enabled: false } } }),
    'in a browser that carries no push': () => ({ html: '<script>delete window.PushManager;</script>' }),
    'where the person blocked them': () => ({ permissions: [] }),
    'on a site that runs no service worker': () => ({ config: { serviceWorker: { enabled: false } } }),
    'on a page that is a file, as a desktop window\'s is': () => {
      const folder = writeTree({ 'index.html': '<!doctype html><title>Brand</title>' }, 'client-ask-file-');
      return { url: pathToFileURL(path.join(folder, 'index.html')).href };
    },
  })) {
    test(`ask > ${named} it is over at once: nobody is asked, no time is kept and messaging is not loaded`, async () => {
      const { call } = await openPushPage(optionsOf());

      const seen = await call(async ({ omega, question }) => {
        await omega.notifications.ask();
        return {
          asked: question.timesAsked(),
          stamp: omega.storage.get('pushNotifications.timestamp') ?? null,
          loaded: omega.firebaseApp.container.getProvider('messaging').isComponentSet(),
        };
      });

      assert.deepStrictEqual(seen, { asked: 0, stamp: null, loaded: false });
    });
  }

  test('ask > a browser that wants a click asks at the next one on plain words, and nothing before it', async (t) => {
    const { call, page } = await clickPage();

    await startAsking(call);
    assert.strictEqual(await isAskedSoon(t, call), false);
    assert.strictEqual(await stampOf(call), null);

    await page.click(WORDS);
    await settled(call);
    assert.strictEqual(await timesAsked(call), 1);
  });

  for (const [named, passedOver] of [['a link', LINK], ['a field of a form', FIELD]]) {
    test(`ask > a click on ${named} asks nothing, and the question waits for a later one on plain words`, async (t) => {
      const { call, page } = await clickPage();
      await startAsking(call);

      await page.click(passedOver);
      assert.strictEqual(await isAskedSoon(t, call), false);

      await page.click(WORDS);
      await settled(call);
      assert.strictEqual(await timesAsked(call), 1);
    });
  }

  // Either one leaves the page free to ask for some seconds, which such a browser would grant
  for (const [named, act] of [
    ['clicked a link', (page) => page.click(LINK)],
    ['typed in a field', (page) => page.type(FIELD, 'a')],
  ]) {
    test(`ask > called right after the person ${named}, it asks nothing, and waits for a later click on plain words`, async (t) => {
      const { call, page } = await clickPage();
      await act(page);

      await startAsking(call);
      assert.strictEqual(await isAskedSoon(t, call), false);

      await page.click(WORDS);
      await settled(call);
      assert.strictEqual(await timesAsked(call), 1);
    });
  }

  test('ask > an older browser, which does not tell whether the page was clicked, asks at a click on plain words and keeps the time', async (t) => {
    const { call, page } = await clickPage({ html: `${CLICKABLE}<script>delete Navigator.prototype.userActivation;</script>` });
    await startAsking(call);
    assert.strictEqual(await isAskedSoon(t, call), false);

    await page.click(WORDS);
    await settled(call);

    assert.strictEqual(await timesAsked(call), 1);
    assert.notStrictEqual(await stampOf(call), null);
  });

  test('ask > a button whose own handler calls it asks at that very click', async (t) => {
    const { call, page } = await clickPage();
    await call(({ omega }, button) => {
      document.querySelector(button).addEventListener('click', () => { omega.notifications.ask(); });
    }, BUTTON);

    await page.click(BUTTON);

    await t.waitFor(async () => assert.strictEqual(await timesAsked(call), 1), wait);
  });

  // What the other tab's question leaves in the storage the two share
  const askInAnotherTab = (call) => call(({ omega }) => { omega.storage.set('pushNotifications.timestamp', Date.now()); });

  test('ask > omega\'s own that waits for a click asks nothing there once another tab has asked meanwhile', async () => {
    const { call, page } = await clickPage();
    await startAsking(call, { automatic: true });

    await askInAnotherTab(call);
    await page.click(WORDS);

    await settled(call);
    assert.strictEqual(await timesAsked(call), 0);
  });

  test('ask > a page that asks while omega\'s own waits for a click gets one question at that click, whatever another tab asked', async () => {
    const { call, page } = await clickPage();
    await startAsking(call, { automatic: true });
    await startAsking(call);

    await askInAnotherTab(call);
    await page.click(WORDS);

    await settled(call);
    assert.strictEqual(await timesAsked(call), 1);
  });

  test('ask > a page\'s own that waits for a click asks there, though omega\'s own joined it and another tab asked', async () => {
    const { call, page } = await clickPage();
    await startAsking(call);
    await startAsking(call, { automatic: true });

    await askInAnotherTab(call);
    await page.click(WORDS);

    await settled(call);
    assert.strictEqual(await timesAsked(call), 1);
  });

  // Both wait for the worker, so the page's call comes in the very moment omega's own is given up.
  test('ask > a page\'s own that comes just as omega\'s own is given up to its rest asks all the same', async () => {
    const { call } = await pushPage();

    const asked = await call(async ({ omega, question }, ago) => {
      omega.storage.set('pushNotifications.timestamp', Date.now() - ago);
      omega.notifications.ask({ automatic: true });
      await omega.serviceWorker.registered;
      await omega.notifications.ask();
      return question.timesAsked();
    }, HOUR);

    assert.strictEqual(asked, 1);
  });

  test('ask > two calls at once are one question, and neither is over before it is', async (t) => {
    const { call } = await pushPage();

    await call(({ omega, question }) => {
      question.standIn({ says: null });
      window.__over = 0;
      const ask = () => omega.notifications.ask().then(() => { window.__over += 1; });
      window.__asking = Promise.all([ask(), ask()]);
    });
    await t.waitFor(async () => assert.strictEqual(await timesAsked(call), 1), wait);
    assert.strictEqual(await call(() => window.__over), 0);

    await call(({ question }) => question.answer('default'));
    await settled(call);
    assert.strictEqual(await timesAsked(call), 1);
  });

  for (const [named, said] of [
    ['a yes', 'granted'], ['a no', 'denied'], ['a question the person closes', 'default'], ['a call that throws', 'error'],
  ]) {
    test(`isAsking > is true while the question stands, and false before it and after ${named}`, async (t) => {
      const { call } = await pushPage();
      const isAsking = () => call(({ omega }) => omega.notifications.isAsking());
      await call(({ question }) => question.standIn({ says: null }));
      assert.strictEqual(await isAsking(), false);

      await startAsking(call);
      await t.waitFor(async () => assert.strictEqual(await timesAsked(call), 1), wait);
      assert.strictEqual(await isAsking(), true);

      // A yes goes on to the push service, which this Chrome does not reach, so the case waits for no more than the question
      await call(({ question }, answer) => question.answer(answer), said);
      await t.waitFor(async () => assert.strictEqual(await isAsking(), false), wait);
    });
  }

  for (const [method, named] of [['ask', 'a page\'s own question'], ['subscribe', 'the question of a button']]) {
    test(`${method} > ${named} comes an hour after the last one all the same, and keeps the new time`, async () => {
      const { call } = await pushPage();

      const seen = await call(async ({ omega, question }, name, ago) => {
        const before = Date.now();
        omega.storage.set('pushNotifications.timestamp', before - ago);
        // The person closes it, which is no subscription
        await omega.notifications[name]().catch(() => {});
        return { asked: question.timesAsked(), isNew: omega.storage.get('pushNotifications.timestamp') >= before };
      }, method, HOUR);

      assert.deepStrictEqual(seen, { asked: 1, isNew: true });
    });
  }

  // Such a browser refuses a call outside a click at once and shows nothing, so there was no question.
  test('subscribe > in a browser that wants a click, counts a question and keeps its time within a click alone', async (t) => {
    const { call, page } = await clickPage({ modules: { watch: path.join(__dirname, '..', '..', 'lib', 'page', 'watch.js') } });
    await call(({ omega, watch }, button) => {
      window.__events = watch.callsOf(omega.analytics, 'event');
      window.__subscribe = () => omega.notifications.subscribe().catch(() => {});
      document.querySelector(button).addEventListener('click', window.__subscribe);
    }, BUTTON);
    const seen = () => call(({ omega }) => ({
      counted: window.__events.filter(([name]) => name === 'notification_permission_request').length,
      isStamped: omega.storage.get('pushNotifications.timestamp') !== undefined,
    }));

    await call(async () => { await window.__subscribe(); });
    assert.deepStrictEqual(await seen(), { counted: 0, isStamped: false });

    await page.click(BUTTON);
    await t.waitFor(async () => assert.deepStrictEqual(await seen(), { counted: 1, isStamped: true }), wait);
  });

  for (const [named, answer, asks] of [
    ['asks once the worker is registered', { body: '' }, 1],
    ['asks nothing when the registration fails', { status: 404 }, 0],
  ]) {
    test(`ask > on a page whose worker is still on its way it waits, and ${named}`, async (t) => {
      const { routes, arrive } = heldWorker(t, answer);
      const { call } = await openPushPage({ routes });
      // A registration that fails can be an error of the page's own, which this case makes on purpose
      await call(() => { window.addEventListener('unhandledrejection', (event) => event.preventDefault()); });

      await startAsking(call);
      assert.strictEqual(await isAskedSoon(t, call), false);

      arrive();
      await settled(call);
      assert.strictEqual(await timesAsked(call), asks);
    });
  }

  test('syncSubscription > while the worker is on its way, Firebase looks for no worker file of its own', async (t) => {
    const OWN_WORKER = '/firebase-messaging-sw.js';
    const { routes, arrive } = heldWorker(t, { body: '' });
    const { call, requests } = await openPushPage({ permissions: ['notifications'], routes: { ...routes, [OWN_WORKER]: { body: '' } } });

    await call(({ omega }) => { window.__synced = omega.notifications.syncSubscription(); });
    await happensWithin(t, () => assert.notStrictEqual(requests(OWN_WORKER).length, 0), briefly);
    arrive();
    await call(async () => { await window.__synced; });

    assert.deepStrictEqual(requests(OWN_WORKER), []);
  });

  test('getToken > with a permission nobody gave it answers null, and nobody is asked', async () => {
    const { call } = await pushPage();

    const seen = await call(async ({ omega, question }) => ({ token: await omega.notifications.getToken(), asked: question.timesAsked() }));

    assert.deepStrictEqual(seen, { token: null, asked: 0 });
  });
});
