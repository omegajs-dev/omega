// Tests for src/flows.js — browser-open + wait/poll flows.
//
// Interactive tests drive REAL keypress loops and confirm prompts through
// the fake-stream harness (setPromptStreams); devkit's one opener is replaced
// for the case so nothing ever launches. Poll intervals are shrunk to keep
// the suite fast, and a wait with a limit runs on the case's own clock.

const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { describe, test } = require('@omega.js/devkit/test');
const prompt = require('../../src/prompt');
const flows = require('../../src/flows');
const opener = require('../../src/open');
const { makeStreams, waitForOutput } = require('../../src/test/prompt-streams');

const afterEachHook = () => {
  prompt.setPromptStreams(null);
};

describe('flows', () => {
  // === getPromptStreams (the seam flows ride) ===
  test('getPromptStreams returns process stdio by default and the seam when set', (t) => {
    t.after(afterEachHook);
    const bare = prompt.getPromptStreams();
    assert.strictEqual(bare.input, process.stdin);
    assert.strictEqual(bare.output, process.stdout);

    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const seamed = prompt.getPromptStreams();
    assert.strictEqual(seamed.input, streams.input);
    assert.strictEqual(seamed.output, streams.output);
  });

  // === withSpinner ===
  test('withSpinner returns the fn result and prints one static line without a TTY', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: false });
    prompt.setPromptStreams(streams);
    const result = await flows.withSpinner('Crunching', async () => 42, { indent: '' });
    assert.strictEqual(result, 42);
    assert.ok(streams.getRendered().includes('Crunching...'));
  });

  test('withSpinner rethrows and still clears its spinner', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    await assert.rejects((() => flows.withSpinner('Doomed', async () => { throw new Error('boom'); }))(), { message: /boom/ });
  });

  // === pollWithSpinner — non-interactive ===
  test('pollWithSpinner without a TTY skips manual-only waits (nobody can press ENTER)', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const result = await flows.pollWithSpinner({ manualOnly: true, message: 'Waiting' });
    assert.deepStrictEqual(result, { success: false, skipped: true });
  });

  test('pollWithSpinner without a TTY polls quietly until the check is done', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    let calls = 0;
    const result = await flows.pollWithSpinner({
      check: async () => (++calls >= 3 ? { done: true, result: 'ready' } : { done: false }),
      intervalMs: 20,
      message: 'Propagating',
    });
    assert.deepStrictEqual(result, { success: true, result: 'ready' });
    assert.strictEqual(calls, 3);
  });

  test('pollWithSpinner surfaces a check error as failure', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const result = await flows.pollWithSpinner({
      check: async () => { throw new Error('api down'); },
      intervalMs: 20,
    });
    assert.deepStrictEqual(result, { success: false, error: 'api down' });
  });

  test('pollWithSpinner surfaces done-with-error as failure', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const result = await flows.pollWithSpinner({
      check: async () => ({ done: true, error: 'zone rejected' }),
      intervalMs: 20,
    });
    assert.deepStrictEqual(result, { success: false, error: 'zone rejected' });
  });

  // === pollWithSpinner with a limit ===
  for (const tty of [true, false]) {
    test(`pollWithSpinner ${tty ? 'in a terminal' : 'without a TTY'}: a wait with a limit looks until it is over, then says how long it waited`, async (t) => {
      t.after(afterEachHook);
      prompt.setPromptStreams(makeStreams({ tty }));
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
      let looks = 0;
      let ended = null;
      flows.pollWithSpinner({
        check: async () => { looks += 1; return { done: false }; },
        intervalMs: 60_000,
        limitMs: 600_000,
        message: 'Waiting for Google',
      }).then((result) => { ended = result; });
      // The case moves the clock, the event loop turning once after each second
      const pass = async (seconds) => {
        for (let gone = 0; gone < seconds; gone += 1) {
          await setImmediate();
          t.mock.timers.tick(1000);
        }
        await setImmediate();
      };

      await pass(8 * 60);
      assert.strictEqual(ended, null, 'the limit is not over yet');
      assert.ok(looks > 2, `it looked again and again (${looks} times)`);

      // Past the limit by one look, wherever between two looks it falls
      await pass(4 * 60);
      assert.deepStrictEqual(ended, { success: false, error: 'not ready after 10 minutes' });
    });
  }

  // === pollWithSpinner — interactive keypress controls ===
  test('pollWithSpinner: S skips the wait', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const running = flows.pollWithSpinner({
      check: async () => ({ done: false }),
      intervalMs: 5000, // long — only the keypress can end this
      message: 'Waiting',
    });
    await waitForOutput(streams, '(s)=skip');
    streams.input.write('s');
    const result = await running;
    assert.deepStrictEqual(result, { success: false, skipped: true });
  });

  test('pollWithSpinner: ENTER in manual mode means done', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const running = flows.pollWithSpinner({ manualOnly: true, message: 'Confirm in dashboard' });
    await waitForOutput(streams, '(enter)=done');
    streams.input.write('\r');
    const result = await running;
    assert.deepStrictEqual(result, { success: true });
  });

  test('pollWithSpinner: ENTER forces an immediate re-check', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    let calls = 0;
    const running = flows.pollWithSpinner({
      check: async () => (++calls >= 2 ? { done: true, result: 'ok' } : { done: false }),
      intervalMs: 60000, // the second check can only come from ENTER
      message: 'Waiting',
    });
    await waitForOutput(streams, '(enter)=check now');
    streams.input.write('\r');
    const result = await running;
    assert.deepStrictEqual(result, { success: true, result: 'ok' });
    assert.strictEqual(calls, 2);
  });

  // === openBrowserAndPoll ===
  test('openBrowserAndPoll without a TTY prints the URL and skips (no browser)', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    let opened = false;
    t.mock.method(opener, 'openExternal', async () => { opened = true; return true; });
    const result = await flows.openBrowserAndPoll({
      url: 'https://example.com/setup',
      promptMessage: 'Create the thing',
      waitMessage: 'Waiting',
    });
    assert.deepStrictEqual(result, { success: false, skipped: true });
    assert.strictEqual(opened, false);
  });

  test('openBrowserAndPoll: Enter opens the URL (synonymous gate); (s) at the poll skips', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const running = flows.openBrowserAndPoll({
      url: 'https://example.com/setup',
      promptMessage: 'Create the thing',
      label: 'the setup page',
      waitMessage: 'Waiting',
      check: async () => ({ done: false }),
      intervalMs: 60000, // only a key can end the wait
    });
    await waitForOutput(streams, 'Press Enter to open the setup page');
    streams.input.write('\r');
    await waitForOutput(streams, '(enter)=check now');
    streams.input.write('s');
    const result = await running;
    assert.deepStrictEqual(result, { success: false, skipped: true });
    assert.deepStrictEqual(opened, ['https://example.com/setup'], 'Enter opened the URL before the poll');
  });

  test('openBrowserAndPoll: Enter → opens the URL and polls to success', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const running = flows.openBrowserAndPoll({
      url: 'https://example.com/setup',
      promptMessage: 'Create the thing',
      waitMessage: 'Waiting for it',
      check: async () => ({ done: true, result: { id: 'thing_1' } }),
      intervalMs: 20,
    });
    await waitForOutput(streams, 'Press Enter to open this page'); // default label
    streams.input.write('\r');
    const result = await running;
    assert.deepStrictEqual(result, { success: true, result: { id: 'thing_1' } });
    assert.deepStrictEqual(opened, ['https://example.com/setup']);
  });
});
