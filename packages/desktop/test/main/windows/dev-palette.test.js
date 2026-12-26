// The DEV panel on a window (lib/dev-palette.js): which windows have it, where its view lies, what a
// click beside it reaches, who it says is signed in, and a brand's own section in it. The app is the
// bundled fixture, built as a development run builds it (test/lib/_built-app.js), in a real Electron.
// A suite starts every app as a test run, which gives no window a panel, so a case puts it on a window
// of its own. No window takes the focus: a test run draws each one invisible. "Switch account" all the
// way through the website is the root's test/e2e/desktop-auth.serial.test.js.

const http = require('node:http');
const assert = require('node:assert/strict');
const { describe, before, after, inApp, needs, applyEnv } = require('@omega.js/desktop/test');
const { startFirebase } = require('../../../dist/vendor/devkit/test/firebase-emulator.js');
const { builtApp, bootBuiltApp } = require('../../lib/_built-app.js');

// A signed-in person reads their own record
const RULES = "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /users/{uid} { allow read: if request.auth.uid == uid; } } }";

const brandConfig = (cloud) => ({
  brand: { id: 'dev-palette', name: 'Dev Palette', url: 'https://dev-palette.test', contact: { email: 'support@dev-palette.test' } },
  cloud: { provider: 'firebase', ...cloud },
  targets: { api: { type: 'backend' }, desktop: { type: 'desktop', startup: { mode: 'normal' }, releases: { enabled: false } } },
});

// The brand's own file: one section, whose button tells the app.
const BRAND_SECTION = `
import omega from '@omega.js/desktop/renderer';
import { registerDevSection } from '__main_assets__/js/core/dev-sections.js';

registerDevSection('brand-tools', {
  title: 'Brand tools',
  buildNode(doc) {
    const button = doc.createElement('button');
    button.textContent = 'Tell the app';
    button.addEventListener('click', () => omega.desktop.ipc.invoke('fixture:from-the-panel', { said: 'hello' }));
    return button;
  },
});
`;

/** An open panel fills the right side of its window, from the top to the bottom, in a view no wider than it. */
function assertFills({ window, view, panel }) {
  assert.deepStrictEqual({ right: view.x + view.width, top: view.y, height: view.height }, { right: window.width, top: 0, height: window.height });
  assert.deepStrictEqual(Object.fromEntries(Object.entries(panel).map(([side, at]) => [side, Math.round(at)])), {
    left: 0, top: 0, right: view.width, bottom: view.height,
  });
}

