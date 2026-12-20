/**
 * Sentry starts once the page is idle, never on initialize()'s path, and the
 * early-error buffer (`window.__OMEGA_EARLY_ERRORS`) holds what came before. The
 * SDK is the real one: a start is its client, a capture the envelope it sends,
 * which the page's trap records and no Sentry ever receives.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { installEarlyErrorBuffer } = require('@omega.js/monitoring/browser');
const { describe, test, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');

const modules = { page: path.join(__dirname, '..', 'lib', 'page', 'monitoring.js') };

const ENVELOPE = 'https://o1.ingest.sentry.io/api/1/envelope/';

// A DSN in the one error-reporting home turns Sentry on, on a production page: the
// monitoring gate turns every other page down. The page's bundle has a name of its own.
const WITH_DSN = {
  ...PAGE_CONFIG,
  monitoring: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1', bundlePatterns: ['omega-page-bundle.js'] } } },
};
const SENTRY_ON = { ...WITH_DSN, environment: 'production' };

// What the head's inline script does before any module runs
const INLINE_BUFFER = `<script>(${installEarlyErrorBuffer})(window);</script>`;

/** A page not booted yet, whose errors the case throws on purpose, read as a visitor's. */
async function errorPage(options) {
  const opened = await clientPage({ modules, ...options });
  await opened.call(({ page }) => {
    page.asVisitor();
    page.expectErrors();
  });

  // Every error event sent so far, whole: one line of the envelope each.
  const events = () => opened.requests(ENVELOPE)
    .flatMap(({ body }) => (typeof body === 'string' ? body.split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [body]))
    .filter(({ exception }) => exception);
  // The errors those events carry, as `{ message, mechanism }`.
  const sent = () => events()
    .flatMap(({ exception }) => exception.values ?? [])
    .map(({ value, mechanism }) => ({ message: value, mechanism }));
  return { ...opened, events, sent };
}

const boot = (call, config) => call(async ({ omega }, given) => { await omega.initialize(given); }, config);

/** Whether the SDK was loaded and started, past the idle moment it would have been at. */
const startedByIdle = (call) => call(async ({ omega, page }) => {
  await page.idle();
  return { loaded: window.Sentry !== undefined, started: omega.sentry.initialized };
});

const untilStarted = (call) => call(({ omega, page }) => page.until(() => omega.sentry.initialized));

const ONERROR = { handled: false, type: 'auto.browser.global_handlers.onerror' };
const ONREJECTION = { handled: false, type: 'auto.browser.global_handlers.onunhandledrejection' };

