// Tests for src/prompt.js — the TTY-safe wrapper around @inquirer/prompts.
//
// Interactive tests drive the REAL inquirer prompts through fake streams
// (setPromptStreams + the src/test/prompt-streams harness): keystrokes go
// in, rendered output comes out. waitForOutput() guarantees a prompt has
// rendered (and is listening) before keystrokes are written. The browser a
// prompt opens is devkit's one opener, replaced or left with no program.

const assert = require('node:assert/strict');
const { describe, test, ownEnv, mkTmp } = require('@omega.js/devkit/test');
const prompt = require('../../src/prompt');
const opener = require('../../src/open');
const { makeStreams, waitForOutput, DOWN_ARROW } = require('../../src/test/prompt-streams');

// An address no browser could load, should one start after all.
const NO_PAGE = 'https://console.example.invalid/?project=a&tab=b';

const afterEachHook = () => {
  prompt.setPromptStreams(null);
};

describe('prompt', () => {
  // === Non-interactive (no TTY) ===
  test('isInteractive is false for non-TTY streams', (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: false });
    prompt.setPromptStreams(streams);
    assert.strictEqual(prompt.isInteractive(), false);
  });

  test('OMEGA_NON_INTERACTIVE=1 forces isInteractive false even on TTY streams', (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: true }));
    assert.strictEqual(prompt.isInteractive(), true, 'TTY baseline');
    assert.strictEqual(prompt.isInteractive({ env: ownEnv({ OMEGA_NON_INTERACTIVE: '1' }) }), false);
    assert.strictEqual(prompt.isInteractive(), true, 'a call with no env of its own still reads the process');
  });

  test('a confirm handed an env with OMEGA_NON_INTERACTIVE=1 answers its default on a TTY and opens no prompt', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    assert.strictEqual(await prompt.confirm({ message: 'Done?', default: false, env: ownEnv({ OMEGA_NON_INTERACTIVE: '1', OMEGA_YES: undefined }) }), false);
    assert.strictEqual(streams.getRendered().includes('Done?'), false, 'no prompt was rendered');
  });

  test('input throws without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await assert.rejects((async () => prompt.input({ message: 'Name:' }))(), { message: /Interactive prompt blocked: no TTY available/ });
  });

  test('select throws without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await assert.rejects((async () => prompt.select({ message: 'Pick:', choices: [{ value: 'a' }] }))(), { message: /Interactive prompt blocked/ });
  });

  test('checkbox throws without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await assert.rejects((async () => prompt.checkbox({ message: 'Pick:', choices: [{ value: 'a' }] }))(), { message: /Interactive prompt blocked/ });
  });

  test('confirm auto-returns its default without a TTY', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    const env = ownEnv(['OMEGA_YES']);
    assert.strictEqual(await prompt.confirm({ message: 'Done?', default: false, env }), false);
    assert.strictEqual(await prompt.confirm({ message: 'Done?', default: true, env }), true);
    assert.strictEqual(await prompt.confirm({ message: 'Done?', env }), true);
  });

  test('required confirm is refused without a TTY, naming the question and --yes', async (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: false }));
    await assert.rejects(
      (async () => prompt.confirm({ message: 'Delete everything?', required: true, env: ownEnv(['OMEGA_YES']) }))(),
      { message: 'No terminal to answer "Delete everything?": pass --yes to approve it.', refusal: true },
    );
  });

  // === OMEGA_YES=1, what --yes sets on the run ===
  test('under OMEGA_YES=1 a confirm answers true and prints nothing, on a TTY and without one, required or not', async (t) => {
    t.after(afterEachHook);
    for (const tty of [true, false]) {
      for (const required of [true, false]) {
        const streams = makeStreams({ tty });
        prompt.setPromptStreams(streams);
        assert.strictEqual(await prompt.confirm({ message: 'Go?', default: false, required, env: ownEnv({ OMEGA_YES: '1' }) }), true, `tty ${tty}, required ${required}`);
        assert.strictEqual(streams.getRendered(), '');
      }
    }
  });

  test('under OMEGA_YES=1 a select that names its yes choice answers it and prints nothing', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    assert.strictEqual(await prompt.select({ message: 'Set up?', choices: [{ value: 'skip' }, { value: 'now' }], yes: 'now', env: ownEnv({ OMEGA_YES: '1' }) }), 'now');
    assert.strictEqual(streams.getRendered(), '');
  });

  test('under OMEGA_YES=1 a doneByHand confirm, a text input and a select with no yes choice are still asked', async (t) => {
    t.after(afterEachHook);
    const env = ownEnv({ OMEGA_YES: '1' });
    const asks = [
      ['Done by hand?', 'n\r', false, () => prompt.confirm({ message: 'Done by hand?', default: true, doneByHand: true, env })],
      ['Name:', 'acme\r', 'acme', () => prompt.input({ message: 'Name:', env })],
      ['Zone:', `${DOWN_ARROW}\r`, 'second', () => prompt.select({ message: 'Zone:', choices: [{ value: 'first' }, { value: 'second' }], env })],
    ];
    for (const [message, keys, expected, ask] of asks) {
      const streams = makeStreams({ tty: true });
      prompt.setPromptStreams(streams);
      const answer = ask();
      await waitForOutput(streams, message);
      streams.input.write(keys);
      assert.strictEqual(await answer, expected, message);
    }
  });

  test('setPromptStreams(null) restores process stdio (non-TTY under the test runner)', (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: true }));
    assert.strictEqual(prompt.isInteractive(), true);
    prompt.setPromptStreams(null);
    assert.strictEqual(prompt.isInteractive(), false);
  });

  // === Interactive (TTY streams, real inquirer) ===
  test('isInteractive is true for TTY streams', (t) => {
    t.after(afterEachHook);
    prompt.setPromptStreams(makeStreams({ tty: true }));
    assert.strictEqual(prompt.isInteractive(), true);
  });

  test('input resolves typed text', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.input({ message: 'Brand id:' });
    await waitForOutput(streams, 'Brand id:');
    streams.input.write('acme\r');

    assert.strictEqual(await answer, 'acme');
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

    assert.strictEqual(await answer, 'good');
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

    assert.strictEqual(await answer, 'second');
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

    assert.deepStrictEqual(await answer, ['web', 'backend']);
  });

  test('confirm resolves y / n keystrokes', async (t) => {
    t.after(afterEachHook);
    const yes = makeStreams({ tty: true });
    prompt.setPromptStreams(yes);
    const yesAnswer = prompt.confirm({ message: 'Ship it?', default: false, env: ownEnv(['OMEGA_YES']) });
    await waitForOutput(yes, 'Ship it?');
    yes.input.write('y\r');
    assert.strictEqual(await yesAnswer, true);

    const no = makeStreams({ tty: true });
    prompt.setPromptStreams(no);
    const noAnswer = prompt.confirm({ message: 'Ship it?', default: true, env: ownEnv(['OMEGA_YES']) });
    await waitForOutput(no, 'Ship it?');
    no.input.write('n\r');
    assert.strictEqual(await noAnswer, false);
  });

  test('confirm bare enter takes the default', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const answer = prompt.confirm({ message: 'Proceed?', default: false, env: ownEnv(['OMEGA_YES']) });
    await waitForOutput(streams, 'Proceed?');
    streams.input.write('\r');

    assert.strictEqual(await answer, false);
  });

  test('sequential prompts on one stream pair all render and resolve', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const first = prompt.input({ message: 'First:' });
    await waitForOutput(streams, 'First:');
    streams.input.write('one\r');
    assert.strictEqual(await first, 'one');

    const second = prompt.input({ message: 'Second:' });
    await waitForOutput(streams, 'Second:');
    streams.input.write('two\r');
    assert.strictEqual(await second, 'two');

    const third = prompt.confirm({ message: 'Third?', default: false, env: ownEnv(['OMEGA_YES']) });
    await waitForOutput(streams, 'Third?');
    streams.input.write('y\r');
    assert.strictEqual(await third, true);
  });

  test('pressEnterToOpen: non-TTY prints the URL and returns false (no browser)', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: false });
    prompt.setPromptStreams(streams);

    const opened = await prompt.pressEnterToOpen('https://example.com/console', 'the console');
    assert.strictEqual(opened, false);
    assert.ok(streams.getRendered().includes('https://example.com/console'), 'URL printed as the fallback');
    assert.ok(!streams.getRendered().includes('Press Enter'), 'no prompt without a TTY');
  });

  test('pressEnterToOpen: interactive waits for Enter, then launches the browser', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });

    const pending = prompt.pressEnterToOpen('https://example.com/console', 'the console');
    await waitForOutput(streams, 'Press Enter to open the console');
    streams.input.write('\r');
    assert.strictEqual(await pending, true);
    assert.deepStrictEqual(opened, ['https://example.com/console'], 'launch happens only after Enter');
  });

  test('pressEnterToOpen: with no opener on the PATH, Enter goes on and prints the address', async (t) => {
    t.after(afterEachHook);
    const streams = makeStreams({ tty: true });
    prompt.setPromptStreams(streams);

    const pending = prompt.pressEnterToOpen(NO_PAGE, 'the console', { env: ownEnv({ PATH: mkTmp('devkit-no-opener-') }) });
    await waitForOutput(streams, 'Press Enter to open the console');
    const before = streams.getRendered().length;
    streams.input.write('\r');

    assert.strictEqual(await pending, false, 'no browser started, and the command goes on');
    assert.ok(streams.getRendered().slice(before).includes(NO_PAGE), 'the address is printed for the user to open');
  });

  test('openOrPrint: with no opener on the PATH, writes one line after its indent and answers false', async () => {
    const lines = [];

    const opened = await prompt.openOrPrint(NO_PAGE, { env: ownEnv({ PATH: mkTmp('devkit-no-opener-') }), write: (line) => lines.push(line), indent: '  ' });

    assert.strictEqual(opened, false);
    assert.deepStrictEqual(lines, [`  (couldn't open it) open it yourself: ${NO_PAGE}`]);
  });
});
