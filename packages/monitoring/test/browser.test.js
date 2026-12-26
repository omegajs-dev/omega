/**
 * browser tests — the client-side send gate.
 *
 * The doctrine under test: only errors from OUR bundles leave a page, the
 * environment gates still hold, and the user that rides is scrubbed.
 */
const assert = require('node:assert/strict');
const door = require('@omega.js/devkit/test');
const { createCasePage } = require('@omega.js/devkit/test/case-page');
const { skipMissingApp } = require('@omega.js/devkit/test/missing-app');
const { pageBundle } = require('@omega.js/devkit/test/page-bundle');
const fs = require('node:fs');
const path = require('node:path');
const Sentry = require('@sentry/browser');

const { readGates, buildInitOptions, scrubAuthParams } = require('../src/browser.js');
const { resolveConfig } = require('../src/core.js');

const { describe, test, applyEnv, silenceConsole } = { ...door, ...skipMissingApp(door) };

const ROOT = path.join(__dirname, '..');
const BROWSER = path.join(ROOT, 'src', 'browser.js');
const casePage = createCasePage({ bundle: pageBundle({ frameworkRoot: ROOT }) });

const DSN = 'https://key@o1.ingest.sentry.io/1';

// A page has no process environment: this file runs with OMEGA_ENVIRONMENT unset,
// so the baked config.environment is the only input
applyEnv(['OMEGA_ENVIRONMENT']);

function frameworkEvent() {
  return { exception: { values: [{ stacktrace: { frames: [{ filename: 'https://paperloom.dev/assets/js/main.js' }] } }] } };
}

function foreignEvent() {
  return { exception: { values: [{ stacktrace: { frames: [{ filename: 'https://cdn.thirdparty.com/widget.js' }] } }] } };
}

/** A page of the case's own, its early-error buffer installed `installs` times; `raise()` answers what it holds after a real error and a real rejection. */
async function bufferPage(installs = 1) {
  const { load, call } = await casePage();
  await load({ monitoring: BROWSER, page: path.join(__dirname, 'lib', 'page', 'browser.js') });
  await call(({ monitoring }, times) => {
    for (let made = 0; made < times; made += 1) monitoring.installEarlyErrorBuffer(window);
  }, installs);

  return {
    call,
    raise: () => call(async ({ page }) => {
      await page.raise();
      return page.held();
    }),
  };
}

