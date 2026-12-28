// A window with a form (lib/window-manager.js): what a person is asked when they leave one they typed
// in, and what comes of each answer. The form is a real one of the form manager's, on a page of an app
// that stands outside this repo and declares no client of its own (test/lib/_built-app.js), in a real
// Electron. The answer comes from the case, since nobody sits at the system's box. No window shows: a
// test run draws each one invisible, and the case alone tells the app that a person could answer.

const assert = require('node:assert/strict');
const { describe, before, inApp } = require('@omega.js/desktop/test');
const { builtApp, bootBuiltApp } = require('../../lib/_built-app.js');

const FORM_VIEW = {
  'src/views/form/index.html': '<form id="form"><input name="title"><button type="submit">Save</button></form>\n',
  'src/assets/js/components/form/index.js': `
import omega from '@omega.js/desktop/renderer';
import { FormManager } from '@omega.js/client/modules/form-manager.js';

omega.initialize().then(() => {
  window.sent = [];
  window.form = new FormManager(omega, '#form');
  window.form.on('submit', ({ data }) => { window.sent.push(data); });
});
`,
};

// The one box, as the person sees it: "Stay" is what Enter and Escape give.
const QUESTION = {
  message: 'Leave without saving?',
  detail: 'What you typed in this window is not saved.',
  buttons: ['Stay', 'Leave'],
  enter: 'Stay',
  escape: 'Stay',
};

