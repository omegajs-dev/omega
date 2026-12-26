/**
 * A brand's site for the sign-in suites: its auth pages, `/token`, the checkout, the page after a
 * payment and the short links as a build renders them, beside plain pages. Each runs its own scripts
 * as it loads, so a case walks from page to page as a person does, in one tab or in two.
 * Google's servers and the backend answer on the case's routes.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { paintIdentity } = require('@omega.js/client/modules/identity-paint.js');

const { consumerAliasPlugin } = require('../../dist/consumer-aliases.js');
const { pageBundle } = require('../../dist/vendor/devkit/test/page-bundle.js');
const { callPage } = require('../../dist/vendor/devkit/test/page-call.js');
const { settledDoc } = require('../../dist/vendor/devkit/test/settled-doc.js');
const { brandSite } = require('./brand-site.js');
const { readBuildJson, readPageConfig } = require('./build.js');
const {
  googleAuth, googleTrip, session, claimsOf, AUTH, EMULATED_AUTH, DEV_PORTS, CLOUD,
} = require('./google-auth.js');
const { WEB, CORE_DIR, THEMES_DIR, CLIENT_ENTRY } = require('./web-target.js');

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
const RENDERED = ['/signin', '/signup', '/reset', '/token', '/agree', '/payment/checkout', '/payment/confirmation', ...SHORT_LINKS];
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
  plugins: [consumerAliasPlugin({ coreDir: CORE_DIR, themesDir: THEMES_DIR, clientEntry: CLIENT_ENTRY })],
});

const READY_FORM = '#auth-form[data-form-state="ready"]';
const EMAIL_BUTTON = '#auth-form button[data-provider="email"]:not(.d-none)';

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
    `<script>self.OMEGA_BUILD_JSON = ${JSON.stringify({ config }).replaceAll('<', '\\u003c')};</script>`,
    `<script defer src="${script}"></script>`,
  );
  return $.html();
}

// Every page's answer, by route key.
function pageRoutes({ rendered, pages, prefix, environment, worker }) {
  // What the site's own build says of the brand
  const { backend, payment, client: { pushNotifications } } = readBuildJson(rendered).config;
  const page = (html, auth, script = PAGE_SCRIPT) => ({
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
        pushNotifications,
        serviceWorker: { enabled: worker },
        ...(environment === 'development' ? { dev: { ports: DEV_PORTS } } : {}),
      },
    }),
  });

  return Object.fromEntries([
    ...RENDERED.map((at) => {
      const html = rendered.get(at);
      // Who may see the page, and what it calls each way to sign in, as the client lays the two together
      const { client, auth } = readPageConfig(rendered, html);
      return [at, page(html, { ...client?.auth, ...auth }, SHORT_LINKS.includes(at) ? REDIRECT_SCRIPT : PAGE_SCRIPT)];
    }),
    ...Object.entries({ ...PLAIN, ...pages }).map(([at, held]) => {
      const { body, policy = 'public' } = typeof held === 'string' ? { body: held } : held;
      return [at, page(`<html data-page-path="${at}"><body><main>${body}</main></body></html>`, { config: { policy } })];
    }),
  ].map(([at, answer]) => [`GET ${prefix}${at}`, answer]));
}

// In every page, ahead of its scripts: each place it was sent, each line its console was given, the
// errors among them, and how often it asked about notifications.
function record() {
  const seen = { sentTo: [], printed: [], errors: [], asked: 0 };
  window.__seen = seen;
  // A visitor's answer at the prompt, which a headless browser shows nobody
  if (window.Notification) {
    Notification.requestPermission = async () => {
      seen.asked += 1;
      return 'denied';
    };
  }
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

/** One tab of the site, and what a person does in it. */
async function tabOf(t, page, prefix) {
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

  return {
    page,
    form,
    open: (address) => page.goto(new URL(address, ORIGIN).href, { waitUntil: 'domcontentloaded' }),
    press: (selector) => page.click(selector),
    async signIn(email = 'a@brand.test', password = 'a-password') {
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
    /** What this page did about push: how often it asked the person, whether it loaded Firebase's messaging, and the errors it logged of it. */
    pushes: () => page.evaluate(() => ({
      asked: window.__seen.asked,
      loaded: window.__omega.firebaseApp.container.getProvider('messaging').isComponentSet(),
      errors: window.__seen.errors.filter((line) => /subscri|notification|messaging/i.test(line)),
    })),
    /** Whether an element is on screen; one the page does not hold is not. */
    shows: (selector) => page.evaluate((wanted) => document.querySelector(wanted)?.checkVisibility() ?? false, selector),
    /** Each message box on screen. */
    messages: () => page.evaluate(() => (
      [...document.querySelectorAll('.alert')].filter(($alert) => $alert.checkVisibility()).map(($alert) => $alert.textContent.trim())
    )),
    /** What this page did since it loaded: `sentTo` and `printed`. */
    seen: () => page.evaluate(() => window.__seen),
    /** What each event of this name carried that the tab's pages counted so far, on a page of the site. */
    counted: (event) => page.evaluate((wanted) => (
      JSON.parse(sessionStorage.getItem('case:counted') ?? '[]').filter(([name]) => name === wanted).map(([, params]) => params)
    ), event),
  };
}

/**
 * Open the site in a browser of the case's own, nobody signed in. An email is its account's uid.
 * @param {object} t - The case.
 * @param {object} [options] - `timeZone`, the visitor's IANA zone; `prefix`, the base path the site is mounted under;
 *   `environment`, `production` or, on the dev stack's addresses, `development`; `routes`, answers over the site's own;
 *   `worker`, whether it registers its service worker, which an ask about notifications needs; and:
 * @param {Object<string, string|{body: string, policy: string}>} [options.pages] - Plain pages, `public` unless told.
 * @param {(email: string) => object|null} [options.account] - A document at each read, over a settled one; null for none.
 * @param {object} [options.brand] - The sections of the brand's config file that stand in place of `SITE`'s.
 * @param {object} [options.company] - Its company's shared config; no company without one.
 * @returns {Promise<{tab: object, newTab: Function, tabOpenedBy: Function, requests: Function, rendered: Map}>}
 */
async function authSite(t, {
  pages = {}, routes = {}, account = () => ({}), timeZone, prefix = '', environment = 'production', brand = {}, company, worker = false,
} = {}) {
  const keys = environment === 'development' ? EMULATED_AUTH : AUTH;
  const rendered = await brandSite({ ...SITE, ...brand }, { company });
  const scripts = await Promise.all(Object.entries(ENTRIES).map(async ([at, entry]) => [at, { body: (await bundled({ entry }, {})).code }]));

  const { page, requests } = await casePage({
    url: `${ORIGIN}/start`,
    timeZone,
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
      [ACCOUNT]: ({ query }) => ({ json: account(query.uid) }),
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

  return {
    tab: await tabOf(t, page, prefix),
    newTab: async () => tabOf(t, await context.newPage(), prefix),
    /** The tab a press opens beside the one it was made in. */
    async tabOpenedBy(press) {
      const opens = new Promise((resolve) => { context.once('targetcreated', resolve); });
      await press();
      return tabOf(t, await (await opens).page(), prefix);
    },
    requests,
    /** Every page of the site as its build rendered it, by address. */
    rendered,
  };
}

module.exports = { authSite, addressOf, tokenFor, TOKEN, ACTIVITY, ORIGIN, SHORT_LINKS, SITE };
