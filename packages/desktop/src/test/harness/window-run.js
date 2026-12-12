/**
 * Run one in-app payload (devkit's `appPayload`) in a window's page, handed the
 * helpers its spec names (devkit's handed.js): the harness page of the `renderer` layer and
 * a built view of a `boot` suite alike. The page queues each event line; one round
 * trip reads the queue and the end together, so no line pushed between two reads is lost.
 */

const { handedText } = require('@omega.js/devkit/test/handed');

// How often the page's queued lines are collected.
const POLL_MS = 50;

/**
 * Start the payload in the page and write each event line it emits until it ends.
 * @param {object} contents - The window's webContents, its page loaded.
 * @param {{payload: string, helpers: Array<string>}} spec - The call's payload text and the helpers it is handed.
 * @param {(line: string) => void} writeLine - Takes each event line.
 * @returns {Promise<void>} Rejects when the page's run fails or its renderer is gone.
 */
async function runInWindow(contents, { payload, helpers }, writeLine) {
  let onGone;
  const gone = new Promise((resolve, reject) => {
    onGone = (_e, details) => reject(new Error(`the page's renderer is gone: ${details.reason}`));
  });
  contents.once('render-process-gone', onGone);
  // A call into a page whose renderer died never answers: each one races the death.
  const execute = (code) => Promise.race([contents.executeJavaScript(code), gone]);
  try {
    await execute(`(() => {
      window.__omegaTestLines = [];
      window.__omegaTestEnd = null;
      Promise.resolve()
        .then(() => (${payload})(${handedText(helpers)}, (line) => window.__omegaTestLines.push(line)))
        .then(() => { window.__omegaTestEnd = { error: null }; }, (e) => { window.__omegaTestEnd = { error: String((e && e.stack) || e) }; });
      return null;
    })()`);
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const { lines, end } = await execute('({ lines: window.__omegaTestLines.splice(0), end: window.__omegaTestEnd })');
      lines.forEach(writeLine);
      if (end && end.error) throw new Error(`the page's run failed: ${end.error}`);
      if (end) return;
    }
  } finally {
    contents.removeListener('render-process-gone', onGone);
  }
}

module.exports = { runInWindow };
