/**
 * `casePage` over a real Chrome (skipped where none is installed): what a case's
 * page is given, what comes back from it, and every way it refuses to be silent.
 * The cases here run on a door bound as a framework binds its own; a case that
 * has to FAIL is read off a scratch suite the kit's runner starts.
 *
 * Run: npm test -- test/runner/chrome/case-page.test.js
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const door = require('@omega.js/devkit/test');
const { createCasePage, createBootedPage } = require('@omega.js/devkit/test/case-page');
const { pageBundle } = require('@omega.js/devkit/test/page-bundle');
const { skipMissingApp } = require('@omega.js/devkit/test/missing-app');
const { chromeMissing } = require('@omega.js/devkit/test/browser');

const { describe, writeTree, writeLinkedTree, runKitFixture, marked, failureOf, SPAWN_TIMEOUT } = door;
const { test } = skipMissingApp(door);

// The package whose esbuild bundles the fixtures, as a framework's own root does.
const CLIENT = path.resolve(__dirname, '..', '..', '..', '..', 'client');

const PAGES = writeTree({
  'always.js': 'export default { name: "the one every page holds" };\n',
  'omega.js': 'export default { config: null, async initialize(config) { this.config = config; } };\n',
  'unit.js': [
    'import { greeting } from "fixture:words";',
    'export const greet = (name) => `${greeting} ${name}`;',
    'export function breaks() {',
    '  throw new TypeError("the unit broke");',
    '}',
  ].join('\n'),
  'throws.js': 'throw new RangeError("the module broke while it loaded");\n',
}, 'devkit-case-page-');
const UNIT = path.join(PAGES, 'unit.js');
const STUBS = { 'fixture:words': 'export const greeting = "hello";' };

const casePage = createCasePage({
  bundle: pageBundle({ frameworkRoot: CLIENT, always: { base: path.join(PAGES, 'always.js'), omega: path.join(PAGES, 'omega.js') } }),
});
const bootedPage = createBootedPage(casePage);

// This line of this file, for a stack to name.
const lineHere = () => Number(/case-page\.test\.js:(\d+):/.exec(new Error().stack.split('\n')[2])[1]);

describe('a page of the case\'s own', () => {
  const leaves = (loaded, turn) => {
    const found = [document.cookie, localStorage.getItem('left')];
    document.cookie = `left=${turn}`;
    localStorage.setItem('left', turn);
    return found;
  };

  for (const turn of ['first', 'second']) {
    test(`the ${turn} of two cases finds no cookie and no storage of the other`, async () => {
      const { call } = await casePage();
      assert.deepStrictEqual(await call(leaves, turn), ['', null]);
      assert.deepStrictEqual(await call(leaves, 'again'), [`left=${turn}`, turn], 'the case itself finds what it left');
    });
  }

  test('it takes the case\'s address, markup, cookies, time zone, media and permissions', async () => {
    const { call } = await casePage({
      url: 'https://shop.test/pricing?plan=a#top',
      html: '<html data-theme-id="classy"><main id="root">Hi</main>',
      cookies: { _fbc: 'fb.1.2.CLICK', session: 'abc' },
      timeZone: 'Asia/Tokyo',
      media: { 'prefers-color-scheme': 'dark' },
      permissions: ['notifications'],
    });
    const seen = await call(() => ({
      href: location.href,
      secure: isSecureContext,
      theme: document.documentElement.dataset.themeId,
      text: document.getElementById('root').textContent,
      cookies: document.cookie.split('; ').sort(),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      hour: new Date(0).getHours(),
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      notify: Notification.permission,
    }));
    assert.deepStrictEqual(seen, {
      href: 'https://shop.test/pricing?plan=a#top',
      secure: true,
      theme: 'classy',
      text: 'Hi',
      cookies: ['_fbc=fb.1.2.CLICK', 'session=abc'],
      zone: 'Asia/Tokyo',
      hour: 9,
      dark: true,
      notify: 'granted',
    });
  });

  test('a page on plain http has no crypto.subtle and no randomUUID', async () => {
    const { call } = await casePage({ url: 'http://insecure.test/' });
    assert.deepStrictEqual(await call(() => [typeof crypto.subtle, typeof crypto.randomUUID]), ['undefined', 'undefined']);
  });

  test('an option it does not take is refused by name', async () => {
    await assert.rejects(casePage({ cookie: 'a=1' }), { message: 'casePage() takes no option "cookie"' });
  });
});

describe('load and call', () => {
  test('a call is handed every loaded module by name, the framework\'s own among them, a stubbed import answered', async () => {
    const { load, call } = await casePage();
    await load({ unit: UNIT }, { stubs: STUBS });
    assert.deepStrictEqual(
      await call(({ base, unit }, name) => ({ base: base.name, greeted: unit.greet(name) }), 'Ada'),
      { base: 'the one every page holds', greeted: 'hello Ada' },
    );
    await assert.rejects(load({ unit: UNIT }), /load\(\) runs once per page/);
  });

  test('a booted page holds the modules and the client initialized with the config, and none named leaves the client alone', async () => {
    const booted = await bootedPage({ config: { environment: 'testing' }, modules: { unit: UNIT }, stubs: STUBS, html: '<p id="here"></p>' });
    assert.deepStrictEqual(
      await booted.call(({ omega, unit }) => [omega.config, unit.greet('Ada'), document.querySelector('#here') !== null]),
      [{ environment: 'testing' }, 'hello Ada', true],
    );

    const left = await bootedPage();
    assert.strictEqual(await left.call(({ omega }) => omega.config), null);
  });

  test('an answer JSON cannot hold fails naming where, and so does such an argument', async () => {
    const { call } = await casePage();
    await assert.rejects(call(() => ({ banner: { root: document.body } })), {
      message: 'the page answered what is not plain JSON: value.banner.root is a HTMLBodyElement instance',
    });
    await assert.rejects(call(() => 1, { onFill: () => {} }), { message: 'call() hands the page plain JSON: argument 1.onFill is a function' });
  });

  test('an error in the page fails at the line that called it, its cause in the real file', async () => {
    const { load, call } = await casePage();
    await load({ unit: UNIT }, { stubs: STUBS });
    const line = lineHere() + 1;
    const error = await call(({ unit }) => unit.breaks()).catch((thrown) => thrown);
    assert.strictEqual(error.name, 'TypeError');
    assert.strictEqual(error.message, 'the unit broke');
    assert.match(error.stack.split('\n')[1], new RegExp(`case-page\\.test\\.js:${line}:`));
    assert.match(error.cause.stack, /unit\.js:4:9/);
  });

  test('a name the page does not hold says how to hand it over', async () => {
    const { call } = await casePage();
    const held = 'in Node';
    await assert.rejects(call(() => held), { name: 'ReferenceError', message: /^held is not defined \(a page function closes over nothing in Node: / });
  });

  test('a module that throws while it loads fails the load with its own error', async () => {
    const { load } = await casePage();
    await assert.rejects(load({ throws: path.join(PAGES, 'throws.js') }), { name: 'RangeError', message: 'the module broke while it loaded' });
  });
});

describe('requests', () => {
  test('a request to another origin is answered by its route, preflight and all, and read back in Node', async () => {
    const { call, requests } = await casePage({
      routes: { 'POST /omega/intent': ({ body }) => ({ status: 201, json: { echoed: body.plan }, headers: { 'omega-properties': '{"usage":1}' } }) },
    });
    const answered = await call(async () => {
      const response = await fetch('https://api.brand.test/omega/intent?trial=1', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer x' }, body: JSON.stringify({ plan: 'premium' }),
      });
      return { status: response.status, data: await response.json(), properties: response.headers.get('omega-properties') };
    });
    assert.deepStrictEqual(answered, { status: 201, data: { echoed: 'premium' }, properties: '{"usage":1}' });

    const [{ headers, ...asked }, ...more] = requests();
    assert.deepStrictEqual(asked, {
      method: 'POST',
      url: 'https://api.brand.test/omega/intent?trial=1',
      path: '/omega/intent',
      query: { trial: '1' },
      body: { plan: 'premium' },
      kind: 'route',
    });
    assert.strictEqual(headers.authorization, 'Bearer x');
    assert.deepStrictEqual(more, [], 'the page\'s own load and the preflight are no requests of the case');
    assert.strictEqual(requests('POST https://api.brand.test/omega/intent').length, 1);
    assert.strictEqual(requests('GET /omega/intent').length, 0);
  });

  test('an event to a tracking or error service is recorded and answered 204', async (t) => {
    const { call, requests } = await casePage();
    const statuses = await call(async () => {
      navigator.sendBeacon('https://www.google-analytics.com/g/collect', '{"en":"purchase"}');
      const sentry = await fetch('https://o1.ingest.us.sentry.io/api/1/envelope/', { method: 'POST', body: 'event' });
      return [sentry.status];
    });
    assert.deepStrictEqual(statuses, [204]);
    await t.waitFor(() => assert.deepStrictEqual(
      requests().map(({ url, body, kind }) => [url, body, kind]).sort(),
      [
        ['https://o1.ingest.us.sentry.io/api/1/envelope/', 'event', 'beacon'],
        ['https://www.google-analytics.com/g/collect', { en: 'purchase' }, 'beacon'],
      ],
    ), { timeout: SPAWN_TIMEOUT });
  });

  test('an aborted route is a dead network to a fetch, and leaves a page that navigates where it is', async (t) => {
    const { call, requests } = await casePage({ routes: { '/build.json': { abort: true }, 'GET /signup': { abort: true } } });
    assert.strictEqual(await call(() => fetch('/build.json').catch((error) => error.name)), 'TypeError');
    await call(() => { window.kept = true; location.href = '/signup?next=%2Fpricing'; });
    await t.waitFor(() => assert.deepStrictEqual(requests('/signup').map(({ query }) => query), [{ next: '/pricing' }]), { timeout: SPAWN_TIMEOUT });
    assert.deepStrictEqual(await call(() => [window.kept, location.pathname]), [true, '/']);
  });

  test('a service worker registers from its route', async () => {
    const { call, requests } = await casePage({ routes: { '/service-worker.js': { body: 'self.version = 1;' } } });
    assert.strictEqual(await call(async () => (await navigator.serviceWorker.register('/service-worker.js')).scope), 'https://brand.test/');
    assert.strictEqual(requests('/service-worker.js').length, 1);
  });

  test('a suite that asks a service worker the moment it appears is answered', async () => {
    const { call, page } = await casePage({ routes: { '/service-worker.js': { body: 'self.version = 1;' } } });
    const asked = new Promise((resolve, reject) => {
      page.browserContext().on('targetcreated', (target) => {
        if (target.type() === 'service_worker') target.worker().then((worker) => worker.evaluate(() => self.version)).then(resolve, reject);
      });
    });

    const [version] = await Promise.all([
      asked,
      call(async () => { await navigator.serviceWorker.register('/service-worker.js'); }),
    ]);

    assert.strictEqual(version, 1);
  });

  // The next page is open before the sending one closes, as a late request of an ended case
  // meets it: a request outlives its page by less time than a page takes to open.
  test('a request sent as its page closes is no request of the next page, and no fault of it', async () => {
    const closing = await casePage({ routes: { '/late': { json: {} } } });
    const next = await casePage();
    await closing.call(() => {
      for (let sent = 0; sent < 50; sent += 1) fetch('https://late.test/late', { headers: { 'x-late': '1' } }).catch(() => {});
    });
    await closing.page.close();
    // A round trip to the server and back, behind every one of those.
    await next.call(() => fetch('/favicon.ico').catch(() => {}));
    assert.deepStrictEqual(next.requests(), []);
  });

  test('a key no request could match is refused when the page opens', async () => {
    await assert.rejects(casePage({ routes: { 'omega/intent': { json: {} } } }), /"omega\/intent" is no route key/);
  });
});

describe('the page\'s clock', () => {
  test('a pending call waits out fifteen minutes the case steps over', async () => {
    const { call, clock } = await casePage({ routes: { '/poll': { json: { done: true } } } });
    await clock.pause();
    const waited = call(async () => {
      const started = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 900_000));
      const { done } = await (await fetch('/poll')).json();
      return { done, minutes: Math.round((Date.now() - started) / 60_000) };
    });
    let settled = false;
    waited.then(() => { settled = true; });

    await clock.advance(899_000);
    assert.strictEqual(await call(() => 'awake'), 'awake');
    assert.strictEqual(settled, false);
    await clock.advance(2_000);
    assert.deepStrictEqual(await waited, { done: true, minutes: 15 });
  });

  test('a step of a clock that still runs is refused', async () => {
    const { clock } = await casePage();
    await assert.rejects(clock.advance(1000), /await clock\.pause\(\) first/);
  });
});

describe('a case that has to fail', { skip: chromeMissing(__dirname) }, () => {
  // One suite of its own, so each case's end is the kit's to report. It finds puppeteer by a link, as an install has it.
  const dir = writeLinkedTree({
    'package.json': '{ "private": true }',
    'cases.test.js': `
const { describe, test, before } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))});
const { createCasePage } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test/case-page'))});
const casePage = createCasePage({ bundle: async () => ({ code: '', sourced: (stack) => stack }) });

test('asks for what no route answers', async () => {
  const { call } = await casePage();
  await call(() => fetch('https://api.brand.test/omega/orders').catch(() => {}));
});
test('opens a popup no route answers', async () => {
  const { call, requests } = await casePage();
  await call(() => { window.open('https://share.test/post?u=1'); });
  while (requests().length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
});
test('throws outside every call', async () => {
  const { call } = await casePage();
  await call(() => new Promise((resolve) => { setTimeout(() => { setTimeout(resolve); throw new Error('a late break'); }); }));
});
test('asks a question nobody answers', async () => {
  const { call } = await casePage();
  await call(() => { confirm('Delete it?'); });
});
test('answers the question it is asked', async () => {
  const { call, page } = await casePage();
  page.on('dialog', (dialog) => dialog.accept());
  if (!await call(() => confirm('Delete it?'))) throw new Error('not accepted');
});
test('is given a route that breaks', async () => {
  const { call } = await casePage({ routes: { '/a': () => { throw new Error('the route broke'); } } });
  await call(() => fetch('/a').catch(() => {}));
});
test('fails its own check first', async () => {
  const { call } = await casePage();
  await call(() => fetch('/b').catch(() => {}));
  throw new Error('its own check');
});
test('leaves the next case a clean page', async () => {
  const { requests } = await casePage();
  if (requests().length) throw new Error('not clean');
});
for (const turn of [1, 2, 3]) test('ends while its page reloads ' + turn, async () => {
  const { call, requests, page } = await casePage();
  await call(() => { addEventListener('pagehide', () => {}); });
  page.reload().catch(() => {});
  while (requests('/').length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
});
test('closes its own page', async () => {
  const { call, page } = await casePage();
  await call(() => fetch('/c').catch(() => {}));
  await page.browserContext().close();
});
for (const turn of [1, 2]) test('follows a page closed under the door ' + turn, () => {});
// What each script does at its end, a request of '/after', is how the case knows it ran.
const THROWS = 'setTimeout(() => fetch("/after")); throw new Error("thrown at the start");';
for (const [name, open] of Object.entries({
  'a popup that throws': () => { window.open('/throws'); },
  'a popup written to throw': (modules, script) => { window.open('about:blank').document.write(script); },
  'a frame of another site that throws': () => { document.body.append(Object.assign(document.createElement('iframe'), { src: 'https://other.test/throws' })); },
  'a service worker that throws': async () => { await navigator.serviceWorker.register('/worker.js'); },
  'a popup that asks': () => { window.open('/asks'); },
})) test('opens ' + name, async () => {
  const { call, requests } = await casePage({ routes: {
    '/throws': { body: '<script>' + THROWS + '</script>' },
    '/worker.js': { body: 'setTimeout(() => { ' + THROWS + ' });' },
    '/asks': { body: '<script>alert("Read me"); fetch("/after")</script>' },
    '/after': { json: {} },
  } });
  await call(open, '<script>' + THROWS + '</script>');
  const limit = Date.now() + 5000;
  while (requests('/after').length === 0 && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setTimeout(resolve, 200));
});
describe('a hook', () => {
  before(() => casePage());
  test('never runs', () => {});
});
`,
    // Chrome opens at the file's first page, which takes longer than the first case is given.
    'late.test.js': `
const { test } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))});
const { createCasePage } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test/case-page'))});
const casePage = createCasePage({ bundle: async () => ({ code: '', sourced: (stack) => stack }) });

test('runs out while its page opens', { timeout: 20 }, async () => {
  const { call } = await casePage();
  await call(() => fetch('https://first.test/of-the-first-case').catch(() => {}));
});
test('follows the one that ran out', async () => {
  await casePage();
  await new Promise((resolve) => setTimeout(resolve, 1000));
});
`,
  }, 'devkit-case-page-fails-', { puppeteer: path.dirname(require.resolve('puppeteer/package.json')) });
  let output = '';
  const failure = (name) => failureOf(output, name);

  door.before(() => { ({ output } = runKitFixture(dir)); });

  test('it names each request no route answers, a popup\'s too', () => {
    assert.match(failure('asks for what no route answers'), /no route answers GET https:\/\/api\.brand\.test\/omega\/orders/, output);
    assert.match(failure('opens a popup no route answers'), /no route answers GET https:\/\/share\.test\/post\?u=1/, output);
  });

  test('it names an error the page threw outside every call, and a route that broke', () => {
    assert.match(failure('throws outside every call'), /the page threw outside every call: [^]*a late break/, output);
    assert.match(failure('is given a route that breaks'), /the route "\/a": the route broke/, output);
  });

  test('a confirm no listener answers is dismissed and named, and an answered one is not', () => {
    assert.match(failure('asks a question nobody answers'), /a confirm no listener answered: Delete it\?/, output);
    assert.ok(marked(output, '✓', 'answers the question it is asked'), output);
  });

  test('its own failure is the one reported, and the next case starts clean', () => {
    assert.match(failure('fails its own check first'), /its own check/, output);
    assert.ok(marked(output, '✓', 'leaves the next case a clean page'), output);
  });

  // Chrome loses most closes that meet a page with a pagehide listener on its way to another document.
  test('a case that ends while its page reloads still ends, and passes', () => {
    for (const turn of [1, 2, 3]) assert.ok(marked(output, '✓', `ends while its page reloads ${turn}`), output);
  });

  test('a page that does not close fails its own case alone, its other faults named beside it', () => {
    assert.match(failure('closes its own page'), /Failed to find context with id/, output);
    assert.match(failure('closes its own page'), /no route answers GET https:\/\/brand\.test\/c/, output);
    for (const turn of [1, 2]) assert.ok(marked(output, '✓', `follows a page closed under the door ${turn}`), output);
  });

  test('a page still opening when its case runs out is no page of the next case', () => {
    assert.ok(failure('runs out while its page opens'), output);
    assert.ok(marked(output, '✓', 'follows the one that ran out'), output);
  });

  test('what its page opens is heard too: an error in a popup, another site\'s frame or a service worker, a popup\'s question', () => {
    for (const name of ['a popup that throws', 'a popup written to throw', 'a frame of another site that throws', 'a service worker that throws']) {
      assert.match(failure(`opens ${name}`), /the page threw outside every call: [^]*thrown at the start/, output);
    }
    assert.match(failure('opens a popup that asks'), /a alert no listener answered: Read me/, output);
  });

  test('a page opened outside a running case is refused', () => {
    assert.match(output, /casePage\(\) opens a page for the running case/);
  });
});
