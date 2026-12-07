/**
 * browser tests — the client-side send gate (#380).
 *
 * The doctrine under test: only errors from OUR bundles leave a page, the
 * environment gates still hold, and the user that rides is scrubbed.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { readGates, buildInitOptions, scrubAuthParams, installEarlyErrorBuffer } = require('../src/browser.js');
const { resolveConfig } = require('../src/core.js');

const DSN = 'https://key@o1.ingest.sentry.io/1';

// The shape @sentry/browser presents — integrations are factories returning a named object.
const FakeSentry = {
  browserTracingIntegration: () => ({ name: 'BrowserTracing' }),
  replayIntegration: (options) => ({ name: 'Replay', options }),
};

function frameworkEvent() {
  return { exception: { values: [{ stacktrace: { frames: [{ filename: 'https://paperloom.dev/assets/js/main.js' }] } }] } };
}

function foreignEvent() {
  return { exception: { values: [{ stacktrace: { frames: [{ filename: 'https://cdn.thirdparty.com/widget.js' }] } }] } };
}

// The logger writes every caught error to the console — silence it per test.
function quiet(fn) {
  const saved = { log: console.log, error: console.error };
  console.log = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    Object.assign(console, saved);
  }
}

// A page's window that records its listeners, set as the global for the call,
// since the head inlines the same function to run against the real one.
function onPage(fn) {
  const listeners = {};
  const page = {
    addEventListener: (type, handler) => { (listeners[type] = listeners[type] || []).push(handler); },
    removeEventListener: (type, handler) => {
      listeners[type] = (listeners[type] || []).filter((registered) => registered !== handler);
    },
  };
  const saved = globalThis.window;

  globalThis.window = page;
  try {
    return fn(page, listeners);
  } finally {
    globalThis.window = saved;
  }
}

// A browser's navigator for the call: Node ships a getter-only one, so it is redefined, then put back
function underBrowser(fields, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  Object.defineProperty(globalThis, 'navigator', { value: { ...fields }, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(globalThis, 'navigator', saved);
  }
}

// A page has no process environment: the call runs with OMEGA_ENVIRONMENT unset,
// so the baked config.environment is the only input
function asPage(fn) {
  const saved = process.env.OMEGA_ENVIRONMENT;

  delete process.env.OMEGA_ENVIRONMENT;
  try {
    return fn();
  } finally {
    if (saved !== undefined) process.env.OMEGA_ENVIRONMENT = saved;
  }
}

// Whether a buffered entry holds the thrown value, itself or one level down
const holds = (entry, value) => entry === value || Object.values(entry || {}).some((field) => (
  field === value || (field !== null && typeof field === 'object' && Object.values(field).includes(value))
));

describe('browser', () => {
  test('the browser entry never reaches for a host global — it is bundled into a page', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'browser.js'), 'utf8');
    expect(!/process\.env\.[A-Za-z_]/.test(source), 'no process.env read').toBeTruthy();
    expect(!/require\(['"]@sentry/.test(source), 'the SDK is passed in, never required').toBeTruthy();

    const gates = fs.readFileSync(path.join(__dirname, '..', 'src', 'gates.js'), 'utf8');
    expect(!/process\.env\.[A-Za-z_]/.test(gates), 'the gates it shares with a process read no process.env either').toBeTruthy();
  });

  test('the page gates: testing is killed, production reports, development is neither, and none can force', () => {
    const page = (environment) => asPage(() => readGates({ config: { environment } }));
    const reasonOf = (gates) => resolveConfig({ providers: { sentry: { dsn: DSN } } }, gates).reason;

    const testing = page('testing');
    expect(testing.killed).toBe(true);
    expect(testing.killedReason).toBe('test run (config.environment=testing)');

    const production = page('production');
    expect(production.killed).toBe(false);
    expect(production.isProduction).toBe(true);
    expect(reasonOf(production), 'a production page reports').toBe(null);

    const development = page('development');
    expect(development.killed).toBe(false);
    expect(development.isProduction).toBe(false);
    expect(reasonOf(development), 'no force hint on a page').toBe('not a production run');

    for (const gates of [testing, production, development]) {
      expect(gates.allowInDev, 'a page has no force switch').toBe(false);
      expect(gates.forceHint, 'nor a hint naming one').toBe(undefined);
    }
  });

  test('the resolved options carry the release, environment and sampling knobs', () => {
    // `config` is the SENTRY PROVIDER BLOCK — @omega.js/web's page Configuration
    // and @omega.js/extension's build map `monitoring.providers.sentry` into the
    // client's `sentry.config` contract (#425), so nothing role-level arrives here.
    const options = buildInitOptions({
      Sentry: FakeSentry,
      config: { dsn: DSN, sampleRate: 0.5 },
      release: 'paperloom@1755648000000',
      environment: 'production',
    });

    expect(options.dsn).toBe(DSN);
    expect(options.release).toBe('paperloom@1755648000000');
    expect(options.environment).toBe('production');
    expect(options.sampleRate).toBe(0.5);
  });

  test('tracing always rides; replay only when a sample rate asks for it', () => {
    const bare = buildInitOptions({ Sentry: FakeSentry, config: { dsn: DSN } });
    expect(bare.integrations.map((i) => i.name)).toStrictEqual(['BrowserTracing']);

    const withReplay = buildInitOptions({ Sentry: FakeSentry, config: { dsn: DSN, replaysOnErrorSampleRate: 0.1 } });
    expect(withReplay.integrations.map((i) => i.name)).toStrictEqual(['BrowserTracing', 'Replay']);
    expect(withReplay.replaysOnErrorSampleRate).toBe(0.1);
  });

  test('an error from our bundle reports, tagged and carrying the scrubbed user', () => {
    const options = buildInitOptions({
      Sentry: FakeSentry,
      config: { dsn: DSN },
      getUser: () => ({ uid: 'abc123', email: 'user@example.com' }),
    });

    const sent = quiet(() => options.beforeSend(frameworkEvent(), {}));

    expect(sent, 'the event survives the gate').toBeTruthy();
    expect(sent.tags['process.type']).toBe('browser');
    expect(sent.tags['usage.session.hours'], 'the session-hours tag rides').toBeTruthy();
    expect(sent.user, 'the uid rides, the email is scrubbed').toStrictEqual({ id: 'abc123' });
  });

  test('an error from anyone else on the page never reports', () => {
    const options = buildInitOptions({ Sentry: FakeSentry, config: { dsn: DSN } });

    expect(quiet(() => options.beforeSend(foreignEvent(), {})), 'a third-party widget is not ours to answer for').toBe(null);
    expect(quiet(() => options.beforeSend({ message: 'Script error.' }, {})), 'cross-origin noise carries no frame').toBe(null);
  });

  // An audit or a driven browser is not a visitor, so even our own error stays home
  for (const [who, browser] of [
    ['Lighthouse', { userAgent: 'Mozilla/5.0 (Linux; Android 11) Chrome/120.0 Mobile Safari/537.36 Chrome-Lighthouse', webdriver: false }],
    ['an automated browser', { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/120.0 Safari/537.36', webdriver: true }],
  ]) {
    test(`a production page under ${who} still drops our own error event`, () => {
      const options = buildInitOptions({ Sentry: FakeSentry, config: { dsn: DSN }, environment: 'production' });

      expect(underBrowser(browser, () => quiet(() => options.beforeSend(frameworkEvent(), {})))).toBe(null);
    });
  }

  test('an explicit opt-in is what it takes to send an email', () => {
    const options = buildInitOptions({
      Sentry: FakeSentry,
      config: { dsn: DSN, scrubEmail: false },
      getUser: () => ({ uid: 'abc123', email: 'user@example.com' }),
    });

    const sent = quiet(() => options.beforeSend(frameworkEvent(), {}));
    expect(sent.user).toStrictEqual({ id: 'abc123', email: 'user@example.com' });
  });

  test('the auth params that ARE credentials never survive a url (#661)', () => {
    expect(scrubAuthParams('https://brand.test/signin?authPrivateKey=pk-test-abc'), 'the only param goes, and the empty query with it').toBe('https://brand.test/signin');
    expect(scrubAuthParams('https://brand.test/signin?returnUrl=%2Fdashboard&authPrivateKey=pk-test-abc&utm_source=dock'), 'its neighbours stay put').toBe('https://brand.test/signin?returnUrl=%2Fdashboard&utm_source=dock');
    expect(scrubAuthParams('https://brand.test/signin?authCustomToken=tok-test-abc'), 'the custom-token lane has the identical exposure').toBe('https://brand.test/signin');
    expect(scrubAuthParams('https://brand.test/signin?authPrivateKey=pk-test-abc&authCustomToken=tok-test-abc'), 'both names, one pass').toBe('https://brand.test/signin');
    expect(scrubAuthParams('https://brand.test/dashboard/account?tab=billing'), 'a url carrying neither comes back byte-identical').toBe('https://brand.test/dashboard/account?tab=billing');
    // Sentry's history breadcrumbs record same-origin urls RELATIVE.
    expect(scrubAuthParams('/signin?authPrivateKey=pk-test-abc&returnUrl=%2Fdashboard'), 'a relative url is scrubbed and stays relative').toBe('/signin?returnUrl=%2Fdashboard');
  });

  test('a navigation breadcrumb carries no key — not even the strip that removed it (#661)', () => {
    const options = buildInitOptions({ Sentry: FakeSentry, config: { dsn: DSN } });

    // What the SDK records when session-params.js calls history.replaceState to
    // drop the key: `from` is the PRE-strip url, query included.
    const crumb = options.beforeBreadcrumb({
      category: 'navigation',
      data: { from: '/signin?authPrivateKey=pk-test-abc', to: '/signin' },
    }, {});

    expect(crumb.data).toStrictEqual({ from: '/signin', to: '/signin' });

    const other = options.beforeBreadcrumb({ category: 'console', message: 'Signing in with private key' }, {});
    expect(other, 'nothing else is touched').toStrictEqual({ category: 'console', message: 'Signing in with private key' });
  });

  test('the request url an event ships carries no key either (#661)', () => {
    const options = buildInitOptions({
      Sentry: FakeSentry,
      config: { dsn: DSN },
      getUser: () => ({ uid: 'abc123', email: 'user@example.com' }),
    });

    const event = frameworkEvent();
    event.request = { url: 'https://brand.test/signin?authPrivateKey=pk-test-abc', headers: { Referer: 'https://brand.test/' } };

    const sent = quiet(() => options.beforeSend(event, {}));

    expect(sent.request.url, 'httpContext attaches the address bar at capture time').toBe('https://brand.test/signin');
    expect(sent.user, 'and the email scrub still holds').toStrictEqual({ id: 'abc123' });
  });

  test('a host can add its own tags per event', () => {
    const options = buildInitOptions({
      Sentry: FakeSentry,
      config: { dsn: DSN },
      getTags: () => ({ 'page.id': 'checkout' }),
    });

    const sent = quiet(() => options.beforeSend(frameworkEvent(), {}));
    expect(sent.tags['page.id']).toBe('checkout');
  });

  test('the early-error buffer fills window.__OMEGA_EARLY_ERRORS with errors and rejections', () => {
    onPage((page, listeners) => {
      installEarlyErrorBuffer(page);

      expect(Array.isArray(page.__OMEGA_EARLY_ERRORS), 'the buffer is an array on the window').toBeTruthy();
      expect(page.__OMEGA_EARLY_ERRORS.length).toBe(0);

      const thrown = new Error('thrown early');
      const rejected = new Error('rejected early');
      (listeners.error || []).forEach((handler) => handler({ type: 'error', error: thrown, message: thrown.message }));
      (listeners.unhandledrejection || []).forEach((handler) => handler({ type: 'unhandledrejection', reason: rejected }));

      expect(page.__OMEGA_EARLY_ERRORS.length, 'one entry per event').toBe(2);
      expect(page.__OMEGA_EARLY_ERRORS.some((entry) => holds(entry, thrown)), 'the error is kept').toBeTruthy();
      expect(page.__OMEGA_EARLY_ERRORS.some((entry) => holds(entry, rejected)), 'the rejection is kept').toBeTruthy();
    });
  });

  test('a second install of the early-error buffer adds no second listener set', () => {
    onPage((page, listeners) => {
      installEarlyErrorBuffer(page);
      const buffer = page.__OMEGA_EARLY_ERRORS;
      buffer.push('already caught');

      installEarlyErrorBuffer(page);

      expect((listeners.error || []).length, 'one error listener').toBe(1);
      expect((listeners.unhandledrejection || []).length, 'one rejection listener').toBe(1);
      expect(page.__OMEGA_EARLY_ERRORS, 'and the buffer, with what it caught, is kept').toBe(buffer);
      expect(buffer).toStrictEqual(['already caught']);
    });
  });

  test('a stopped early-error buffer hears no more events', () => {
    onPage((page, listeners) => {
      installEarlyErrorBuffer(page);
      const buffer = page.__OMEGA_EARLY_ERRORS;

      buffer.stop();

      const thrown = new Error('thrown after the stop');
      (listeners.error || []).forEach((handler) => handler({ type: 'error', error: thrown, message: thrown.message }));
      (listeners.unhandledrejection || []).forEach((handler) => handler({ type: 'unhandledrejection', reason: thrown }));

      expect((listeners.error || []).length, 'no error listener is left').toBe(0);
      expect((listeners.unhandledrejection || []).length, 'no rejection listener is left').toBe(0);
      expect(buffer.length, 'and nothing reached the buffer').toBe(0);
    });
  });
});
