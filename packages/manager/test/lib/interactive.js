/**
 * Interactive-prompt test harness: routes @omega.js/devkit/prompt through
 * fake TTY streams so tests drive the REAL inquirer prompts with keystrokes
 * (no mocks; the devkit module treats an isTTY input stream as interactive).
 *
 * Usage: `const tty = openTtyPrompt();`, start the handler, then
 * `await tty.answer('Radar rules added', 'y\r')` (wait for render, type),
 * await the handler, and `tty.close()` in a finally (restores process stdio).
 * Text shown but not prompted at is waited for with devkit's
 * `waitForOutput(tty.streams, text, timeoutMs)`.
 */
const { setPromptStreams } = require('@omega.js/devkit/prompt');
const { makeStreams, waitForOutput } = require('@omega.js/devkit/test/prompt-streams');

function openTtyPrompt() {
  const streams = makeStreams({ tty: true });
  setPromptStreams(streams);

  return {
    streams,

    /**
     * Wait until `match` has rendered, then type `keys` (include '\r' to
     * submit). Rendered output accumulates, so sequential prompts are
     * answered by matching each prompt's unique text in order.
     */
    async answer(match, keys, timeoutMs = 2000) {
      await waitForOutput(streams, match, timeoutMs);
      streams.input.write(keys);
    },

    /** Restore prompts to process stdio. */
    close() {
      setPromptStreams(null);
    },
  };
}

module.exports = { openTtyPrompt };
