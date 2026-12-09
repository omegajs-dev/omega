/**
 * Test: recaptcha.verify() owns the whole subscribe-verification decision
 * (cp265) — no RECAPTCHA_SECRET_KEY configured means PASS, even for a
 * missing/empty token. Unkeyed brands are a sanctioned population (cp257:
 * keys are optional and per-brand); the marketing/contact route no longer
 * pre-rejects empty tokens, so this leniency is what keeps their public
 * newsletter forms working.
 *
 * Also covers the rejection trail (#557): a failed verify prints Google's
 * verdict once, so a 403 in Cloud Logging names its own reason.
 */
const path = require('path');
const { verify } = require('../../dist/omega/libraries/recaptcha.js');
const assert = require('node:assert/strict');
const { describe, test, withEnv, applyEnv, captureConsole } = require('@omega.js/backend/test');

const MODULE_PATH = require.resolve('../../dist/omega/libraries/recaptcha.js');

/**
 * Run verify() against a STUBBED siteverify, with console.warn recorded. The
 * library requires `wonderful-fetch` at module load, so the cache entry is
 * swapped and the library re-required: the real verify() runs, only the wire
 * is fake. Both are restored, so later cases keep the real transport.
 *
 * @param {import('node:test').TestContext} t - The case, whose console.warn is recorded
 * @param {object} options
 * @param {object} options.answer - What siteverify answers.
 * @param {string} [options.token] - The token handed to verify().
 * @returns {Promise<{result: boolean, warnings: string[], calls: object[]}>}
 */
async function verifyOnStubbedSiteverify(t, { answer, token }) {
  const fetchPath = require.resolve('wonderful-fetch', { paths: [path.dirname(MODULE_PATH)] });
  const realFetch = require.cache[fetchPath];
  const calls = [];

  require.cache[fetchPath] = {
    id: fetchPath,
    filename: fetchPath,
    loaded: true,
    exports: (url, options) => {
      calls.push({ url: url, options: options });
      return Promise.resolve(answer);
    },
  };
  delete require.cache[MODULE_PATH];

  const restoreEnv = applyEnv({ RECAPTCHA_SECRET_KEY: 'test-secret-never-sent' });
  const warnings = captureConsole(t, ['warn']);

  try {
    const result = await require(MODULE_PATH).verify(token || 'test-token-never-logged');

    return { result: result, warnings: warnings, calls: calls };
  } finally {
    restoreEnv();

    if (realFetch) {
      require.cache[fetchPath] = realFetch;
    } else {
      delete require.cache[fetchPath];
    }
    delete require.cache[MODULE_PATH];
    require(MODULE_PATH);
  }
}

describe('recaptcha.verify() no-secret leniency + the rejection trail', () => {
  test('no-secret-configured-passes-any-token-shape', async () => {
    await withEnv({ RECAPTCHA_SECRET_KEY: undefined }, async () => {
      assert.strictEqual(await verify(''), true, 'empty token passes without a secret');
      assert.strictEqual(await verify(undefined), true, 'missing token passes without a secret');
      assert.strictEqual(await verify('anything'), true, 'any token passes without a secret');
    });
  });

  test('secret-configured-rejects-a-missing-token-before-any-network-call', async () => {
    await withEnv({ RECAPTCHA_SECRET_KEY: 'test-secret-never-sent' }, async () => {
      assert.strictEqual(await verify(''), false, 'empty token fails closed with a secret');
      assert.strictEqual(await verify(undefined), false, 'missing token fails closed with a secret');
    });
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

  test('a-passing-verify-stays-silent', async (t) => {
    const { result, warnings } = await verifyOnStubbedSiteverify(t, {
      answer: { success: true, score: 0.9, action: 'contact', hostname: 'omegajs.dev' },
    });

    assert.strictEqual(result, true, 'a good token passes');
    assert.strictEqual(warnings.length, 0, 'a pass prints nothing');
  });
});
