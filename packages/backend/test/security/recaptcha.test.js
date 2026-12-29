/**
 * Test: recaptcha.verify() owns the whole subscribe-verification decision:
 * no RECAPTCHA_SECRET_KEY configured means PASS, even for a missing/empty
 * token. Keys are optional and per-brand, and the marketing/contacts route
 * does not pre-reject empty tokens, so this leniency is what keeps an unkeyed
 * brand's public newsletter forms working.
 *
 * Also covers the rejection trail: a failed verify prints Google's
 * verdict once, so a 403 in Cloud Logging names its own reason.
 */
const path = require('path');
const { verify } = require('../../dist/omega/libraries/recaptcha.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole, stubModule } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../lib/_own-omega.js');
const { frontsOf } = require('../lib/_request-lines.js');

const MODULE_PATH = require.resolve('../../dist/omega/libraries/recaptcha.js');

/** An env of the case's own for a brand with reCAPTCHA keyed. */
const keyedEnv = () => ownEnv({ RECAPTCHA_SECRET_KEY: 'test-secret-never-sent' });

/**
 * Run verify() against a STUBBED siteverify, with console.warn recorded. The
 * library requires `wonderful-fetch` at module load, so the cache entry is
 * swapped and the library re-required: the real verify() runs, only the wire
 * is fake. Both are restored, so later cases keep the real transport.
 * @param {import('node:test').TestContext} t - The case, whose console.warn is recorded
 * @param {object} options
 * @param {object} options.answer - What siteverify answers.
 * @param {string} [options.token] - The token handed to verify().
 * @param {object} [options.ctx] - The request verify() logs through; the console without one.
 * @returns {Promise<{result: boolean, warnings: string[], calls: object[]}>}
 */
async function verifyOnStubbedSiteverify(t, { answer, token, ctx }) {
  const fetchPath = require.resolve('wonderful-fetch', { paths: [path.dirname(MODULE_PATH)] });
  const calls = [];

  const unstubFetch = stubModule(fetchPath, (url, options) => {
    calls.push({ url: url, options: options });
    return Promise.resolve(answer);
  });
  delete require.cache[MODULE_PATH];

  const warnings = captureConsole(t, ['warn']);

  try {
    const result = await require(MODULE_PATH).verify(token || 'test-token-never-logged', { env: keyedEnv(), ctx });

    return { result: result, warnings: warnings, calls: calls };
  } finally {
    unstubFetch();
    delete require.cache[MODULE_PATH];
    require(MODULE_PATH);
  }
}

describe('recaptcha.verify() no-secret leniency + the rejection trail', () => {
  test('no-secret-configured-passes-any-token-shape', async () => {
    const env = ownEnv(['RECAPTCHA_SECRET_KEY']);

    assert.strictEqual(await verify('', { env }), true, 'empty token passes without a secret');
    assert.strictEqual(await verify(undefined, { env }), true, 'missing token passes without a secret');
    assert.strictEqual(await verify('anything', { env }), true, 'any token passes without a secret');
  });

  test('secret-configured-rejects-a-missing-token-before-any-network-call', async () => {
    const env = keyedEnv();

    assert.strictEqual(await verify('', { env }), false, 'empty token fails closed with a secret');
    assert.strictEqual(await verify(undefined, { env }), false, 'missing token fails closed with a secret');
  });

  test('low-score-rejection-logs-googles-verdict-once', async (t) => {
    // A live 403 shape: a real key, a real domain, an automated browser,
    // and Google answers success: true, score: 0.2 with no reason. The
    // score IS the diagnosis, so the log line must carry it.
    const { result, warnings } = await verifyOnStubbedSiteverify(t, {
      answer: { success: true, score: 0.2, action: 'contact', hostname: 'omegajs.dev' },
      token: 'token-that-must-never-be-logged',
    });

    assert.strictEqual(result, false, 'a score under the minimum still fails closed');
    assert.strictEqual(warnings.length, 1, 'a rejection prints exactly ONE warn line');

    const line = warnings[0];

    assert.ok(line.includes('[@omega.js/backend:recaptcha]'), `the line carries the identity tag: ${line}`);
    assert.ok(line.includes('score=0.2'), `the line carries the score: ${line}`);
    assert.ok(line.includes('action=contact'), `the line carries the action: ${line}`);
    assert.ok(line.includes('hostname=omegajs.dev'), `the line carries the hostname: ${line}`);
    assert.ok(!line.includes('token-that-must-never-be-logged'), `the line never carries the token: ${line}`);
    assert.ok(!line.includes('test-secret-never-sent'), `the line never carries the secret: ${line}`);
  });

  test('error-codes-rejection-logs-the-codes', async (t) => {
    const { result, warnings } = await verifyOnStubbedSiteverify(t, {
      answer: { success: false, 'error-codes': ['invalid-input-secret', 'timeout-or-duplicate'] },
    });

    assert.strictEqual(result, false, 'success: false fails closed');
    assert.strictEqual(warnings.length, 1, 'a rejection prints exactly ONE warn line');
    assert.ok(warnings[0].includes('error-codes=invalid-input-secret,timeout-or-duplicate'), `the line names every code Google returned: ${warnings[0]}`);
  });

  test('a-rejection-in-a-request-has-its-id-and-the-one-of-its-person', async (t) => {
    const { ctx } = ownContext(ownOmega(), {}, { user: { auth: { uid: 'sender-1' } } });

    const { warnings } = await verifyOnStubbedSiteverify(t, { answer: { success: false }, ctx });

    assert.deepStrictEqual(frontsOf(warnings), [{ id: ctx.id, uid: 'sender-1' }]);
  });

  test('a-passing-verify-stays-silent', async (t) => {
    const { result, warnings } = await verifyOnStubbedSiteverify(t, {
      answer: { success: true, score: 0.9, action: 'contact', hostname: 'omegajs.dev' },
    });

    assert.strictEqual(result, true, 'a good token passes');
    assert.strictEqual(warnings.length, 0, 'a pass prints nothing');
  });
});
