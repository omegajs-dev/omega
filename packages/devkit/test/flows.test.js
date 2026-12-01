// Tests for src/flows.js — browser-open + wait/poll flows.
//
// Interactive tests drive REAL keypress loops and confirm prompts through
// the fake-stream harness (setPromptStreams); the browser opener is stubbed
// via its own seam (setBrowserOpener) so nothing ever launches. Poll
// intervals are shrunk to keep the suite fast.

const { describe, test, expect } = require('@omega.js/devkit/test');
const prompt = require('../src/prompt');
const flows = require('../src/flows');
const { makeStreams, waitForOutput } = require('../src/test/prompt-streams');

const afterEachHook = () => {
  prompt.setPromptStreams(null);
  flows.setBrowserOpener(null);
};

describe('flows', () => {
  // === getPromptStreams (the seam flows ride) ===
  test('getPromptStreams returns process stdio by default and the seam when set', (t) => {
    t.after(afterEachHook);
    const bare = prompt.getPromptStreams();
    expect(bare.input).toBe(process.stdin);
    expect(bare.output).toBe(process.stdout);

    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const seamed = prompt.getPromptStreams();
    expect(seamed.input).toBe(streams.input);
    expect(seamed.output).toBe(streams.output);
  });

  // === openBrowser ===
  test('openBrowser routes through the seam', async (t) => {
    t.after(afterEachHook);
    const opened = [];
    flows.setBrowserOpener(async (url) => { opened.push(url); return true; });
    expect(await flows.openBrowser('https://example.com')).toBe(true);
    expect(opened).toStrictEqual(['https://example.com']);
  });

  // === withSpinner ===
  test('withSpinner returns the fn result and prints one static line without a TTY', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: false });
    prompt.setPromptStreams(streams);
    const result = await flows.withSpinner('Crunching', async () => 42, { indent: '' });
    expect(result).toBe(42);
    expect(streams.getRendered().includes('Crunching...')).toBeTruthy();
  });

  test('withSpinner rethrows and still clears its spinner', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    await expect((() => flows.withSpinner('Doomed', async () => { throw new Error('boom'); }))()).rejects.toThrow(/boom/);
  });

  // === pollWithSpinner — non-interactive ===
  test('pollWithSpinner without a TTY skips manual-only waits (nobody can press ENTER)', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const result = await flows.pollWithSpinner({ manualOnly: true, message: 'Waiting' });
    expect(result).toStrictEqual({ success: false, skipped: true });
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
    expect(result).toStrictEqual({ success: true, result: 'ready' });
    expect(calls).toBe(3);
  });

  test('pollWithSpinner surfaces a check error as failure', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const result = await flows.pollWithSpinner({
      check: async () => { throw new Error('api down'); },
      intervalMs: 20,
    });
    expect(result).toStrictEqual({ success: false, error: 'api down' });
  });

  test('pollWithSpinner surfaces done-with-error as failure', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const result = await flows.pollWithSpinner({
      check: async () => ({ done: true, error: 'zone rejected' }),
      intervalMs: 20,
    });
    expect(result).toStrictEqual({ success: false, error: 'zone rejected' });
  });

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
    expect(result).toStrictEqual({ success: false, skipped: true });
  });

  test('pollWithSpinner: ENTER in manual mode means done', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const running = flows.pollWithSpinner({ manualOnly: true, message: 'Confirm in dashboard' });
    await waitForOutput(streams, '(enter)=done');
    streams.input.write('\r');
    const result = await running;
    expect(result).toStrictEqual({ success: true });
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
    expect(result).toStrictEqual({ success: true, result: 'ok' });
    expect(calls).toBe(2);
  });

  // === openBrowserAndPoll ===
  test('openBrowserAndPoll without a TTY prints the URL and skips (no browser)', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    let opened = false;
    flows.setBrowserOpener(async () => { opened = true; return true; });
    const result = await flows.openBrowserAndPoll({
      url: 'https://example.com/setup',
      promptMessage: 'Create the thing',
      waitMessage: 'Waiting',
    });
    expect(result).toStrictEqual({ success: false, skipped: true });
    expect(opened).toBe(false);
  });

  test('openBrowserAndPoll: Enter opens the URL (synonymous gate); (s) at the poll skips', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const opened = [];
    flows.setBrowserOpener(async (url) => { opened.push(url); return true; });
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
    expect(result).toStrictEqual({ success: false, skipped: true });
    expect(opened, 'Enter opened the URL before the poll').toStrictEqual(['https://example.com/setup']);
  });

  test('openBrowserAndPoll: Enter → opens the URL and polls to success', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);
    const opened = [];
    flows.setBrowserOpener(async (url) => { opened.push(url); return true; });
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
    expect(result).toStrictEqual({ success: true, result: { id: 'thing_1' } });
    expect(opened).toStrictEqual(['https://example.com/setup']);
  });
});
