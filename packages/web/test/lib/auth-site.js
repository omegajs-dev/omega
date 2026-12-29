/**
 * A brand's site for the sign-in suites: its auth pages, `/token`, `/app`, the checkout, the page after a
 * payment, the 404 page and the short links as a build renders them, beside plain pages. Each runs its own scripts
 * as it loads, so a case walks from page to page as a person does, in one tab or in two.
 * Google's servers and the backend answer on the case's routes.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { casePage, happensWithin, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { paintIdentity } = require('@omega.js/client/modules/identity-paint.js');
const { scriptJson } = require('@omega.js/client/modules/script-json.js');

const { consumerAliasPlugin } = require('../../dist/consumer-aliases.js');
const { pageBundle } = require('../../dist/vendor/devkit/test/page-bundle.js');
const { callPage } = require('../../dist/vendor/devkit/test/page-call.js');
const { settledDoc } = require('../../dist/vendor/devkit/test/settled-doc.js');
const { brandSite } = require('./brand-site.js');
const { readBuildJson, readPageConfig } = require('./build.js');
const {
  googleAuth, googleTrip, session, claimsOf, AUTH, EMULATED_AUTH, DEV_PORTS, CLOUD,
} = require('./google-auth.js');
const { shippedBundle } = require('./shipped-page.js');
const { WEB, CORE_DIR, THEMES_DIR } = require('./web-target.js');

const ORIGIN = 'https://brand.test';
const BRAND = { id: 'myapp', name: 'MyApp', url: ORIGIN };

// The site's config file: a website and its backend, push off as on every quiet page.
const SITE = {
  brand: BRAND,
  client: { pushNotifications: { enabled: false } },
  targets: { web: { type: 'web' }, api: { type: 'backend' } },
};

// Where a page trades its session, or a private key, for a custom token.
const TOKEN = 'POST /omega/user/token';

// The framework's short links to its auth pages (`/login`, `/join`), each a redirect page named for its path.
const SHORT_LINKS = fs.readdirSync(path.join(WEB, 'defaults', 'pages', 'redirects', 'auth')).map((file) => `/${path.parse(file).name}`);

// The pages a build renders, and the plain ones beside them, by path.
const RENDERED = ['/signin', '/signup', '/reset', '/token', '/agree', '/app', '/payment/checkout', '/payment/confirmation', ...SHORT_LINKS];
// The addresses no page stands at, where the host answers with the 404 page.
const MISSING = ['/nowhere', '/nowhere/'];
const PLAIN = { '/': '', '/blog': '', '/pricing': '', '/dashboard/stream': '' };

// The one request a page sends for its signed-in person by itself, and where it reads their account.
const ACTIVITY = 'POST /omega/user/activity';
const ACCOUNT = 'GET /case/account';

// What the pages load in place of their own scripts.
const PAGE_SCRIPT = '/assets/page.js';
const REDIRECT_SCRIPT = '/assets/redirect.js';
const ENTRIES = {
  [PAGE_SCRIPT]: path.join(__dirname, 'page', 'auth-site.js'),
  [REDIRECT_SCRIPT]: path.join(CORE_DIR, 'js', 'layouts', 'modules', 'utilities', 'redirect.js'),
};

const bundled = pageBundle({
  frameworkRoot: WEB,
  // What every web page runs ahead of its client.
  first: [path.join(CORE_DIR, 'js', 'first-paint.js')],
  plugins: [consumerAliasPlugin({ coreDir: CORE_DIR, themesDir: THEMES_DIR })],
});

const shipped = shippedBundle();

const READY_FORM = '#auth-form[data-form-state="ready"]';
const EMAIL_BUTTON = '#auth-form button[data-provider="email"]:not(.d-none)';

// Who signs in where a case names nobody.
const PERSON = 'a@brand.test';

/** The custom token the backend answers for an account, and the one Google signs that account in by. */
const tokenFor = (email) => `token-of-${email}`;

/** An address as what it names: its page, and each value of its query however it is encoded. */
function addressOf(href) {
  const { protocol, host, pathname, searchParams, hash } = new URL(href, ORIGIN);
  return { page: `${protocol}//${host}${pathname}`, query: Object.fromEntries(searchParams), hash };
}

