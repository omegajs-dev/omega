// Tests for src/prompt.js — the TTY-safe wrapper around @inquirer/prompts.
//
// Interactive tests drive the REAL inquirer prompts through fake streams
// (setPromptStreams + the src/test/prompt-streams harness): keystrokes go
// in, rendered output comes out, no mocks. waitForOutput() guarantees a
// prompt has rendered (and is listening) before keystrokes are written.

const { describe, test, expect } = require('@omega.js/devkit/test');
const prompt = require('../src/prompt');
const { makeStreams, waitForOutput, DOWN_ARROW } = require('../src/test/prompt-streams');

const afterEachHook = () => {
  prompt.setPromptStreams(null);
};

describe('prompt', () => {
  // === Non-interactive (no TTY) ===
  test('isInteractive is false for non-TTY streams', (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: false });
    prompt.setPromptStreams(streams);
    expect(prompt.isInteractive()).toBe(false);
  });

  test('OMEGA_NON_INTERACTIVE=1 forces isInteractive false even on TTY streams', (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: true }));
    expect(prompt.isInteractive(), 'TTY baseline').toBe(true);
    process.env.OMEGA_NON_INTERACTIVE = '1';
    try {
      expect(prompt.isInteractive()).toBe(false);
    } finally {
      delete process.env.OMEGA_NON_INTERACTIVE;
    }
    expect(prompt.isInteractive(), 'restored after env cleared').toBe(true);
  });

  test('input throws without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await expect((async () => prompt.input({ message: 'Name:' }))()).rejects.toThrow(/Interactive prompt blocked: no TTY available/);
  });

  test('select throws without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await expect((async () => prompt.select({ message: 'Pick:', choices: [{ value: 'a' }] }))()).rejects.toThrow(/Interactive prompt blocked/);
  });

  test('checkbox throws without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await expect((async () => prompt.checkbox({ message: 'Pick:', choices: [{ value: 'a' }] }))()).rejects.toThrow(/Interactive prompt blocked/);
  });

  test('confirm auto-returns its default without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    expect(await prompt.confirm({ message: 'Done?', default: false })).toBe(false);
    expect(await prompt.confirm({ message: 'Done?', default: true })).toBe(true);
    expect(await prompt.confirm({ message: 'Done?' })).toBe(true);
  });

  test('required confirm throws without a TTY instead of auto-accepting', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await expect((async () => prompt.confirm({ message: 'Delete everything?', required: true }))()).rejects.toThrow(/Interactive prompt blocked/);
  });

  test('setPromptStreams(null) restores process stdio (non-TTY under the test runner)', (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: true }));
    expect(prompt.isInteractive()).toBe(true);
    prompt.setPromptStreams(null);
    expect(prompt.isInteractive()).toBe(false);
  });

  // === Interactive (TTY streams, real inquirer) ===
  test('isInteractive is true for TTY streams', (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: true }));
    expect(prompt.isInteractive()).toBe(true);
  });

  test('input resolves typed text', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.input({ message: 'Brand id:' });
    await waitForOutput(streams, 'Brand id:');
    streams.input.write('acme\r');

    expect(await answer).toBe('acme');
  });

  test('input re-prompts on failed validation until the value passes', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.input({
      message: 'Key:',
      validate: (value) => (value.trim().length === 4 ? true : 'must be 4 chars'),
    });
    await waitForOutput(streams, 'Key:');
    streams.input.write('nope!\r');
    await waitForOutput(streams, 'must be 4 chars');
    streams.input.write('\x15'); // ctrl-U — clear the rejected line
    streams.input.write('good\r');

    expect(await answer).toBe('good');
  });

  test('select resolves the arrowed-to choice', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.select({
      message: 'Zone:',
      choices: [{ value: 'first' }, { value: 'second' }],
    });
    await waitForOutput(streams, 'Zone:');
    streams.input.write(DOWN_ARROW);
    streams.input.write('\r');

    expect(await answer).toBe('second');
  });

  test('checkbox resolves toggled choices', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.checkbox({
      message: 'Targets:',
      choices: [{ value: 'web' }, { value: 'backend' }],
    });
    await waitForOutput(streams, 'Targets:');
    streams.input.write(' '); // toggle "web"
    streams.input.write(DOWN_ARROW);
    streams.input.write(' '); // toggle "backend"
    streams.input.write('\r');

    expect(await answer).toStrictEqual(['web', 'backend']);
  });

  test('confirm resolves y / n keystrokes', async (t) => {
    t.after(afterEachHook);
    const yes = makeStreams({ tty: true });
    prompt.setPromptStreams(yes);
    const yesAnswer = prompt.confirm({ message: 'Ship it?', default: false });
    await waitForOutput(yes, 'Ship it?');
    yes.input.write('y\r');
    expect(await yesAnswer).toBe(true);

    const no = makeStreams({ tty: true });
    prompt.setPromptStreams(no);
    const noAnswer = prompt.confirm({ message: 'Ship it?', default: true });
    await waitForOutput(no, 'Ship it?');
    no.input.write('n\r');
    expect(await noAnswer).toBe(false);
  });

  test('confirm bare enter takes the default', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.confirm({ message: 'Proceed?', default: false });
    await waitForOutput(streams, 'Proceed?');
    streams.input.write('\r');

    expect(await answer).toBe(false);
  });

  test('sequential prompts on one stream pair all render and resolve', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const first = prompt.input({ message: 'First:' });
    await waitForOutput(streams, 'First:');
    streams.input.write('one\r');
    expect(await first).toBe('one');

    const second = prompt.input({ message: 'Second:' });
    await waitForOutput(streams, 'Second:');
    streams.input.write('two\r');
    expect(await second).toBe('two');

    const third = prompt.confirm({ message: 'Third?', default: false });
    await waitForOutput(streams, 'Third?');
    streams.input.write('y\r');
    expect(await third).toBe(true);
  });

  test('pressEnterToOpen: non-TTY prints the URL and returns false (no browser)', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: false });
    prompt.setPromptStreams(streams);

    const opened = await prompt.pressEnterToOpen('https://example.com/console', 'the console');
    expect(opened).toBe(false);
    expect(streams.getRendered().includes('https://example.com/console'), 'URL printed as the fallback').toBeTruthy();
    expect(!streams.getRendered().includes('Press Enter'), 'no prompt without a TTY').toBeTruthy();
  });

  test('pressEnterToOpen: interactive waits for Enter, then launches the browser', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const opened = [];
    const realOpen = prompt.openInBrowser;
    prompt.openInBrowser = (url) => { opened.push(url); return true; };

    try {
      const pending = prompt.pressEnterToOpen('https://example.com/console', 'the console');
      await waitForOutput(streams, 'Press Enter to open the console');
      streams.input.write('\r');
      expect(await pending).toBe(true);
      expect(opened, 'launch happens only after Enter').toStrictEqual(['https://example.com/console']);
    } finally {
      prompt.openInBrowser = realOpen;
    }
  });

  test('openCommand maps the current platform to its opener', (t) => {
    t.after(afterEachHook);
    const expected = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    expect(prompt.openCommand()).toBe(expected);
  });
});