describe('browser', () => {
  test('the browser entry never reaches for a host global — it is bundled into a page', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'browser.js'), 'utf8');
    assert.ok(!/process\.env\.[A-Za-z_]/.test(source), 'no process.env read');
    assert.ok(!/require\(['"]@sentry/.test(source), 'the SDK is passed in, never required');

    const gates = fs.readFileSync(path.join(__dirname, '..', 'src', 'gates.js'), 'utf8');
    assert.ok(!/process\.env\.[A-Za-z_]/.test(gates), 'the gates it shares with a process read no process.env either');
  });

  test('the page gates: testing is killed, production reports, development is neither, and none can force', () => {
    const page = (environment) => readGates({ config: { environment } });
    const reasonOf = (gates) => resolveConfig({ providers: { sentry: { dsn: DSN } } }, gates).reason;

    const testing = page('testing');
    assert.strictEqual(testing.killed, true);
    assert.strictEqual(testing.killedReason, 'test run (config.environment=testing)');

    const production = page('production');
    assert.strictEqual(production.killed, false);
    assert.strictEqual(production.isProduction, true);
    assert.strictEqual(reasonOf(production), null, 'a production page reports');

    const development = page('development');
    assert.strictEqual(development.killed, false);
    assert.strictEqual(development.isProduction, false);
    assert.strictEqual(reasonOf(development), 'not a production run', 'no force hint on a page');

    for (const gates of [testing, production, development]) {
      assert.strictEqual(gates.allowInDev, false, 'a page has no force switch');
      assert.strictEqual(gates.forceHint, undefined, 'nor a hint naming one');
    }
  });

  test('the resolved options carry the release, environment and sampling knobs', () => {
    // `config` is the SENTRY PROVIDER BLOCK — @omega.js/web's page Configuration
    // and @omega.js/extension's build map `monitoring.providers.sentry` into the
    // client's `sentry.config` contract, so nothing role-level arrives here.
    const options = buildInitOptions({
      Sentry,
      config: { dsn: DSN, sampleRate: 0.5 },
      release: 'paperloom@1755648000000',
      environment: 'production',
    });

    assert.strictEqual(options.dsn, DSN);
    assert.strictEqual(options.release, 'paperloom@1755648000000');
    assert.strictEqual(options.environment, 'production');
    assert.strictEqual(options.sampleRate, 0.5);
  });

  test('tracing always rides; replay only when a sample rate asks for it', () => {
    const bare = buildInitOptions({ Sentry, config: { dsn: DSN } });
    assert.deepStrictEqual(bare.integrations.map((i) => i.name), ['BrowserTracing']);

    const withReplay = buildInitOptions({ Sentry, config: { dsn: DSN, replaysOnErrorSampleRate: 0.1 } });
    assert.deepStrictEqual(withReplay.integrations.map((i) => i.name), ['BrowserTracing', 'Replay']);
    assert.strictEqual(withReplay.replaysOnErrorSampleRate, 0.1);
  });

  test('an error from our bundle reports, tagged and carrying the scrubbed user', (t) => {
    silenceConsole(t);
    const options = buildInitOptions({
      Sentry,
      config: { dsn: DSN },
      getUser: () => ({ uid: 'abc123', email: 'user@example.com' }),
    });

    const sent = options.beforeSend(frameworkEvent(), {});

    assert.ok(sent, 'the event survives the gate');
    assert.strictEqual(sent.tags['process.type'], 'browser');
    assert.ok(sent.tags['usage.session.hours'], 'the session-hours tag rides');
    assert.deepStrictEqual(sent.user, { id: 'abc123' }, 'the uid rides, the email is scrubbed');
  });

  test('an error from anyone else on the page never reports', (t) => {
    silenceConsole(t);
    const options = buildInitOptions({ Sentry, config: { dsn: DSN } });

    assert.strictEqual(options.beforeSend(foreignEvent(), {}), null, 'a third-party widget is not ours to answer for');
    assert.strictEqual(options.beforeSend({ message: 'Script error.' }, {}), null, 'cross-origin noise carries no frame');
  });

  test('an explicit opt-in is what it takes to send an email', (t) => {
    silenceConsole(t);
    const options = buildInitOptions({
      Sentry,
      config: { dsn: DSN, scrubEmail: false },
      getUser: () => ({ uid: 'abc123', email: 'user@example.com' }),
    });

    const sent = options.beforeSend(frameworkEvent(), {});
    assert.deepStrictEqual(sent.user, { id: 'abc123', email: 'user@example.com' });
  });

  test('the auth params that ARE credentials never survive a url', () => {
    assert.strictEqual(scrubAuthParams('https://brand.test/signin?authPrivateKey=pk-test-abc'), 'https://brand.test/signin', 'the only param goes, and the empty query with it');
    assert.strictEqual(scrubAuthParams('https://brand.test/signin?returnUrl=%2Fdashboard&authPrivateKey=pk-test-abc&utm_source=dock'), 'https://brand.test/signin?returnUrl=%2Fdashboard&utm_source=dock', 'its neighbours stay put');
    assert.strictEqual(scrubAuthParams('https://brand.test/signin?authCustomToken=tok-test-abc'), 'https://brand.test/signin', 'the custom-token lane has the identical exposure');
    assert.strictEqual(scrubAuthParams('https://brand.test/signin?authPrivateKey=pk-test-abc&authCustomToken=tok-test-abc'), 'https://brand.test/signin', 'both names, one pass');
    assert.strictEqual(scrubAuthParams('https://brand.test/dashboard/account?tab=billing'), 'https://brand.test/dashboard/account?tab=billing', 'a url carrying neither comes back byte-identical');
    // Sentry's history breadcrumbs record same-origin urls RELATIVE.
    assert.strictEqual(scrubAuthParams('/signin?authPrivateKey=pk-test-abc&returnUrl=%2Fdashboard'), '/signin?returnUrl=%2Fdashboard', 'a relative url is scrubbed and stays relative');
  });

  test('a navigation breadcrumb carries no key — not even the strip that removed it', () => {
    const options = buildInitOptions({ Sentry, config: { dsn: DSN } });

    // What the SDK records when session-params.js calls history.replaceState to
    // drop the key: `from` is the PRE-strip url, query included.
    const crumb = options.beforeBreadcrumb({
      category: 'navigation',
      data: { from: '/signin?authPrivateKey=pk-test-abc', to: '/signin' },
    }, {});

    assert.deepStrictEqual(crumb.data, { from: '/signin', to: '/signin' });

    const other = options.beforeBreadcrumb({ category: 'console', message: 'Signing in with private key' }, {});
    assert.deepStrictEqual(other, { category: 'console', message: 'Signing in with private key' }, 'nothing else is touched');
  });

  test('the request url an event ships carries no key either', (t) => {
    silenceConsole(t);
    const options = buildInitOptions({
      Sentry,
      config: { dsn: DSN },
      getUser: () => ({ uid: 'abc123', email: 'user@example.com' }),
    });

    const event = frameworkEvent();
    event.request = { url: 'https://brand.test/signin?authPrivateKey=pk-test-abc', headers: { Referer: 'https://brand.test/' } };

    const sent = options.beforeSend(event, {});

    assert.strictEqual(sent.request.url, 'https://brand.test/signin', 'httpContext attaches the address bar at capture time');
    assert.deepStrictEqual(sent.user, { id: 'abc123' }, 'and the email scrub still holds');
  });

  test('an error on /token reports no sign-in token while it stands in the address', (t) => {
    silenceConsole(t);
    const options = buildInitOptions({ Sentry, config: { dsn: DSN } });

    // The page writes the token into its own address, which the SDK notes as a navigation first.
    const crumb = options.beforeBreadcrumb({
      category: 'navigation',
      data: { from: '/token?authSourceTabId=7', to: '/token?authSourceTabId=7&authToken=tok-test-abc' },
    }, {});
    const event = { ...frameworkEvent(), breadcrumbs: [crumb], request: { url: 'https://brand.test/token?authSourceTabId=7&authToken=tok-test-abc' } };

    const sent = options.beforeSend(event, {});

    assert.strictEqual(sent.request.url, 'https://brand.test/token?authSourceTabId=7');
    assert.deepStrictEqual(sent.breadcrumbs[0].data, { from: '/token?authSourceTabId=7', to: '/token?authSourceTabId=7' });
  });

  test('a host can add its own tags per event', (t) => {
    silenceConsole(t);
    const options = buildInitOptions({
      Sentry,
      config: { dsn: DSN },
      getTags: () => ({ 'page.id': 'checkout' }),
    });

    const sent = options.beforeSend(frameworkEvent(), {});
    assert.strictEqual(sent.tags['page.id'], 'checkout');
  });

  const RAISED = [['error', 'thrown early'], ['unhandledrejection', 'rejected early']];

  for (const [named, installs] of [['the early-error buffer fills window.__OMEGA_EARLY_ERRORS with errors and rejections', 1], ['a second install of the early-error buffer adds no second listener set', 2]]) {
    test(named, async () => {
      const { raise } = await bufferPage(installs);
      assert.deepStrictEqual(await raise(), RAISED, 'one entry per event');
    });
  }

  test('a second install keeps the buffer with what it caught, and a stopped one hears no more events', async () => {
    const { call, raise } = await bufferPage();
    await raise();
    const kept = await call(({ monitoring }) => {
      const buffer = window.__OMEGA_EARLY_ERRORS;
      const same = monitoring.installEarlyErrorBuffer(window) === buffer;
      buffer.stop();
      return { same, isArray: Array.isArray(buffer), held: buffer.length };
    });
    assert.deepStrictEqual(kept, { same: true, isArray: true, held: 2 });
    assert.deepStrictEqual(await raise(), RAISED, 'nothing raised after the stop reached the buffer');
  });

  // An audit or a driven browser is not a visitor, so even our own error stays home. This page's
  // browser IS a driven one; a visitor's and Lighthouse's say they are not.
  for (const [who, { userAgent = null, driven }, sends] of [
    ['an automated browser', { driven: true }, false],
    ['Lighthouse', { userAgent: 'Mozilla/5.0 (Linux; Android 11) Chrome/120.0 Mobile Safari/537.36 Chrome-Lighthouse', driven: false }, false],
    ['a visitor', { driven: false }, true],
  ]) {
    test(`a production page under ${who} ${sends ? 'sends' : 'still drops'} our own error event`, async () => {
      const { load, call, page } = await casePage();
      if (userAgent) await page.setUserAgent({ userAgent });
      await page.reload();
      await load({ monitoring: BROWSER, sentry: require.resolve('@sentry/browser') });
      const seen = await call(({ monitoring, sentry }, event, dsn, isDriven) => {
        if (!isDriven) Object.defineProperty(navigator, 'webdriver', { value: false });
        const options = monitoring.buildInitOptions({ Sentry: sentry, config: { dsn }, environment: 'production' });
        return { webdriver: navigator.webdriver, sent: options.beforeSend(event, {}) !== null };
      }, frameworkEvent(), DSN, driven);
      assert.deepStrictEqual(seen, { webdriver: driven, sent: sends });
    });
  }
});
