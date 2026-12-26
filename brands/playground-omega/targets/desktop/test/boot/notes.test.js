/**
 * Boot-layer test: the notes feature in this project's REAL built bundle.
 *
 * test/main/notes-ipc.test.js proves src/lib/notes.js on the harness instance;
 * this proves src/main.js wired it, the three integrations carry their notes
 * items, and each crosses to the real main-window renderer and back over IPC.
 * The boot profile is signed out, so no step reaches the API.
 *
 * NOTE: the frame is sent into the booted app's main process as text, so a case
 * closes over nothing from this module. It waits with the frame's `waitFor`,
 * which polls again when a page mid-load rejects `executeJavaScript`.
 */

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('notes: main, the integrations, and the main window (real bundle)', () => {
  inApp('boot', ({ test, waitFor, omega, projectRoot, appRoot, frameworkDistRoot, require }) => {
    test('notes:count answers over real IPC from the main window', async () => {
      // The page is ready once FormManager owns the composer: the renderer's
      // notes code has run by then
      const win = await waitFor(() => omega.windows.get('main'), { timeout: 15000 });
      await waitFor(() => win.webContents.executeJavaScript('document.querySelector(\'#notes-form[data-form-state="ready"]\') !== null'), { timeout: 15000 });

      return win.webContents.executeJavaScript('window.desktop.ipc.invoke("notes:count")');
    }, (value) => assert.deepStrictEqual(value, { count: 0 }));

    test('a report from the renderer moves the app store, the tray label and the page\'s count', async () => {
      const win = omega.windows.get('main');
      const trayLabel = () => {
        const item = omega.tray.find('notes');
        return typeof item.label === 'function' ? item.label() : item.label;
      };

      const labelBefore = trayLabel();

      await win.webContents.executeJavaScript('window.desktop.ipc.send("notes:report", { count: 2 })');
      await waitFor(() => omega.storage.get('notes.count') === 2, { timeout: 15000 });

      const labelAfter = trayLabel();
      const pageShowsTwo = await waitFor(() => win.webContents.executeJavaScript('document.getElementById("notes-count").textContent === "2"'), { timeout: 15000 });

      omega.storage.delete('notes.count');
      const pageShowsZero = await waitFor(() => win.webContents.executeJavaScript('document.getElementById("notes-count").textContent === "0"'), { timeout: 15000 });

      return { labelBefore, labelAfter, pageShowsTwo, pageShowsZero };
    }, ({ labelBefore, labelAfter, pageShowsTwo, pageShowsZero }) => {
      assert.strictEqual(labelBefore, 'Notes: 0');
      assert.strictEqual(labelAfter, 'Notes: 2');
      assert.strictEqual(pageShowsTwo, true);
      assert.strictEqual(pageShowsZero, true);
    });

    test('the menu\'s Notes > New note focuses the main window\'s composer', async () => {
      const win = omega.windows.get('main');

      omega.menu.find('notes/new').click();

      return waitFor(() => win.webContents.executeJavaScript('document.activeElement && document.activeElement.id === "note-text"'), { timeout: 15000 });
    }, (value) => assert.strictEqual(value, true));

    test('the context menu offers "Save selection as note", and its click reaches the renderer', async () => {
      const win = omega.windows.get('main');

      // No selection, no item
      const plain = omega.contextMenu.buildItems({ selectionText: '', isEditable: false, editFlags: {} }, win.webContents);
      const offeredWithoutSelection = plain.some((item) => item.id === 'save-note');

      const items = omega.contextMenu.buildItems({ selectionText: 'from the boot test', isEditable: false, editFlags: {} }, win.webContents);
      const saveNote = items.find((item) => item.id === 'save-note');
      const offered = Boolean(saveNote);

      // Signed out, the renderer refuses before any request, and says so
      saveNote.click();
      const refused = await waitFor(() => win.webContents.executeJavaScript(
        '[...document.querySelectorAll(".alert-danger")].some((el) => el.textContent.includes("Sign in to save notes."))',
      ), { timeout: 15000 });

      return { offeredWithoutSelection, offered, refused };
    }, ({ offeredWithoutSelection, offered, refused }) => {
      assert.strictEqual(offeredWithoutSelection, false);
      assert.strictEqual(offered, true);
      assert.strictEqual(refused, true);
    });

    test('the notes panel\'s Sign in button starts main\'s sign-in over the sign-in channel', async () => {
      const win = omega.windows.get('main');

      // The one stub: the real one opens the user's browser
      const { signIn } = omega.auth;
      let starts = 0;
      omega.auth.signIn = async () => { starts++; return 'https://brand.test/signin'; };

      try {
        // Signed out, the prompt shows its button; a real click in the page
        // rides the renderer's `omega-signin` trigger to main
        const promptShown = await waitFor(() => win.webContents.executeJavaScript('!document.getElementById("notes-signed-out").hidden'), { timeout: 15000 });
        await win.webContents.executeJavaScript('document.querySelector("#notes-signed-out .omega-signin").click()');

        const started = await waitFor(() => starts === 1, { timeout: 15000 });
        return { promptShown, started };
      } finally {
        omega.auth.signIn = signIn;
      }
    }, ({ promptShown, started }) => {
      assert.strictEqual(promptShown, true);
      assert.strictEqual(started, true);
    });

    test('the page\'s Sign out link signs main out over the sign-out channel', async () => {
      const win = omega.windows.get('main');

      // Counted, then run for real: the profile is signed out, so main's
      // sign-out and its broadcast change nothing
      const signOut = omega.auth.signOut;
      let signOuts = 0;
      omega.auth.signOut = async () => { signOuts++; return signOut(); };

      try {
        // The client's `omega-signout` trigger asks confirm() first, a native
        // modal that would block the page, so the page answers yes; then a
        // real click in the page rides the trigger to main
        await win.webContents.executeJavaScript('window.confirm = () => true; document.querySelector("#notes-signed-in .omega-signout").click()');

        return await waitFor(() => signOuts === 1, { timeout: 15000 });
      } finally {
        omega.auth.signOut = signOut;
      }
    }, (value) => assert.strictEqual(value, true));

    test('the <brand.id>://notes deep link brings the main window back', async () => {
      const win = omega.windows.get('main');

      omega.windows.hide('main');
      const visibleWhenHidden = win.isVisible();

      omega.deepLink.dispatch(`${omega.config.brand.id}://notes`);

      const visibleAgain = await waitFor(() => win.isVisible(), { timeout: 15000 });
      return { visibleWhenHidden, visibleAgain };
    }, ({ visibleWhenHidden, visibleAgain }) => {
      assert.strictEqual(visibleWhenHidden, false);
      assert.strictEqual(visibleAgain, true);
    });

    // A second app of its own, closed until this launch: its data folder is a new one, so it
    // takes a lock of its own. It starts the way the system starts it at login, with no window
    // up, so a window that shows is the link's doing.
    test('<brand.id>://notes opens the closed app with its main window up', async () => {
      const { spawn } = require('child_process');
      const fs = require('fs');
      const path = require('path');
      const { electronArgs, appEnv } = require(path.join(frameworkDistRoot, 'test', 'runners', 'app-child.js'));
      const folder = fs.mkdtempSync(path.join(require('os').tmpdir(), 'playground-closed-app-'));
      // Loaded before the app's first line, it tells once a window is up. It looks, since a test run
      // brings one up without the focus, of which macOS tells no `show` event.
      const teller = path.join(folder, 'tell-up.js');
      fs.writeFileSync(teller, `require('electron').app.on('browser-window-created', (event, win) => {
        const look = setInterval(() => {
          if (!win.isVisible()) return;
          clearInterval(look);
          console.log('a window is up');
        }, 50);
      });\n`);

      const env = appEnv();
      ['OMEGA_TEST_BOOT', 'OMEGA_TEST_BOOT_HARNESS', 'OMEGA_TEST_BOOT_SPEC'].forEach((name) => { delete env[name]; });
      const closed = spawn(process.execPath, [
        '-r', teller, ...electronArgs(appRoot, { env, profile: path.join(folder, 'profile') }),
        '--omega-launched-at-login', `${omega.config.brand.id}://notes`,
      ], { cwd: projectRoot, env, stdio: ['ignore', 'pipe', 'ignore'] });
      const exited = new Promise((resolve) => { closed.once('exit', resolve); });
      let printed = '';
      closed.stdout.on('data', (chunk) => { printed += chunk; });

      try {
        return await waitFor(() => printed.includes('a window is up'), { timeout: 25000 });
      } finally {
        closed.kill('SIGKILL');
        await exited;
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }, (shown) => assert.strictEqual(shown, true));

    test('Preferences opens the settings window, and the setting it saves is the one the main window reads', async () => {
      const preferences = process.platform === 'darwin' ? 'main/preferences' : 'file/preferences';

      omega.menu.find(preferences).click();

      const settings = await waitFor(() => omega.windows.get('settings'), { timeout: 15000 });
      const toggle = 'document.getElementById("confirm-delete")';

      // On by default. The view ships it unchecked and the renderer checks it
      // in the same turn it attaches the change listener, so checked = ready.
      const onByDefault = await waitFor(() => settings.webContents.executeJavaScript(`${toggle}.checked`), { timeout: 15000 });

      // A real click turns it off and saves
      await settings.webContents.executeJavaScript(`${toggle}.click()`);
      const saved = await waitFor(() => settings.webContents.executeJavaScript('document.getElementById("confirm-delete-status").textContent === "Saved."'), { timeout: 15000 });

      // The page store is the window's localStorage under the client's one
      // key (_manager, @omega.js/client's modules/storage.js): the main
      // window, a separate page, reads the value the settings window wrote
      const main = omega.windows.get('main');
      const read = await main.webContents.executeJavaScript('JSON.parse(localStorage.getItem("_manager") || "{}").notes');

      omega.windows.close('settings');

      return { onByDefault, saved, confirmDelete: read.confirmDelete };
    }, ({ onByDefault, saved, confirmDelete }) => {
      assert.strictEqual(onByDefault, true);
      assert.strictEqual(saved, true);
      assert.strictEqual(confirmDelete, false);
    });
  });
});
