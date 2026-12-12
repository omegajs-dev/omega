// The release task's verdict on a build that uploaded NOTHING. electron-builder's
// `build()` promise resolves with the LOCAL artifact paths whether or not a byte
// reached the publish provider, while electron-publish logs `skipped publishing`
// (`reason=existing release published more than 2 hours ago tag=v0.0.1`). A
// release that uploaded nothing is a failed release, and the only report of the
// skip is electron-builder's own logger, so the task reads it there.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

const RELEASE_TASK = path.join(__dirname, '..', '..', 'dist', 'gulp', 'tasks', 'release.js');

// The fields electron-publish's gitHubPublisher carries on both warnings.
const PUBLISH_FIELDS = { tag: 'v0.0.1', reason: 'existing release published more than 2 hours ago' };

// A stand-in for builder-util's `log`: a Logger whose `warn(fields, message)`
// takes the two shapes the real one does, recording what it was handed.
function fakeBuilderLog() {
  const seen = [];
  return {
    seen,
    warn(messageOrFields, message) {
      seen.push(message === undefined ? messageOrFields : message);
    },
  };
}

describe('release task (#891): a skipped upload is a failed release, never a "Released N artifact(s)" line', () => {
  const step = steps();

  test('every skipped publish is recorded off the build logger, with its reason and tag', step(async () => {
    const { recordSkippedPublishes } = require(RELEASE_TASK);
    const log = fakeBuilderLog();
    const original = log.warn;

    const { result, skips } = await recordSkippedPublishes(log, async () => {
      log.warn(PUBLISH_FIELDS, 'GitHub release not created');
      log.warn({ file: 'App-0.0.1.dmg', ...PUBLISH_FIELDS }, 'skipped publishing');
      log.warn({ file: 'App-0.0.1-mac.zip', ...PUBLISH_FIELDS }, 'skipped publishing');
      log.warn('cannot compute hash of the pending file');
      return ['/tmp/release/App-0.0.1.dmg', '/tmp/release/App-0.0.1-mac.zip'];
    });

    assert.strictEqual(result.length, 2);
    assert.strictEqual(skips.length, 3);
    assert.deepStrictEqual(skips.map((skip) => skip.file).filter(Boolean), ['App-0.0.1.dmg', 'App-0.0.1-mac.zip']);
    assert.strictEqual(skips[0].reason, PUBLISH_FIELDS.reason);
    assert.strictEqual(skips[0].tag, 'v0.0.1');

    // The build's own logging still reaches the logger, and the wrapper is
    // gone the moment the build settles.
    assert.strictEqual(log.seen.length, 4);
    assert.strictEqual(log.warn, original);
  }));

  test('the wrapper restores the logger even when the build throws', step(async () => {
    const { recordSkippedPublishes } = require(RELEASE_TASK);
    const log = fakeBuilderLog();
    const original = log.warn;

    let thrown = null;
    try {
      await recordSkippedPublishes(log, async () => { throw new Error('electron-builder exploded'); });
    } catch (error) {
      thrown = error;
    }

    assert.strictEqual(thrown.message, 'electron-builder exploded');
    assert.strictEqual(log.warn, original);
  }));

  test('a recorded skip fails the release naming the reason, the tag and the fix', step(() => {
    const { skippedUploadError } = require(RELEASE_TASK);
    const skips = [
      { message: 'GitHub release not created', ...PUBLISH_FIELDS },
      { message: 'skipped publishing', file: 'App-0.0.1.dmg', ...PUBLISH_FIELDS },
    ];

    const error = skippedUploadError(skips);
    assert.strictEqual(error instanceof Error, true);
    assert.ok(error.message.includes('existing release published more than 2 hours ago'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('existing release published more than 2 hours ago')}`);
    assert.ok(error.message.includes('v0.0.1'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('v0.0.1')}`);
    assert.ok(error.message.includes('App-0.0.1.dmg'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('App-0.0.1.dmg')}`);
    assert.ok(error.message.includes('Bump the version in package.json'), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify('Bump the version in package.json')}`);
  }));

  test('a build that skipped nothing is the release it always was', step(() => {
    const { skippedUploadError } = require(RELEASE_TASK);
    assert.strictEqual(skippedUploadError([]), null);
  }));
});