// A page with this site's script in place of its own, and the one style rule its look is read by.
function served(html, { script, config, prefix }) {
  const $ = cheerio.load(html);
  $('script, noscript, link').remove();
  if (prefix) $('html').attr('data-omega-path-prefix', prefix);
  // The one script of a built head that shows the person the browser saved
  $('head').append(`<script>(${paintIdentity})(window);</script>`);
  $('head').append('<style>.d-none { display: none !important; }</style>');
  $('body').append(
    `<script>self.OMEGA_BUILD_JSON = ${scriptJson({ config })};</script>`,
    `<script defer src="${script}"></script>`,
  );
  return $.html();
}

// Every page's answer, by route key.
function pageRoutes({ rendered, pages, prefix, environment, worker }) {
  // What the site's own build says of the brand
  const { backend, payment, captcha, client: site } = readBuildJson(rendered).config;
  const page = (html, { auth, pushNotifications, script = PAGE_SCRIPT }) => ({
    body: served(html, {
      script,
      prefix,
      config: {
        ...PAGE_CONFIG,
        environment,
        brand: BRAND,
        cloud: CLOUD,
        auth,
        backend,
        payment,
        captcha,
        pushNotifications,
        serviceWorker: { enabled: worker },
        ...(environment === 'development' ? { dev: { ports: DEV_PORTS } } : {}),
      },
    }),
  });

  return Object.fromEntries([
    ...[...RENDERED.map((at) => [at, at]), ...MISSING.map((at) => [at, '/404'])].map(([at, from]) => {
      const html = rendered.get(from);
      // Who may see the page, what it calls each way to sign in, as the client lays the two together, and
      // what it says of notifications
      const { client, auth } = readPageConfig(rendered, html);
      return [at, page(html, {
        auth: { ...client?.auth, ...auth },
        pushNotifications: client?.pushNotifications,
        script: SHORT_LINKS.includes(at) ? REDIRECT_SCRIPT : PAGE_SCRIPT,
      })];
    }),
    ...Object.entries({ ...PLAIN, ...pages }).map(([at, held]) => {
      const { body, policy = 'public' } = typeof held === 'string' ? { body: held } : held;
      return [at, page(`<html data-page-path="${at}"><body><main>${body}</main></body></html>`, {
        auth: { config: { policy } }, pushNotifications: site.pushNotifications,
      })];
    }),
  ].map(([at, answer]) => [`GET ${prefix}${at}`, answer]));
}

// In every page, ahead of its scripts: each place it was sent, each line its console was given, and the
// errors among them.
function record() {
  const seen = { sentTo: [], printed: [], errors: [] };
  window.__seen = seen;
  navigation.addEventListener('navigate', ({ destination }) => {
    if (!destination.sameDocument) seen.sentTo.push(destination.url);
  });

  const textOf = (value) => {
    if (value instanceof Error) return `${value.stack} ${value.cause ?? ''}`;
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return String(value);
    }
  };
  ['log', 'info', 'warn', 'error', 'debug', 'group', 'groupCollapsed'].forEach((method) => {
    const print = console[method];
    console[method] = (...args) => {
      const line = args.map(textOf).join(' ');
      seen.printed.push(line);
      if (method === 'error') seen.errors.push(line);
      print.apply(console, args);
    };
  });
}

