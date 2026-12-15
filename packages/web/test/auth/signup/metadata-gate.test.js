/**
 * The gate on the post-auth signup request (`sendUserSignupMetadata`). The route
 * writes `flags.signupProcessed` late, so a page load inside that window would
 * post again; a per-uid in-flight marker closes it. The marker is set when the
 * POST starts and cleared by a page load that sees the flag true, or by a failed
 * send, so it retries. The server's "already processed" 400 KEEPS it: the flag
 * is landing right behind.
 *
 * The marker sits under the storage module's `temporary.` prefix, so it expires:
 * a tab that died mid-POST never gates the account for good.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { postSignup } = require('../../lib/signup-post.js');

const UID = 'rEfUKtestuid';
const MARKER_PATH = `temporary.signupMetadata.${UID}`;
const SIGNUP_MARKER_TTL_MS = 10 * 60 * 1000;

/** One page load of the account; `marker` is this account's, as the page left it. */
async function pageLoad(options = {}) {
  const { sent, stored } = await postSignup({ uid: UID, ...options });

  return { sent, marker: stored.temporary?.signupMetadata?.[UID] };
}

describe('signup-metadata-gate', () => {
  test('signup gate: an unprocessed doc with no marker posts, and marks the post in flight', async () => {
    const { sent, marker } = await pageLoad();

    assert.strictEqual(sent.length, 1, 'the first page load after signup still posts');
    assert.ok(marker, 'the in-flight marker is keyed by uid');
  });

  test('signup gate: an unprocessed doc posts nothing while the marker is fresh', async () => {
    const { sent, marker } = await pageLoad({ stored: { [MARKER_PATH]: Date.now() } });

    assert.deepStrictEqual(sent, [], 'the doc has not caught up yet: the marker holds the gate');
    assert.ok(marker, 'and the marker stays until a page load sees the flag');
  });

  test('signup gate: a marker older than the TTL reads as absent: the post goes out again', async () => {
    const expired = Date.now() - (SIGNUP_MARKER_TTL_MS + 1000);
    const { sent, marker } = await pageLoad({ stored: { [MARKER_PATH]: expired } });

    assert.strictEqual(sent.length, 1, 'a tab that died mid-POST must not gate the account for good');
    assert.ok(marker > expired, 'and this post marks itself in flight with a fresh timestamp');
  });

  test('signup gate: another user in the same browser is not blocked by the marker', async () => {
    const { sent } = await pageLoad({ uid: 'someone-else', stored: { [MARKER_PATH]: Date.now() } });

    assert.strictEqual(sent.length, 1, 'the marker is per uid, not per browser');
  });

  test('signup gate: a post that never landed clears the marker: the retry is not blocked', async () => {
    const network = await pageLoad({ answer: { abort: true } });
    assert.ok(network.sent.length > 0, 'precondition: the post was tried');
    assert.strictEqual(network.marker, undefined, 'a dead network leaves no gate behind');

    const failed = await pageLoad({ answer: { status: 500, body: 'Internal error' } });
    assert.ok(failed.sent.length > 0, 'precondition: the post was tried');
    assert.strictEqual(failed.marker, undefined, 'a 500 leaves no gate behind either');
  });

  test('signup gate: the server\'s "already processed" 400 KEEPS the marker: the doc is about to show the flag', async () => {
    const { sent, marker } = await pageLoad({ answer: { status: 400, body: 'Signup has already been processed' } });

    assert.strictEqual(sent.length, 1);
    assert.ok(marker, 'the work is done: re-posting would only collect the same 400');
  });

  test('signup gate: a processed doc posts nothing and clears the marker', async () => {
    const { sent, marker } = await pageLoad({ processed: true, stored: { [MARKER_PATH]: Date.now() } });

    assert.deepStrictEqual(sent, [], 'a processed account never posts again');
    assert.strictEqual(marker, undefined, 'the doc caught up, so the marker is done');
  });
});
