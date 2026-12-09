/**
 * Test: AI token accounting (libraries/ai/tokens.js + libraries/ai/index.js)
 *
 * Usage must be computed from the response of the call that asked for it. The
 * old accounting handed every caller the provider's running counter object and
 * reconstructed per-call numbers from a `_lastTokens` delta on the shared AI
 * instance — two overlapping calls interleaved their deltas and each caller
 * read the other's tokens (#287).
 *
 * The parallel cases drive the real `test` provider (a first-class provider,
 * not a mock) whose `[[delay:ms]]` directive makes the calls resolve out of
 * order. No network involved by design.
 */
const AI = require('../../dist/omega/libraries/ai/index.js');
const { emptyTokens, buildTokens, addTokens } = require('../../dist/omega/libraries/ai/tokens.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// No Omega instance — the test provider falls back to isTesting(), which the test
// lane's OMEGA_ENVIRONMENT=testing answers
function makeAI() {
  return new AI({}, 'test');
}

const SHORT_CALL = {
  provider: 'test',
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user',   content: 'hi' },
  ],
};

// Longer input + a delay so this call resolves AFTER the short one started and
// finished — the interleaving that misattributed usage
const LONG_CALL = {
  provider: 'test',
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user',   content: `[[delay:60]]${'a lengthy customer question '.repeat(20)}` },
  ],
};

describe('AI token accounting (per-call usage, parallel callers)', () => {
  // ─── tokens.js pure helpers ───
  test('build-tokens-computes-counts-and-prices-for-one-call', async () => {
    const tokens = buildTokens(1000, 500, { input: 2, output: 10 });

    assert.strictEqual(tokens.input.count, 1000, 'input count');
    assert.strictEqual(tokens.output.count, 500, 'output count');
    assert.strictEqual(tokens.total.count, 1500, 'total count');
    assert.strictEqual(tokens.input.price, 0.002, 'input price per 1M');
    assert.strictEqual(tokens.output.price, 0.005, 'output price per 1M');
    assert.strictEqual(tokens.total.price, 0.007, 'total price');
  });

  test('build-tokens-treats-missing-usage-as-zero', async () => {
    const tokens = buildTokens(undefined, undefined, { input: 2, output: 10 });

    assert.deepStrictEqual(tokens, emptyTokens(), 'missing usage → zeroed report');
  });

  test('add-tokens-accumulates-calls-into-a-running-counter', async () => {
    const running = emptyTokens();
    const modelConfig = { input: 10, output: 100 };

    addTokens(running, buildTokens(100000, 50000, modelConfig));
    addTokens(running, buildTokens(300000, 150000, modelConfig));

    assert.strictEqual(running.input.count, 400000, 'input counts summed');
    assert.strictEqual(running.output.count, 200000, 'output counts summed');
    assert.strictEqual(running.total.count, 600000, 'total count summed');
    assert.strictEqual(running.input.price, 4, 'input prices summed');
    assert.strictEqual(running.output.price, 20, 'output prices summed');
    assert.strictEqual(running.total.price, 24, 'total price summed');
  });

  // ─── ai.request(): usage belongs to the call that made it ───
  test('sequential-calls-each-report-only-their-own-usage', async () => {
    const ai = makeAI();

    const first = await ai.request(SHORT_CALL);
    const second = await ai.request(SHORT_CALL);

    assert.deepStrictEqual(second.tokens, first.tokens, 'identical calls report identical usage');
    assert.strictEqual(ai.tokens.total.count, first.tokens.total.count + second.tokens.total.count, 'instance counter is the sum of both calls');
  });

  test('parallel-calls-report-their-own-usage-not-the-running-total', async () => {
    // Reference: what each call reports with nothing else in flight
    const shortAlone = (await makeAI().request(SHORT_CALL)).tokens;
    const longAlone = (await makeAI().request(LONG_CALL)).tokens;

    assert.strictEqual(longAlone.input.count > shortAlone.input.count, true, 'the two calls have distinct usage');

    // Same AI instance, both in flight, resolving out of order (the long
    // call is delayed, so the short call finishes first)
    const ai = makeAI();
    const [long, short] = await Promise.all([
      ai.request(LONG_CALL),
      ai.request(SHORT_CALL),
    ]);

    assert.deepStrictEqual(short.tokens, shortAlone, 'short caller reads its own response usage');
    assert.deepStrictEqual(long.tokens, longAlone, 'long caller reads its own response usage');
    assert.notStrictEqual(short.tokens, long.tokens, 'callers do not share one tokens object');
    assert.strictEqual(ai.tokens.total.count, shortAlone.total.count + longAlone.total.count, 'instance counter still totals every call');
  });

  test('parallel-calls-do-not-mutate-an-earlier-callers-report', async () => {
    const ai = makeAI();

    const first = await ai.request(SHORT_CALL);
    const snapshot = JSON.parse(JSON.stringify(first.tokens));

    await ai.request(LONG_CALL);

    assert.deepStrictEqual(first.tokens, snapshot, 'a later call cannot change an earlier report');
  });
});