/** One tab of the site, and what a person does in it. `records` is the site's: who waits for theirs, and how often it was asked for. */
async function tabOf(t, page, prefix, records) {
  await page.evaluateOnNewDocument(record);
  const wait = { timeout: SPAWN_TIMEOUT };

  /** Wait for an auth page's form to take input, its tab in front: Chrome holds a press on a hidden one. */
  async function form(at) {
    await page.bringToFront();
    await t.waitFor(() => assert.strictEqual(new URL(page.url()).pathname, `${prefix}${at}`), wait);
    await page.waitForSelector(READY_FORM, wait);
  }

  async function fill(selector, text) {
    await page.$eval(selector, ($field) => { $field.value = ''; });
    await page.type(selector, text);
  }

  /** What the tab's pages have kept under this key so far (page/auth-site.js), read on a page of the site. */
  const kept = (key) => page.evaluate((wanted) => JSON.parse(sessionStorage.getItem(wanted) ?? '[]'), key);
  const askedOn = () => kept('case:asked');

  return {
    page,
    form,
    open: (address) => page.goto(new URL(address, ORIGIN).href, { waitUntil: 'domcontentloaded' }),
    press: (selector) => page.click(selector),
    async signIn(email = PERSON, password = 'a-password') {
      await form('/signin');
      await fill('#email', email);
      await fill('#password', password);
      await page.click(EMAIL_BUTTON);
    },
    async signUp(email = 'new@brand.test') {
      await form('/signup');
      await fill('#email', email);
      await fill('#password', 'a-password');
      await page.click('#consent-legal');
      await page.click(EMAIL_BUTTON);
    },
    async pressGoogle() {
      await form('/signin');
      await page.click('#auth-form button[data-provider="google.com"]');
    },
    async askReset(email) {
      await form('/reset');
      await fill('#email', email);
      await page.click(EMAIL_BUTTON);
    },
    /** Press Back, and wait until Chrome has brought the page before out of its back/forward cache, as it was left. */
    async backFromCache() {
      const session = await page.createCDPSession();
      const seen = { restored: false, dropped: [] };
      session.on('Page.frameNavigated', ({ type }) => { seen.restored ||= type === 'BackForwardCacheRestore'; });
      session.on('Page.backForwardCacheNotUsed', ({ notRestoredExplanations }) => {
        seen.dropped.push(...notRestoredExplanations.map(({ reason }) => reason));
      });
      await session.send('Page.enable');

      // The tab's own address is up to date only once this is told.
      const moved = new Promise((resolve) => { page.once('framenavigated', resolve); });
      await page.evaluate(() => { window.history.back(); });
      await moved;
      await t.waitFor(() => assert.ok(seen.restored, `Chrome kept no page to bring back: ${seen.dropped}`), wait);
    },
    /** Wait until the tab shows the page at this address. */
    lands: (address) => t.waitFor(() => assert.deepStrictEqual(addressOf(page.url()), addressOf(address)), wait),
    /** The email of the account the website is signed in as, or null, once the page has heard it. */
    async who() {
      await page.bringToFront();
      await page.waitForFunction(() => window.__omega, wait);
      return callPage(page, async () => {
        const omega = await window.__omega.ready;
        await omega.auth.settled;
        return omega.firebaseAuth.currentUser?.email ?? null;
      });
    },
    /**
     * Have somebody else sign in over the person on the open page, as a sign-in in another tab does, up to the moment
     * the page holds them. With `isHeld` their record stays on its way: Firebase has them, and the page still the last person.
     * @returns {Promise<() => void>} Lets that record come.
     */
    async signInOver(email, { isHeld = false } = {}) {
      const { promise, resolve: arrive } = Promise.withResolvers();
      t.after(arrive);
      if (isHeld) records.awaited.set(email, promise);
      const before = records.asked(email);
      await page.evaluate((next) => { window.__omega.auth.signInWithEmailAndPassword(next, 'a-password'); }, email);
      await t.waitFor(async () => {
        if (isHeld) assert.ok(records.asked(email) > before, 'their record is asked for');
        else assert.strictEqual(await page.evaluate(() => window.__omega.auth.user.email), email);
      }, wait);
      return arrive;
    },
    /** Have the open page hear that the account's document changed, as the case answers it now: the plan it holds after that. */
    accountChanged: () => callPage(page, async () => {
      await window.__accountChanged();
      return window.__omega.auth.user.plan;
    }),
    /** What `/token` asks, once it asks: who wants in, and as which account. */
    async question() {
      await page.bringToFront();
      await page.waitForSelector('#token-allow', { visible: true, ...wait });
      return page.evaluate(() => {
        const wordsOf = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ').trim();
        return { who: wordsOf('token-who'), account: wordsOf('token-account') };
      });
    },
    /** Who an auth page offers to go on with, in order: the id each button hands Firebase, and its words. */
    providers: () => page.$$eval('#auth-form button[data-provider]:not([data-provider="email"])', ($buttons) => (
      $buttons.filter(($button) => $button.checkVisibility()).map(($button) => ({ id: $button.dataset.provider, words: $button.innerText.trim() }))
    )),
    /** Whether an element on screen says this and nothing else, in capitals or not. */
    says: (words) => page.$$eval('body *', ($all, wanted) => (
      $all.some(($one) => $one.checkVisibility() && $one.textContent.trim().toLowerCase() === wanted)
    ), words),
    /** What was done about push: how often the tab's pages asked the person, whether this one loaded Firebase's messaging, and the errors it logged of it. */
    pushes: async () => ({
      asked: (await askedOn()).length,
      ...await page.evaluate(() => ({
        loaded: window.__omega.firebaseApp.container.getProvider('messaging').isComponentSet(),
        errors: window.__seen.errors.filter((line) => /subscri|notification|messaging/i.test(line)),
      })),
    }),
    /** The path of each page of the tab that asked the person about notifications so far, once for each question. */
    askedOn,
    /** Wait until these pages have asked, in this order, and no other one has. */
    asks: (pages) => t.waitFor(async () => assert.deepStrictEqual(await askedOn(), pages), wait),
    /** The pages that asked, once the open one has had a moment to ask beside these. */
    async askedSoon(pages = []) {
      await happensWithin(t, async () => assert.notDeepStrictEqual(await askedOn(), pages), { timeout: 750, interval: 50 });
      return askedOn();
    },
    /** Leave the browser as one that was asked about notifications this many ms ago, on a page of the site. */
    async wasAsked(ago) {
      await page.waitForFunction(() => window.__omega, wait);
      await page.evaluate((ms) => { window.__omega.storage.set('pushNotifications.timestamp', Date.now() - ms); }, ago);
    },
    /** Wait until the tab has forgotten that the person just signed in, which the page that asked does once its question is over. */
    forgetsSignIn: () => t.waitFor(async () => assert.strictEqual(await page.evaluate(() => window.__omega.storage.session.get('justSignedIn', null)), null), wait),
    /** The path of each page of the tab that went to the browser for a push subscription so far. */
    subscribedOn: () => kept('case:subscribed'),
    /** Whether an element is on screen; one the page does not hold is not. */
    shows: (selector) => page.evaluate((wanted) => document.querySelector(wanted)?.checkVisibility() ?? false, selector),
    /** Each message box on screen. */
    messages: () => page.evaluate(() => (
      [...document.querySelectorAll('.alert')].filter(($alert) => $alert.checkVisibility()).map(($alert) => $alert.textContent.trim())
    )),
    /** What this page did since it loaded: `sentTo` and `printed`. */
    seen: () => page.evaluate(() => window.__seen),
    /** Have each page the tab opens from now on hand its console's lines on as it is left; it answers a function that reads them all so far. */
    async keepPrinted() {
      await page.evaluateOnNewDocument(() => {
        window.addEventListener('pagehide', () => {
          const before = JSON.parse(sessionStorage.getItem('case:printed') ?? '[]');
          sessionStorage.setItem('case:printed', JSON.stringify([...before, ...window.__seen.printed]));
        });
      });
      return () => page.evaluate(() => [...JSON.parse(sessionStorage.getItem('case:printed') ?? '[]'), ...window.__seen.printed]);
    },
    /** What each event of this name carried that the tab's pages counted so far, on a page of the site. */
    counted: async (event) => (await kept('case:counted')).filter(([name]) => name === event).map(([, params]) => params),
    /** All that each error held which the tab's pages handed to error reporting so far, on a page of the site. */
    captured: () => kept('case:captured'),
  };
}

