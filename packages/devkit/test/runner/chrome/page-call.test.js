// Unit tests for src/test/page-call.js: callPage and evaluateHeld, in a real
// headless Chrome (skipped where none is installed), since Chrome's debugger
// holds an awaited page promise only weakly and only a real collection shows it.

const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');

const { callPage, evaluateHeld } = require('../../../src/test/page-call');
const { launchBrowser, closeChrome, chromeMissing } = require('../../../src/test/browser');

describe('page-call', { skip: chromeMissing(__dirname) }, () => {
  let browser = null;
  let page = null;
  let cdp = null;

  before(async () => {
    browser = await launchBrowser({ from: __dirname });
    page = await browser.newPage();
    await page.setContent('<!doctype html><title>callPage</title><body></body>');
    cdp = await page.createCDPSession();
  });

  after(async () => {
    if (browser) await closeChrome(browser);
  });

  // Settles after a timer, then queues allocating microtasks ahead of the
  // debugger's read: the window where a settled promise nothing holds is lost.
  async function settlesThenAllocates(answer) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let k = 0; k < 3000; k++) queueMicrotask(() => { new Array(100).fill(k); });
    return answer;
  }

  // A collection sent right after the call goes out lands once the page
  // function has settled and before the debugger reads its value.
  async function underCollection(call) {
    const answer = call().then((value) => ({ value }), (error) => ({ error }));
    const collected = cdp.send('HeapProfiler.collectGarbage');
    const outcome = await answer;
    await collected;
    return outcome;
  }

  describe('callPage', () => {
    test('a settled promise survives a collection before the debugger reads it', async () => {
      const outcome = await underCollection(() => callPage(page, settlesThenAllocates, 'the charts are drawn'));
      assert.strictEqual(outcome.error, undefined, 'callPage must keep the promise reachable until its value arrives');
      assert.strictEqual(outcome.value, 'the charts are drawn');
    });

    test('a plain page.evaluate of the same function loses its promise to a collection that lands in the window', async (t) => {
      const outcome = await underCollection(() => page.evaluate(settlesThenAllocates, 'the charts are drawn'));
      if ('value' in outcome) return t.skip('the forced collection missed the window this run');
      assert.match(outcome.error.message, /Promise was collected/);
    });

    test('the page function receives the arguments', async () => {
      const received = await callPage(page, async (word, list, options) => ({ word, list, options }), 'chart', [1, 2], { kind: 'bar' });
      assert.deepStrictEqual(received, { word: 'chart', list: [1, 2], options: { kind: 'bar' } });
    });

    test('a promise that rejects in the page rejects the call with its message', async () => {
      const error = await callPage(page, async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        throw new Error('the chart chunk failed to load');
      }).then(() => null, (e) => e);
      assert.strictEqual(error.message, 'the chart chunk failed to load');
    });

    test('a page function returning a plain value answers it unchanged', async () => {
      const answer = await callPage(page, () => ({ count: 4, kinds: ['line', 'bar'], empty: null }));
      assert.deepStrictEqual(answer, { count: 4, kinds: ['line', 'bar'], empty: null });
    });

    test('a page function that navigates still answers its value', async () => {
      const leaving = await browser.newPage();
      for (let visit = 0; visit < 20; visit++) {
        // Each visit waits for the page to arrive: a call sent while it still leaves never runs in it.
        const [, answer] = await Promise.all([
          leaving.waitForNavigation(),
          callPage(leaving, (next) => { location.href = `about:blank?${next}`; return next; }, visit),
        ]);
        assert.strictEqual(answer, visit);
      }
      await leaving.close();
    });

    test('a page function sees no name of the call that carries it', async () => {
      const seen = await callPage(page, () => ['hold', 'key', 'args', 'held', 'promise'].filter((name) => eval(`typeof ${name}`) !== 'undefined'));
      assert.deepStrictEqual(seen, []);
    });

    test('once the call has answered, the page holds its promise no more', async () => {
      const answer = await callPage(page, (value) => {
        const promise = new Promise((resolve) => setTimeout(() => resolve(value), 0));
        window.__callPagePromise = new WeakRef(promise);
        return promise;
      }, 'answered');
      assert.strictEqual(answer, 'answered');

      await cdp.send('HeapProfiler.collectGarbage');
      const released = await page.evaluate(() => window.__callPagePromise.deref() === undefined);
      assert.strictEqual(released, true, 'a hold left in the page keeps every answered promise alive');
    });

    test('once a call has rejected, the page holds its promise no more', async () => {
      const error = await callPage(page, (message) => {
        const promise = new Promise((_, reject) => setTimeout(() => reject(new Error(message)), 0));
        window.__callPageRejected = new WeakRef(promise);
        return promise;
      }, 'rejected').then(() => null, (e) => e);
      assert.strictEqual(error.message, 'rejected');

      await cdp.send('HeapProfiler.collectGarbage');
      const released = await page.evaluate(() => window.__callPageRejected.deref() === undefined);
      assert.strictEqual(released, true, 'a hold left in the page keeps every rejected promise alive');
    });
  });

  // A raw caller's own debugger session: evaluateHeld's `send` is its `send`.
  describe('evaluateHeld', () => {
    const send = (method, params) => cdp.send(method, params);
    // Lets a `Runtime.awaitPromise` through only once the page's earlier timers
    // have run (so the promise has settled) and a collection has been forced.
    const collectingSend = async (method, params) => {
      if (method === 'Runtime.awaitPromise') {
        await callPage(page, () => new Promise((resolve) => setTimeout(resolve, 0)));
        await cdp.send('HeapProfiler.collectGarbage');
      }
      return cdp.send(method, params);
    };
    const collected = async (name) => {
      await cdp.send('HeapProfiler.collectGarbage');
      return page.evaluate((key) => window[key].deref() === undefined, name);
    };
    // A promise that runs `settle` on a timer, with a WeakRef to it left on `window[name]`.
    const watchedPromise = (name, settle) => `(() => {
      const promise = new Promise((resolve, reject) => setTimeout(() => ${settle}, 0));
      window[${JSON.stringify(name)}] = new WeakRef(promise);
      return promise;
    })()`;
    // The object `literal` makes, with a WeakRef to it left on `window[name]`.
    const watchedValue = (name, literal) => `(() => {
      const value = ${literal};
      window[${JSON.stringify(name)}] = new WeakRef(value);
      return value;
    })()`;
    const settles = `(${settlesThenAllocates})('the charts are drawn')`;

    test('a settled promise survives a collection before the debugger reads it', async () => {
      const outcome = await underCollection(() => evaluateHeld(collectingSend, { expression: settles, returnByValue: true }));
      assert.strictEqual(outcome.error, undefined, 'evaluateHeld must keep the promise reachable until its value arrives');
      assert.strictEqual(outcome.value.exceptionDetails, undefined);
      assert.strictEqual(outcome.value.result.value, 'the charts are drawn');
    });

    test('a raw awaited Runtime.evaluate of the same script loses its promise to a collection that lands in the window', async (t) => {
      const outcome = await underCollection(() => cdp.send('Runtime.evaluate', { expression: settles, awaitPromise: true, returnByValue: true }));
      if ('value' in outcome) return t.skip('the forced collection missed the window this run');
      assert.match(outcome.error.message, /Promise was collected/);
    });

    test('once a call has answered, and once one has failed, the page can collect its promise', async () => {
      const answered = await evaluateHeld(send, { expression: watchedPromise('__heldAnswered', "resolve('answered')"), returnByValue: true });
      assert.strictEqual(answered.result.value, 'answered');
      assert.strictEqual(await collected('__heldAnswered'), true, 'a handle left unreleased keeps every answered promise alive');

      const failed = await evaluateHeld(send, { expression: watchedPromise('__heldFailed', "reject(new Error('failed'))"), returnByValue: true });
      assert.strictEqual(failed.exceptionDetails.exception.description.split('\n')[0], 'Error: failed');
      assert.strictEqual(await collected('__heldFailed'), true, 'a handle left unreleased keeps every failed promise alive');
    });

    test('once a call on an object that is not a promise has answered, and once one has failed, the page can collect the object', async () => {
      const answered = await evaluateHeld(send, { expression: watchedValue('__heldObject', '{ count: 4 }'), returnByValue: true });
      assert.deepStrictEqual(answered.result.value, { count: 4 });
      assert.strictEqual(await collected('__heldObject'), true, 'a handle left unreleased keeps every answered object alive');

      const failed = await evaluateHeld(send, { expression: watchedValue('__heldThenable', "{ then() { throw new Error('then failed'); } }"), returnByValue: true });
      assert.strictEqual(failed.exceptionDetails.exception.description.split('\n')[0], 'Error: then failed');
      assert.strictEqual(await collected('__heldThenable'), true, 'a handle left unreleased keeps every failed object alive');
    });

    test('a thenable answers the value it resolves to, as the plain call does', async () => {
      const reply = await evaluateHeld(send, {
        expression: "({ then(resolve) { setTimeout(() => resolve('thenable-value'), 0); } })",
        returnByValue: true,
      });
      assert.strictEqual(reply.exceptionDetails, undefined);
      assert.deepStrictEqual(reply.result, { type: 'string', value: 'thenable-value' });
    });

    test('a promise that rejects answers the page\'s error as exceptionDetails', async () => {
      const reply = await evaluateHeld(send, {
        expression: `new Promise((resolve, reject) => setTimeout(() => reject(new Error('the chart chunk failed to load')), 0))`,
        returnByValue: true,
      });
      assert.strictEqual(reply.exceptionDetails.exception.description.split('\n')[0], 'Error: the chart chunk failed to load');
    });

    test('a list of statements whose last value is a promise answers its value', async () => {
      const reply = await evaluateHeld(send, {
        expression: 'let chartCount = 41; new Promise((resolve) => setTimeout(() => resolve(chartCount + 1), 0))',
        returnByValue: true,
      });
      assert.strictEqual(reply.exceptionDetails, undefined);
      assert.strictEqual(reply.result.value, 42);
    });

    test('a value that is not a promise answers as the plain call does, by value when asked', async () => {
      const expression = "({ count: 4, kinds: ['line', 'bar'], empty: null })";
      const byValue = await evaluateHeld(send, { expression, returnByValue: true });
      assert.deepStrictEqual(byValue.result, { type: 'object', value: { count: 4, kinds: ['line', 'bar'], empty: null } });
      assert.strictEqual((await evaluateHeld(send, { expression: '6 * 7' })).result.value, 42);

      const byHandle = await evaluateHeld(send, { expression });
      assert.strictEqual(byHandle.result.className, 'Object');
      const read = await cdp.send('Runtime.callFunctionOn', { objectId: byHandle.result.objectId, functionDeclaration: 'function () { return this.count; }', returnByValue: true });
      assert.strictEqual(read.result.value, 4, 'a handle the caller asked for is the caller\'s until it releases it');
      await cdp.send('Runtime.releaseObject', { objectId: byHandle.result.objectId });
    });
  });
});
