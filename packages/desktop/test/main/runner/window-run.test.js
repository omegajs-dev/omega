// runInWindow reads a page's queued event lines and its end in one round trip,
// so a last line and the end landing between two polls still reach the writer.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { runInWindow } = require('../../../dist/test/harness/window-run.js');

describe('runInWindow: a payload run in a window (main)', () => {
  inApp('main', ({ test }) => {
    test('the last line and the end, landing between two polls, still reach the writer', async () => {
      const { BrowserWindow } = require('electron');
      const win = new BrowserWindow({ show: false });
      try {
        await win.loadURL('about:blank');
        // The first line lands at once; the last line and the end land together, polls later.
        const payload = `(function (handed, emit) {
          emit('first');
          return new Promise((resolve) => setTimeout(() => { emit('last'); resolve(); }, 120));
        })`;
        const lines = [];
        await runInWindow(win.webContents, { payload, helpers: [] }, (line) => lines.push(line));
        return lines;
      } finally {
        win.destroy();
      }
    }, (lines) => assert.deepEqual(lines, ['first', 'last']));
  });
});