describe('sentry-idle', () => {
  test('Sentry: started when the page is idle, early errors replayed once > should install no buffer and load no SDK on a production page with no DSN', async () => {
    const { call } = await errorPage();
    await boot(call, { ...PAGE_CONFIG, environment: 'production' });
    assert.deepStrictEqual(await startedByIdle(call), { loaded: false, started: false });
    assert.strictEqual(await call(({ page }) => page.buffered()), null, 'no early-error buffer');
  });

  // The web head inlines the buffer whenever a DSN is set; desktop and the extension have none
  for (const [shape, html, environment] of [
    ['a development page with the head\'s inline buffer', INLINE_BUFFER, 'development'],
    ['a development page with no inline buffer', '', 'development'],
    ['a testing page', '', 'testing'],
  ]) {
    test(`Sentry: the monitoring gate decides whether a page starts it > should load nothing, send nothing and grow no buffer on ${shape}`, async () => {
      const { call, requests } = await errorPage({ html });
      const held = html ? 0 : null;
      await boot(call, { ...WITH_DSN, environment });
      const buffered = await call(async ({ omega, page }) => {
        const before = page.buffered();
        omega.sentry.captureException(page.failure('captured on a turned-down page'));
        await page.throwUncaught('thrown on a turned-down page');
        return [before, page.buffered()];
      });

      assert.deepStrictEqual(buffered, [held, held], 'the early-error buffer did not grow');
      assert.deepStrictEqual(await startedByIdle(call), { loaded: false, started: false });
      assert.deepStrictEqual(requests(), []);
    });
  }

  test('Sentry: started when the page is idle, early errors replayed once > should resolve initialize() without the SDK, then start it once on a production page with a DSN, tracing on, and let our errors report', async (t) => {
    const { call, sent } = await errorPage();
    const atBoot = await call(async ({ omega }, config) => {
      await omega.initialize(config);
      return { loaded: window.Sentry !== undefined, started: omega.sentry.initialized };
    }, SENTRY_ON);
    assert.deepStrictEqual(atBoot, { loaded: false, started: false }, 'initialize() neither awaited nor started the SDK import');

    await untilStarted(call);
    const options = await call(({ omega, page }) => {
      const client = window.Sentry.getClient();
      omega.sentry.captureException(page.failure('one of ours'));
      const { dsn, environment } = client.getOptions();
      return { dsn, environment, tracing: client.getIntegrationByName('BrowserTracing') !== undefined };
    });
    assert.deepStrictEqual(options, { dsn: 'https://key@o1.ingest.sentry.io/1', environment: 'production', tracing: true });
    await t.waitFor(() => assert.deepStrictEqual(sent().map(({ message }) => message), ['one of ours'], 'an error from our bundle is sent'), { timeout: SPAWN_TIMEOUT });
  });

  test('Sentry: a page\'s own report > should send the error omega.sentry.captureException() is handed, with its tags', async (t) => {
    const { call, events } = await errorPage();
    await boot(call, SENTRY_ON);
    await untilStarted(call);
    await call(({ omega, page }) => { omega.sentry.captureException(page.failure('the card form broke'), { tags: { area: 'checkout' } }); });

    await t.waitFor(() => assert.deepStrictEqual(
      events().map(({ exception, tags }) => ({ message: exception.values[0].value, area: tags?.area })),
      [{ message: 'the card form broke', area: 'checkout' }],
    ), { timeout: SPAWN_TIMEOUT });
  });

  test('Sentry: started when the page is idle, early errors replayed once > should capture an error and a rejection from before the SDK loaded exactly once each, and no later one by the buffer', async (t) => {
    const { call, sent } = await errorPage();
    const held = await call(async ({ omega, page }, config) => {
      const { requestIdleCallback } = window;
      // The idle moment, put off until both have happened
      const waiting = [];
      window.requestIdleCallback = (...args) => waiting.push(args);
      await omega.initialize(config);
      const atBoot = page.buffered();
      await page.throwUncaught('thrown before the SDK');
      await page.rejectUncaught('rejected before the SDK');
      const before = page.buffered();
      window.requestIdleCallback = requestIdleCallback;
      waiting.forEach((args) => requestIdleCallback(...args));
      return { atBoot, before };
    }, SENTRY_ON);
    assert.deepStrictEqual(held, { atBoot: 0, before: 2 }, 'a page with no inline buffer gets the client\'s');

    await untilStarted(call);
    // Replayed as the SDK's own global handlers would have caught them: unhandled
    const early = [{ message: 'thrown before the SDK', mechanism: ONERROR }, { message: 'rejected before the SDK', mechanism: ONREJECTION }];
    await t.waitFor(() => assert.deepStrictEqual(sent(), early), { timeout: SPAWN_TIMEOUT });

    const buffered = await call(async ({ page }) => {
      await page.throwUncaught('thrown after the SDK');
      return page.buffered();
    });
    assert.strictEqual(buffered, 0, 'a live error is not pushed to the buffer');
    await t.waitFor(() => assert.deepStrictEqual(
      sent().map(({ message }) => message), [...early.map(({ message }) => message), 'thrown after the SDK'], 'the SDK\'s own handler sends it, and nothing is replayed again',
    ), { timeout: SPAWN_TIMEOUT });
  });

  test('Sentry: started when the page is idle, early errors replayed once > should replay the page\'s inline buffer once and add no second one', async (t) => {
    const { call, sent } = await errorPage({ html: INLINE_BUFFER });
    const seen = await call(async ({ omega, page }, config) => {
      const buffer = window.__OMEGA_EARLY_ERRORS;
      await page.throwUncaught('thrown before the main script');
      await omega.initialize(config);
      const kept = window.__OMEGA_EARLY_ERRORS === buffer;
      const before = page.buffered();
      omega.sentry.captureException(page.failure('captured before the SDK'));
      return { kept, before, after: page.buffered() };
    }, SENTRY_ON);
    assert.deepStrictEqual(seen, { kept: true, before: 1, after: 2 }, 'the client keeps the page\'s buffer and adds no second listener set');

    await untilStarted(call);
    await t.waitFor(() => assert.deepStrictEqual(sent().map(({ message }) => message), ['thrown before the main script', 'captured before the SDK']), { timeout: SPAWN_TIMEOUT });
  });

  // A chunk that never arrives: the SDK's import answers a module that throws.
  test('Sentry: started when the page is idle, early errors replayed once > should stop and empty the buffer when the SDK import fails', async () => {
    const { call, requests } = await errorPage({ stubs: { '@sentry/browser': 'throw new Error("the Sentry chunk failed to load");' } });
    const seen = await call(async ({ omega, page }, config) => {
      await omega.initialize(config);
      omega.sentry.captureException(page.failure('captured before the SDK'));
      const held = page.buffered();
      await page.until(() => page.buffered() === 0);
      omega.sentry.captureException(page.failure('captured after the failure'));
      await page.throwUncaught('thrown after the failure');
      return { held, after: page.buffered(), started: omega.sentry.initialized };
    }, SENTRY_ON);
    assert.deepStrictEqual(seen, { held: 1, after: 0, started: false }, 'its array is emptied, and neither a capture nor an error grows it again');
    assert.deepStrictEqual(requests(), []);
  });

  test('Sentry: started when the page is idle, early errors replayed once > should start the SDK after a ceiling on a page whose load never fires', async () => {
    const { call, clock } = await errorPage();
    await clock.pause();
    await call(async ({ omega }, config) => {
      // Written into again, the document is loading until it is closed, and it never is
      document.open();
      document.write('<p>still loading</p>');
      await omega.initialize(config);
    }, SENTRY_ON);
    const state = () => call(({ omega }) => [document.readyState, omega.sentry.initialized]);

    await clock.advance(5000);
    assert.deepStrictEqual(await state(), ['loading', false], 'nothing starts at boot, nor while the load may still come');
    await clock.advance(15000);
    assert.deepStrictEqual(await state(), ['loading', true], 'the SDK started with no load event');
  });
});