describe('dev palette: the panel on a window', { skip: needs('firebase', 'java') }, () => {
  let firebase = null;
  let backend = null;
  let ada = null;
  const asked = [];   // the path of every request the app sent its backend, which answers none

  before(async () => {
    firebase = await startFirebase({ projectId: 'demo-omega-desktop-dev-palette', prefix: 'omega-desktop-dev-palette-', rules: RULES });
    ada = await firebase.account({ doc: { subscription: { product: { id: 'premium' }, status: 'active' } } });
    backend = http.createServer(({ url }, response) => {
      asked.push(url);
      response.writeHead(404).end();
    });
    await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));

    applyEnv({ OMEGA_TEST_DEV_PALETTE: JSON.stringify(ada) });
    bootBuiltApp(await builtApp({
      ports: { ...firebase.ports, hosting: backend.address().port },
      files: {
        'config/omega.json5': JSON.stringify(brandConfig(firebase.config.cloud)),
        'src/integrations/dev-palette/index.js': BRAND_SECTION,
      },
    }));
  });
  after(async () => {
    backend?.closeAllConnections();
    backend?.close();
    await firebase?.stop();
  });

  // An app of its own: these make its main window again, each under another environment.
  inApp('boot', ({ test, omega, frameworkDistRoot, require }) => {
    // The views on the main window and on a second one, both made hidden while the app runs as `word`.
    async function viewsUnder(word) {
      const { paletteView } = require(require('path').join(frameworkDistRoot, '..', 'test', 'lib', '_palette-view.js'));
      const { viewsOf } = paletteView({ omega });
      const old = omega.windows.get('main');
      const gone = new Promise((resolve) => { old.once('closed', resolve); });
      omega.windows.close('main');
      await gone;

      // The one input every process of omega reads its environment from
      const running = process.env.OMEGA_ENVIRONMENT;
      process.env.OMEGA_ENVIRONMENT = word;
      try {
        const main = await omega.windows.create('main', { show: false, persistBounds: false });
        const second = await omega.windows.create('second', { view: 'main', show: false, persistBounds: false });
        const count = { main: viewsOf(main).length, second: viewsOf(second).length };
        second.destroy();
        return count;
      } finally {
        process.env.OMEGA_ENVIRONMENT = running;
      }
    }

    test('in development the main window has the panel, and a second window of the app has none', () => viewsUnder('development'), (value) => {
      assert.deepStrictEqual(value, { main: 1, second: 0 });
    });

    for (const word of ['testing', 'production']) {
      test(`in a ${word} run no window has the panel`, () => viewsUnder(word), (value) => {
        assert.deepStrictEqual(value, { main: 0, second: 0 });
      });
    }
  });

  inApp('boot', ({ test, before: inAppBefore, waitFor, omega, frameworkDistRoot, require }) => {
    // How far from the tab, in pixels, a click is beside it
    const BESIDE = 12;
    let palette = null;
    let clicksIn = null;
    let run = null;
    let withSignIn = null;
    let windows = 0;

    inAppBefore(() => {
      const helper = (name) => require(require('path').join(frameworkDistRoot, '..', 'test', 'lib', name));
      const { paletteView, ...page } = helper('_palette-view.js');
      palette = paletteView({ omega, waitFor });
      ({ clicksIn, run } = page);
      ({ withSignIn } = helper('_sign-in-app.js'));
    });

    // Run `fn` with a window of the case's own on the main view, and no panel yet.
    async function withWindow(fn) {
      windows += 1;
      const win = await omega.windows.create(`palette-${windows}`, { view: 'main', width: 900, height: 600, persistBounds: false });
      win.setContentSize(900, 600);
      try {
        return await fn(win);
      } finally {
        win.destroy();
      }
    }

    // The same with the panel on it.
    const withPanel = (fn) => withWindow(async (win) => {
      await palette.attach(win);
      return fn(win);
    });

    // The window, its view and the panel once they fit, or as they are when they never do.
    async function measured(win) {
      await waitFor(async () => {
        const { window, view, panel } = await palette.measure(win);
        return view.height === window.height && view.x + view.width === window.width && Math.round(panel.bottom) === window.height;
      }).catch(() => {});
      return palette.measure(win);
    }

    // Whether a click on the tab comes to reach it: the page draws itself in a new size of its view a moment later.
    const onTop = (win) => waitFor(() => palette.isTabOnTop(win)).catch(() => false);

    // A view the app lays over the whole window.
    async function cover(win) {
      const { WebContentsView } = require('electron');
      const [width, height] = win.getContentSize();
      const view = new WebContentsView();
      view.setBounds({ x: 0, y: 0, width, height });
      win.contentView.addChildView(view);
      await view.webContents.loadURL('data:text/html,<p>a view of the app</p>');
      return view;
    }

    test('the tab is on the right edge of the window, and a click beside it reaches the app', () => withPanel(async (win) => {
      const [width, height] = win.getContentSize();
      const tab = await palette.tab(win);
      const clicks = await clicksIn(win.webContents);

      palette.clickAt(win, { x: Math.floor(tab.left) - BESIDE, y: tab.middle.y });
      palette.clickAt(win, { x: width - 2, y: Math.floor(tab.top) - BESIDE });
      palette.clickAt(win, { x: width - 2, y: Math.ceil(tab.top + tab.height) + BESIDE });

      await waitFor(async () => (await clicks()) === 3).catch(() => {});
      return { right: Math.round(tab.left + tab.width), width, inside: tab.top >= 0 && tab.top + tab.height <= height, heard: await clicks() };
    }), ({ right, width, inside, heard }) => {
      assert.strictEqual(right, width);
      assert.strictEqual(inside, true);
      assert.strictEqual(heard, 3, 'a click left of the tab, one above it and one below it');
    });

    test('a click on the tab opens the panel as high as the window, and it stays so when the window changes size', () => withPanel(async (win) => {
      await palette.open(win);
      const opened = await measured(win);
      win.setContentSize(1000, 700);
      const larger = await measured(win);
      win.setContentSize(700, 500);
      return { opened, larger, smaller: await measured(win) };
    }), ({ opened, larger, smaller }) => {
      assert.deepStrictEqual([opened, larger, smaller].map(({ window }) => window), [{ width: 900, height: 600 }, { width: 1000, height: 700 }, { width: 700, height: 500 }]);
      [opened, larger, smaller].forEach(assertFills);
    });

    for (const [how, close] of [['the cross', 'pressCross'], ['Escape', 'pressEscape'], ['a new load of the panel\'s page', 'reload']]) {
      test(`${how} closes the panel, and only the tab is left`, () => withPanel(async (win) => {
        const place = () => palette.viewOf(win).getBounds();
        const closed = place();
        await palette.open(win);
        const opened = place();

        await palette[close](win);

        await waitFor(() => JSON.stringify(place()) === JSON.stringify(closed)).catch(() => {});
        return { closed, opened, after: place(), isTabOnTop: await onTop(win) };
      }), ({ closed, opened, after, isTabOnTop }) => {
        assert.notDeepStrictEqual(opened, closed);
        assert.deepStrictEqual(after, closed);
        assert.strictEqual(isTabOnTop, true);
      });
    }

    test('a view the app lays over the whole window, before the panel, after it or raised again, leaves the tab on top', () => withWindow(async (win) => {
      const first = await cover(win);
      await palette.attach(win);
      const over = { first: await onTop(win) };
      const second = await cover(win);
      over.second = await onTop(win);
      win.contentView.addChildView(first);
      over.raised = await onTop(win);

      // And the click it takes opens the panel, over them all
      await palette.open(win);
      over.opened = palette.viewsOf(win).at(-1) === palette.viewOf(win);
      [first, second].forEach((view) => view.webContents.close());
      return over;
    }), (value) => assert.deepStrictEqual(value, { first: true, second: true, raised: true, opened: true }));

    test('the panel\'s message from another page is refused and opens nothing', () => withPanel(async (win) => {
      const place = () => palette.viewOf(win).getBounds();
      const closed = place();

      const answer = await run(win.webContents, () => (
        window.desktop.ipc.invoke('desktop:dev-palette:open', { open: true }).then(() => 'taken', () => 'refused')
      ));

      return { closed, answer, after: place() };
    }), ({ closed, answer, after: place }) => {
      assert.strictEqual(answer, 'refused');
      assert.deepStrictEqual(place, closed);
    });

    // The browser it opens is stood in, so none opens on the developer's screen.
    test('"Switch account" opens the local website\'s sign-in page, and the app asks its backend for no account and no token', () => withPanel((win) => withSignIn({ omega, waitFor }, async ({ site, opened, signedIn }) => {
      await palette.open(win);
      await palette.press(win, 'Switch account');
      await waitFor(() => opened.length > 0).catch(() => {});
      return { site, opened: opened.map((address) => address.split('?')[0]), signedIn: signedIn() };
    })), ({ site, opened, signedIn }) => {
      assert.deepStrictEqual(opened, [`${site}/signin`]);
      assert.deepStrictEqual(signedIn, []);
      assert.deepStrictEqual(asked.filter((url) => /^\/omega\/(user\/token|test\/)/.test(url)), []);
    });

    test('the panel says who the app signed in and on which plan, and "Signed out" once the app has signed out', () => withPanel(async (win) => {
      const { uid, email } = JSON.parse(process.env.OMEGA_TEST_DEV_PALETTE);
      // What the Auth emulator takes for a custom token of the person
      await omega.auth.signInWithCustomToken(JSON.stringify({ uid }));
      const signedIn = await palette.whoIs(win, `${email} · premium`);
      await omega.auth.signOut();
      return [signedIn, await palette.whoIs(win, 'Signed out')];
    }), (lines) => assert.deepStrictEqual(lines, [`${ada.email} · premium`, 'Signed out']));

    test('the section of a brand\'s own file is in the panel, and its button reaches the app', () => withPanel(async (win) => {
      const heard = [];
      omega.ipc.handle('fixture:from-the-panel', (payload) => { heard.push(payload); });
      try {
        await palette.open(win);
        await palette.press(win, 'Tell the app');
        await waitFor(() => heard.length > 0);
        return heard;
      } finally {
        omega.ipc.unhandle('fixture:from-the-panel');
      }
    }), (value) => assert.deepStrictEqual(value, [{ said: 'hello' }]));
  });
});
