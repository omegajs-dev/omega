/**
 * When a visit may be recorded: on a website only while the visitor allows analytics, and in
 * an extension and an app, which have nobody to ask, always. The SDK is the real one on a
 * production page, which the page's trap stands around, so no Sentry ever hears of it.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('../lib/door.js');

const PAGE_LIB = path.join(__dirname, '..', 'lib', 'page');
const modules = { page: path.join(PAGE_LIB, 'monitoring.js'), consent: path.join(PAGE_LIB, 'consent.js') };

const ENVELOPE = 'https://o1.ingest.sentry.io/api/1/envelope/';

// What a visitor answers on analytics. Ads say the opposite each time, so no case passes by reading that.
const YES = { analytics: true, marketing: false };
const NO = { analytics: false, marketing: true };

const RECORDED = { runs: true, marked: true };
const NOT_RECORDED = { runs: false, marked: false };

/**
 * A visitor's production page of a brand with a DSN, its SDK started.
 * @param {object} [options]
 * @param {object|null} [options.answer] - The consent record it has from the start, null for none.
 * @param {string} [options.runtime] - What shows the page.
 * @param {object} [options.rates] - The rates the brand set.
 */
async function visit({ answer = null, runtime = 'web', rates = {} } = {}) {
  const { call, requests } = await clientPage({ modules });
  await call(async ({ omega, page, consent }, config, first) => {
    page.asVisitor();
    if (first) window.answer = consent.giveRecord(omega, first);
    await omega.initialize(config);
    await page.until(() => omega.sentry.initialized);
  }, {
    ...PAGE_CONFIG,
    environment: 'production',
    runtime,
    monitoring: { providers: { sentry: { dsn: 'https://key@o1.ingest.sentry.io/1', bundlePatterns: ['omega-page-bundle.js'], ...rates } } },
  }, answer);

  return {
    call,
    recording: () => call(({ omega, page }) => page.recording(omega)),
    say: (next) => call(({ page }, given) => {
      window.answer(given);
      return page.turn();
    }, next),
    /** Report an error, and wait until it has left the page. */
    async report(t) {
      await call(({ omega, page }) => { omega.sentry.captureException(page.failure('the card form broke')); });
      await t.waitFor(() => assert.ok(requests(ENVELOPE).some(({ body }) => body.includes('the card form broke'))), { timeout: SPAWN_TIMEOUT });
    },
  };
}

describe('sentry-recording', () => {
  for (const [named, rates, expected] of [
    ['a brand that set no rate has 1% of its visits recorded, and 1% of those an error ends', {}, [0.01, 0.01]],
    ['a brand\'s own rate wins', { replaysSessionSampleRate: 0.5 }, [0.5, 0.01]],
  ]) {
    test(`a visitor who allows analytics is recorded: ${named}`, async () => {
      const { call, recording } = await visit({ answer: YES, rates });
      const told = await call(({ omega }) => {
        const { replaysSessionSampleRate, replaysOnErrorSampleRate } = omega.sentry.Sentry.getClient().getOptions();
        return [replaysSessionSampleRate, replaysOnErrorSampleRate];
      });
      assert.deepStrictEqual({ told, ...await recording() }, { told: expected, ...RECORDED });
    });
  }

  // No answer where one is needed reads the same on the record as a no
  for (const [named, answer] of [['a visitor who said no to analytics', NO], ['a website page with no consent record to ask', null]]) {
    test(`${named} is not recorded, and an error there is still sent`, async (t) => {
      const { report, recording } = await visit({ answer });
      await report(t);
      assert.deepStrictEqual(await recording(), NOT_RECORDED);
    });
  }

  test('a yes later on the page starts the recording with no reload', async (t) => {
    const { say, recording } = await visit({ answer: NO });
    assert.deepStrictEqual(await recording(), NOT_RECORDED);

    await say(YES);
    await t.waitFor(async () => assert.deepStrictEqual(await recording(), RECORDED), { timeout: SPAWN_TIMEOUT });
  });

  test('a no stops a running recording for good, whatever is answered after it on that page', async (t) => {
    const { say, recording } = await visit({ answer: YES });
    await say(NO);
    await t.waitFor(async () => assert.deepStrictEqual(await recording(), NOT_RECORDED), { timeout: SPAWN_TIMEOUT });

    await say(YES);
    assert.deepStrictEqual(await recording(), NOT_RECORDED);
  });

  for (const [named, runtime] of [['a page of an extension', 'browser-extension'], ['a window of an app', 'electron']]) {
    test(`${named}, which has nobody to ask, is recorded`, async () => {
      const { recording } = await visit({ runtime });
      assert.deepStrictEqual(await recording(), RECORDED);
    });
  }
});
