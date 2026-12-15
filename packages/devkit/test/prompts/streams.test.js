/**
 * `withStreams` routes the prompts through a fake pair for one callback, sync
 * or async, and clears the seam after it settles. `waitForOutput` with a `timeoutMs` of 0 looks at the rendered output once:
 * text already there resolves, and text missing rejects at once, naming what
 * was rendered, even when it arrives right after the look.
 */
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');

const { makeStreams, waitForOutput, withStreams } = require('../../src/test/prompt-streams.js');
const { getPromptStreams } = require('../../src/prompt.js');

// A stream pair whose output already holds <text>.
async function rendered(t, text) {
  const streams = makeStreams({ tty: true });
  streams.output.write(text);
  await t.waitFor(() => assert.ok(streams.getRendered().includes(text), `the stream never rendered ${text}`), { timeout: SPAWN_TIMEOUT });
  return streams;
}

describe('waitForOutput', () => {
  test('a timeout of 0 resolves when the text is already rendered', async (t) => {
    const streams = await rendered(t, 'Brand id:');

    await waitForOutput(streams, 'Brand id:', 0);
  });

  test('a timeout of 0 rejects at once when the text is missing, naming the rendered output', async (t) => {
    const streams = await rendered(t, 'Other prompt');

    const look = waitForOutput(streams, 'Brand id:', 0);
    streams.output.write('Brand id:');

    await assert.rejects(look, { message: 'Timed out waiting for output containing "Brand id:". Got: "Other prompt"' });
  });
});

describe('withStreams', () => {
  test('routes the prompts through a pair with the given TTY flag for the callback, then clears the seam', () => {
    const inside = withStreams(true, () => getPromptStreams());

    assert.strictEqual(inside.input.isTTY, true);
    assert.strictEqual(inside.output.isTTY, true);
    assert.notStrictEqual(inside.input, process.stdin);
    assert.strictEqual(getPromptStreams().input, process.stdin);
  });

  test('a throwing callback still clears the seam, and the error reaches the caller', () => {
    assert.throws(() => withStreams(false, () => {
      assert.strictEqual(getPromptStreams().input.isTTY, false);
      throw new Error('boom');
    }), { message: 'boom' });

    assert.strictEqual(getPromptStreams().input, process.stdin);
  });

  test('an async callback keeps the pair across an await, and the seam clears once it settles', async () => {
    const after = await withStreams(false, async () => {
      await setImmediate();
      return getPromptStreams();
    });

    assert.strictEqual(after.input.isTTY, false);
    assert.notStrictEqual(after.input, process.stdin);
    assert.strictEqual(getPromptStreams().input, process.stdin);
  });

  test('an async callback that rejects still clears the seam, and the rejection reaches the caller', async () => {
    await assert.rejects(withStreams(true, async () => {
      await setImmediate();
      throw new Error('boom');
    }), { message: 'boom' });

    assert.strictEqual(getPromptStreams().input, process.stdin);
  });
});