describe('window-manager: a window with a form somebody typed in', () => {
  before(async () => { bootBuiltApp(await builtApp({ files: FORM_VIEW })); });

  inApp('boot', ({ test, before: inAppBefore, waitFor, omega, frameworkDistRoot, require }) => {
    let electron = null;
    let heldQuit = null;
    let windows = 0;

    inAppBefore(() => {
      electron = require('electron');
      ({ heldQuit } = require(require('path').join(frameworkDistRoot, '..', 'test', 'lib', '_held-quit.js')));
    });

    // Run a function in the window's page, as the act of a person there
    const run = (win, fn) => win.webContents.executeJavaScript(`(${fn})()`, true);
    const isReady = (win) => waitFor(() => run(win, () => window.form?.state === 'ready'), { timeout: 15000 });
    const textIn = (win) => run(win, () => document.querySelector('[name="title"]').value);

    /**
     * Run `fn` with a window on the form, made as `create()` makes any, and gone after it. One named
     * `main` takes the place of the app's own.
     */
    async function withForm(fn, name = `form-${windows += 1}`) {
      const closeNow = () => omega.windows.get(name)?.destroy();
      closeNow();
      const win = await omega.windows.create(name, { view: 'form', persistBounds: false });
      try {
        await isReady(win);
        return await fn(win);
      } finally {
        closeNow();
      }
    }

    /** What a person finds typed in each window once they all stand still after a quit, null for one that is gone. */
    async function textsAfter(names) {
      const isThere = (name) => omega.windows.get(name) !== null;
      // A window that said yes closes a moment after the box, and one that is made again comes after that
      await waitFor(() => !names.every(isThere), { timeout: 750, interval: 50 }).catch(() => {});
      await waitFor(() => names.every(isThere)).catch(() => {});
      return Promise.all(names.map(async (name) => {
        const win = omega.windows.get(name);
        if (win === null) return null;
        await isReady(win);
        return textIn(win);
      }));
    }

    async function typeIn(win) {
      await run(win, () => document.querySelector('[name="title"]').focus());
      await win.webContents.insertText('Draft');
      await waitFor(() => run(win, () => window.form.isDirty()));
    }

    /** Send the form, and answer what its handler got once the form is open again. */
    async function send(win) {
      await run(win, () => document.querySelector('button').click());
      const sent = await waitFor(() => run(win, () => window.sent.length > 0 && window.sent));
      await isReady(win);
      return sent;
    }

    /**
     * Run `fn` as in an app whose windows a person sees, who answers each box.
     * @param {string|((nth: number) => string)} answer - The button they press, or what gives it for each box, the first 0.
     * @param {(asked: object[]) => Promise<*>} fn - Handed every box so far, as the person saw it.
     */
    async function answering(answer, fn) {
      const { dialog } = electron;
      const { showMessageBoxSync } = dialog;
      const asked = [];
      dialog.showMessageBoxSync = (...args) => {
        const { message, detail, buttons, defaultId, cancelId } = args.at(-1);
        const picked = typeof answer === 'function' ? answer(asked.length) : answer;
        asked.push({ message, detail, buttons, enter: buttons[defaultId], escape: buttons[cancelId] });
        // Nothing is left to ask, and a window that comes back is drawn out of the developer's sight again
        if (picked === 'Stay') delete process.env.OMEGA_TEST_SHOW;
        return buttons.indexOf(picked);
      };
      process.env.OMEGA_TEST_SHOW = '1';
      try {
        return await fn(asked);
      } finally {
        delete process.env.OMEGA_TEST_SHOW;
        dialog.showMessageBoxSync = showMessageBoxSync;
      }
    }

    test('its handler gets the fields when it is sent', () => withForm(async (win) => {
      await typeIn(win);
      return send(win);
    }), (sent) => assert.deepStrictEqual(sent, [{ title: 'Draft' }]));

    test('on "Stay" the window stays, with what was typed in it', () => withForm(async (win) => {
      await typeIn(win);
      return answering('Stay', async (asked) => {
        win.close();
        await waitFor(() => asked.length > 0);
        return { asked, text: await textIn(win) };
      });
    }), ({ asked, text }) => {
      assert.deepStrictEqual(asked, [QUESTION]);
      assert.strictEqual(text, 'Draft');
    });

    test('on "Leave" the window closes, asked once', () => withForm(async (win) => {
      await typeIn(win);
      return answering('Leave', async (asked) => {
        win.close();
        await waitFor(() => win.isDestroyed());
        return asked.length;
      });
    }), (asked) => assert.strictEqual(asked, 1));

    test('one nobody touched asks nothing, and its window closes', () => withForm((win) => answering('Stay', async (asked) => {
      win.close();
      await waitFor(() => win.isDestroyed());
      return asked;
    })), (asked) => assert.deepStrictEqual(asked, []));

    test('one that was sent asks nothing, and its window closes', () => withForm(async (win) => {
      await typeIn(win);
      await send(win);
      return answering('Stay', async (asked) => {
        win.close();
        await waitFor(() => win.isDestroyed());
        return asked;
      });
    }), (asked) => assert.deepStrictEqual(asked, []));

    test('in a test run that keeps its windows out of sight nothing is asked, and the window closes', () => withForm(async (win) => {
      await typeIn(win);
      return answering('Stay', async (asked) => {
        delete process.env.OMEGA_TEST_SHOW;
        win.close();
        await waitFor(() => win.isDestroyed());
        return asked;
      });
    }), (asked) => assert.deepStrictEqual(asked, []));

    test('a quit asks once, and on "Leave" the app quits', () => withForm(async (win) => {
      await typeIn(win);
      return answering('Leave', (asked) => heldQuit(omega, () => omega.quit(), async (ends) => {
        await waitFor(() => ends.length > 0);
        return asked.length;
      }));
    }), (asked) => assert.strictEqual(asked, 1));

    test('a forced quit asks nothing, and the app quits', () => withForm(async (win) => {
      await typeIn(win);
      return answering('Stay', (asked) => heldQuit(omega, () => omega.quit({ force: true }), async (ends) => {
        await waitFor(() => ends.length > 0);
        return asked;
      }));
    }), (asked) => assert.deepStrictEqual(asked, []));

    for (const [road, relaunch] of Object.entries({
      'omega.relaunch()': () => omega.relaunch(),
      'the menu\'s Relaunch': () => omega.menu.find('main/relaunch').click(),
    })) {
      test(`${road} asks once, and on "Leave" the app is started again, once`, () => withForm(async (win) => {
        await typeIn(win);
        return answering('Leave', (asked) => heldQuit(omega, relaunch, async (ends, starts) => {
          await waitFor(() => ends.length > 0);
          return { asked: asked.length, starts: starts.length };
        }));
      }), (value) => assert.deepStrictEqual(value, { asked: 1, starts: 1 }));

      test(`${road} with nothing typed asks nothing, and the app is started again, once`, () => withForm(() => (
        answering('Stay', (asked) => heldQuit(omega, relaunch, async (ends, starts) => {
          await waitFor(() => ends.length > 0);
          return { asked: asked.length, starts: starts.length };
        }))
      )), (value) => assert.deepStrictEqual(value, { asked: 0, starts: 1 }));

      test(`${road} answered "Stay" is over: a later plain quit does not start the app again`, () => withForm(async (win) => {
        await typeIn(win);
        return answering('Stay', (asked) => heldQuit(omega, relaunch, async (ends, starts) => {
          await waitFor(() => asked.length > 0);
          return answering('Leave', async () => {
            omega.quit();
            await waitFor(() => ends.length > 0);
            return starts;
          });
        }));
      }), (starts) => assert.deepStrictEqual(starts, []));
    }

    test('on "Stay" a quit is called off: the app runs on, and the X of its main window hides it again', () => withForm(async (main) => {
      await waitFor(() => main.isVisible());
      await typeIn(main);
      return answering('Stay', (asked) => heldQuit(omega, () => omega.quit(), async (ends) => {
        await waitFor(() => asked.length > 0);
        main.close();
        await waitFor(() => !main.isVisible());
        return { asked: asked.length, ends, text: await textIn(main) };
      }));
    }, 'main'), (value) => assert.deepStrictEqual(value, { asked: 1, ends: [], text: 'Draft' }));

    test('a main window hidden by its X with a text in it is on screen when a quit asks about it', () => withForm(async (main) => {
      await waitFor(() => main.isVisible());
      await typeIn(main);
      main.close();
      await waitFor(() => !main.isVisible());
      // Without it the Dock icon would come up with the window and take the developer's keyboard
      if (process.platform === 'darwin') electron.app.setActivationPolicy('regular');

      let isSeen = null;
      const look = () => {
        isSeen = main.isVisible();
        return 'Stay';
      };
      return answering(look, (asked) => heldQuit(omega, () => omega.quit(), async () => {
        await waitFor(() => asked.length > 0);
        return { isSeen, text: await textIn(main) };
      }));
    }, 'main'), (value) => assert.deepStrictEqual(value, { isSeen: true, text: 'Draft' }));

    // The app's main window and a second one, both on the form
    const withTwo = (fn) => withForm((main) => withForm((second) => fn(main, second), 'second'), 'main');
    const BOTH = ['main', 'second'];

    test('"Stay" in the one window with a text keeps every other window too, and a later quit asks again', () => withTwo(async (main, second) => {
      await typeIn(second);
      return answering('Stay', (asked) => heldQuit(omega, () => omega.quit(), async (ends) => {
        await waitFor(() => asked.length > 0);
        const texts = await textsAfter(BOTH);
        const again = await answering('Leave', async (later) => {
          omega.quit();
          await waitFor(() => ends.length > 0);
          return later.length;
        });
        return { asked: asked.length, texts, again };
      }));
    }), (value) => assert.deepStrictEqual(value, { asked: 1, texts: ['', 'Draft'], again: 1 }));

    test('of two windows with a text, "Stay" in the first box is the last word: no second box, both windows and both texts', () => withTwo(async (main, second) => {
      await typeIn(main);
      await typeIn(second);
      return answering('Stay', (asked) => heldQuit(omega, () => omega.quit(), async (ends) => {
        await waitFor(() => asked.length > 0);
        return { texts: await textsAfter(BOTH), asked: asked.length, ends };
      }));
    }), (value) => assert.deepStrictEqual(value, { texts: ['Draft', 'Draft'], asked: 1, ends: [] }));

    test('of two windows with a text, "Leave" in the first box and "Stay" in the second leaves both windows and both texts there', () => withTwo(async (main, second) => {
      await typeIn(main);
      await typeIn(second);
      return answering((nth) => (nth === 0 ? 'Leave' : 'Stay'), (asked) => heldQuit(omega, () => omega.quit(), async (ends) => {
        await waitFor(() => asked.length > 1);
        return { texts: await textsAfter(BOTH), asked: asked.length, ends };
      }));
    }), (value) => assert.deepStrictEqual(value, { texts: ['Draft', 'Draft'], asked: 2, ends: [] }));
  });
});
