/**
 * cdp-live tests: `whileLive(session, work, onCrash)` is the one race between
 * a CDP call and the page crashing under it. A crash must end the wait at
 * once with the caller's own error, and the crash listener never outlives
 * the call either way.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { EventEmitter } = require('node:events');

const { whileLive } = require('@omega.js/devkit/cdp-live');

const CRASHED = 'Inspector.targetCrashed';

// A promise and its settle handles, so a case decides when work ends.
function deferred() {
  const handles = {};
  handles.promise = new Promise((resolve, reject) => Object.assign(handles, { resolve, reject }));
  return handles;
}

describe('cdp-live', () => {
  test('work that resolves answers its value, and the crash listener is removed', async () => {
    const session = new EventEmitter();

    const value = await whileLive(session, Promise.resolve('evaluated'), () => new Error('crashed'));

    assert.strictEqual(value, 'evaluated');
    assert.strictEqual(session.listenerCount(CRASHED), 0, 'a listener left behind fires on a later crash');
  });

  test('a crash before work settles rejects at once with the onCrash error, and the listener is removed', async () => {
    const session = new EventEmitter();
    const work = deferred();
    const crash = new Error('the page crashed under the call');

    const raced = whileLive(session, work.promise, () => crash);
    assert.strictEqual(session.listenerCount(CRASHED), 1, 'the race listens for the crash');
    session.emit(CRASHED, {});

    // work never settles: only the crash can end this wait.
    await assert.rejects(raced, (error) => error === crash);
    assert.strictEqual(session.listenerCount(CRASHED), 0);
    work.resolve('too late');
  });

  test('work that rejects passes its own error through', async () => {
    const session = new EventEmitter();
    const failure = new Error('Runtime.evaluate failed');

    await assert.rejects(whileLive(session, Promise.reject(failure), () => new Error('crashed')), (error) => error === failure);
    assert.strictEqual(session.listenerCount(CRASHED), 0);
  });
});
