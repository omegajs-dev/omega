/**
 * Fake-TTY stream harness for testing interactive prompts and flows.
 * Pairs with prompt.js's setPromptStreams seam: tests drive the REAL
 * inquirer prompts / flow keypress loops through PassThrough streams —
 * keystrokes go in, rendered output comes out, no mocks anywhere.
 *
 * Used by devkit's own prompt/flows tests and by consumers testing code
 * built on @omega.js/devkit/prompt (e.g. the manager's onboarding flows).
 */
const { PassThrough } = require('node:stream');
const { setTimeout: delay } = require('node:timers/promises');
const { setPromptStreams } = require('../prompt.js');
const { afterSettle } = require('./after-settle.js');

// Arrow-key escape codes for driving select/checkbox prompts
const DOWN_ARROW = '\x1B[B';
const UP_ARROW = '\x1B[A';

/**
 * A fake stream pair. `tty: true` marks the input as a TTY so the prompt
 * wrapper treats the session as interactive; output collects everything
 * rendered (read it back via getRendered()).
 */
function makeStreams({ tty }) {
  const input = new PassThrough();
  const output = new PassThrough();
  if (tty) {
    input.isTTY = true;
    output.isTTY = true;
  }
  // Inquirer pipes an internal stream into `output` and ends it when each
  // prompt completes; real TTY streams ignore end(), so the fake must too —
  // otherwise the second prompt on the same pair renders nothing.
  output.end = () => {};
  let rendered = '';
  output.on('data', (chunk) => { rendered += chunk.toString(); });
  return { input, output, getRendered: () => rendered };
}

/**
 * Poll until the collected output contains `text` (the prompt has rendered
 * and is listening); write keystrokes only after this resolves. The one
 * prompt-output waiter: a `timeoutMs` of 0 looks once and answers at once.
 */
async function waitForOutput(streams, text, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!streams.getRendered().includes(text)) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for output containing ${JSON.stringify(text)}. Got: ${JSON.stringify(streams.getRendered())}`);
    }
    await delay(10);
  }
}

/**
 * Route the prompts through a fresh stream pair, its TTY flag `isTTY`, for
 * one callback, and clear the seam after a returned promise settles, or a throw.
 * @param {boolean} isTTY - Whether the pair reads as a terminal
 * @param {function} fn - The callback, sync or async
 * @returns {*} What `fn` returns; a promise when it returns one
 */
function withStreams(isTTY, fn) {
  const input = new PassThrough();
  const output = new PassThrough();
  input.isTTY = isTTY;
  output.isTTY = isTTY;
  setPromptStreams({ input, output });
  return afterSettle(fn, () => setPromptStreams(null));
}

module.exports = { makeStreams, waitForOutput, withStreams, DOWN_ARROW, UP_ARROW };