/**
 * Open the site in a browser of the case's own, nobody signed in. An email is its account's uid.
 * @param {object} t - The case.
 * @param {object} [options] - `timeZone`, the visitor's IANA zone; `prefix`, the base path the site is mounted under;
 *   `environment`, `production` or, on the dev stack's addresses, `development`; `routes`, answers over the site's own; `worker`, whether it
 *   has its service worker, and `permissions`, the visitor's, for notifications; `isShipped`, whether its scripts are a visitor's (shipped-page.js); and:
 * @param {Object<string, string|{body: string, policy: string}>} [options.pages] - Plain pages, `public` unless told.
 * @param {(email: string) => object|null} [options.account] - A document at each read, over a settled one; null for none.
 * @param {object} [options.brand] - The sections of the brand's config file that stand in place of `SITE`'s.
 * @param {object} [options.company] - Its company's shared config; no company without one.
 * @returns {Promise<{tab: object, newTab: Function, tabOpenedBy: Function, requests: Function, clock: object, rendered: Map}>}
 */
async function authSite(t, {
  pages = {}, routes = {}, account = () => ({}), timeZone, prefix = '', environment = 'production', brand = {}, company, worker = false, permissions, isShipped = false,
} = {}) {
  const keys = environment === 'development' ? EMULATED_AUTH : AUTH;
  const rendered = await brandSite({ ...SITE, ...brand }, { company });
  const scripts = await Promise.all(Object.entries(ENTRIES).map(async ([at, entry]) => [at, { body: (await (isShipped ? shipped : bundled)({ entry }, {})).code }]));

  // Whose record is on its way until the case lets it come (`tab.signInOver`), by uid
  const awaited = new Map();

  const { page, requests, clock } = await casePage({
    url: `${ORIGIN}/start`,
    timeZone,
    permissions,
    routes: {
      ...googleAuth({}, keys),
      ...googleTrip(),
      [keys.customToken]: ({ body }) => {
        const email = body.token.replace(tokenFor(''), '');
        return session({ uid: email, email });
      },
      [TOKEN]: ({ headers }) => {
        const bearer = headers.authorization.replace('Bearer ', '');
        // A private key names its account here: `pk-<email>`.
        const email = bearer.startsWith('pk-') ? bearer.slice('pk-'.length) : claimsOf(bearer).email;
        return { json: { token: tokenFor(email) } };
      },
      '/omega/health': { json: {} },
      [ACCOUNT]: async ({ query }) => {
        await awaited.get(query.uid);
        return { json: account(query.uid) };
      },
      [ACTIVITY]: ({ headers }) => {
        const { consent } = settledDoc(account(claimsOf(headers.authorization).email) ?? { consent: null });
        return { json: { agreed: consent?.legal?.status === 'granted' } };
      },
      'GET /omega/test/roster': { json: { personas: [] } },
      // The picture of an account that has none of its own.
      'https://ui-avatars.com/api/': { body: '' },
      ...Object.fromEntries(scripts),
      ...pageRoutes({ rendered, pages, prefix, environment, worker }),
      ...(worker ? { '/service-worker.js': { body: '' } } : {}),
      ...routes,
    },
  });
  const context = page.browserContext();
  const records = { awaited, asked: (uid) => requests(ACCOUNT).filter(({ query }) => query.uid === uid).length };

  return {
    tab: await tabOf(t, page, prefix, records),
    newTab: async () => tabOf(t, await context.newPage(), prefix, records),
    /** The tab a press opens beside the one it was made in. */
    async tabOpenedBy(press) {
      const opens = new Promise((resolve) => { context.once('targetcreated', resolve); });
      await press();
      return tabOf(t, await (await opens).page(), prefix, records);
    },
    requests,
    /** The clock of the first tab's page. */
    clock,
    /** Every page of the site as its build rendered it, by address. */
    rendered,
  };
}

/** The address of `/signin` with these values in its query. */
const signinWith = (query) => `/signin?${new URLSearchParams(query)}`;

/**
 * The same site with a person signed in on it, by their `email`, and the page open that the sign-in led to: the one
 * `at` names, the start page without it. With `askedAgo` their browser was asked about notifications that many ms
 * before. It takes and answers what `authSite` does.
 */
async function signedIn(t, { email = PERSON, at, askedAgo, ...options } = {}) {
  const site = await authSite(t, options);
  await site.tab.open(at ? signinWith({ returnUrl: at }) : '/signin');
  if (askedAgo !== undefined) await site.tab.wasAsked(askedAgo);
  await site.tab.signIn(email);
  await site.tab.lands(at ?? '/');
  // Its address is there before its scripts
  assert.strictEqual(await site.tab.who(), email);
  return site;
}

module.exports = { authSite, signedIn, signinWith, addressOf, tokenFor, TOKEN, ACTIVITY, ACCOUNT, ORIGIN, SHORT_LINKS, SITE };
