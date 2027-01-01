// The renderer module as the built main view loads it: ONE instance of a subclass of
// the client's base class, over the preload's bridge, and a load error in a window
// that has no preload. It reads what the fixture's view entry hands its window.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');

describe('the renderer instance in its built view', { skip: fixtureOnly() }, () => {
  inApp('boot', { view: 'main' }, ({ test, waitFor }) => {
    test('renderer exports ONE instance of a subclass of the client base, with omega.desktop the bridge, and the account\'s calls on omega.auth alone', async () => {
      const omega = await waitFor(() => window.__omegaInstance);
      const callsOf = (target) => ['getUser', 'signIn', 'signOut', 'getMainUser'].filter((name) => typeof target[name] === 'function');
      return {
        ownClass: omega instanceof omega.Omega,
        subclass: omega.Omega !== window.__omegaClient && omega instanceof window.__omegaClient,
        desktopIsBridge: omega.desktop === window.desktop,
        ownPageStore: omega.storage !== window.desktop.storage,
        authenticated: omega.auth.user.authenticated,
        document: typeof omega.auth.user.toJSON(),
        methods: ['enableFontAwesome', 'getWebsiteUrl', 'getVersion'].filter((name) => typeof omega[name] === 'function'),
        account: { onOmega: callsOf(omega), onAuth: callsOf(omega.auth) },
      };
    }, (value) => assert.deepStrictEqual(value, {
      ownClass: true,
      subclass: true,
      desktopIsBridge: true,
      ownPageStore: true,
      authenticated: false,
      document: 'object',
      methods: ['enableFontAwesome', 'getWebsiteUrl', 'getVersion'],
      account: { onOmega: [], onAuth: ['getUser', 'signIn', 'signOut'] },
    }));

    test('a window that has started writes a price in the brand\'s euros and finds a plan, both through omega.payment', async () => {
      const omega = await waitFor(() => window.__omegaInstance);
      await omega.ready;
      return { price: omega.payment.formatPrice(999), plan: omega.payment.product('pro').name };
    }, (value) => assert.deepStrictEqual(value, { price: '€9.99', plan: 'Pro' }));
  });

  // A view of its own: the case boots a second instance in the page.
  inApp('boot', { view: 'main' }, ({ test, waitFor }) => {
    test('an initialize override changes the keys it names, and the built ones beside them stay', async () => {
      const first = await waitFor(() => window.__omegaInstance?.shell && window.__omegaInstance);
      const omega = new first.Omega();
      await omega.initialize({ brand: { name: 'Probe' } });

      const { id, name, url } = omega.config.brand;
      return { id, name, url, builtName: window.OMEGA_BUILD_JSON.config.brand.name };
    }, (value) => assert.deepStrictEqual(value, {
      id: 'desktop-fixture',
      name: 'Probe',
      url: 'https://desktop-fixture.test',
      builtName: 'Desktop Fixture Consumer',
    }));
  });

  inApp('boot', ({ test, waitFor, appRoot, require }) => {
    // A window built without the framework's preload has no bridge: a programmer
    // error, loud at load.
    test('the view refuses to load in a window without the preload', async () => {
      const path = require('path');
      const { BrowserWindow } = require('electron');
      const win = new BrowserWindow({ show: false });
      const lines = [];
      win.webContents.on('console-message', ({ message }) => { lines.push(message); });
      try {
        await win.loadFile(path.join(appRoot, 'dist', 'views', 'main', 'index.html'));
        return await waitFor(() => lines.find((line) => line.startsWith('Uncaught ')), { timeout: 10000 });
      } finally {
        win.destroy();
      }
    }, (line) => assert.match(line, /window\.desktop is missing/));
  });
});
