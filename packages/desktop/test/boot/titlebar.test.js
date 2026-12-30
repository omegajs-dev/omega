// Boot-layer titlebar test: the main view of the app the run boots, as BUILT. Its
// page template draws the `.omega-titlebar` strip in place of the OS title bar,
// and desktop's own core stylesheet makes that strip drag the window, clear of
// the native controls, and hides it where a native frame draws a title bar.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');

describe('titlebar: the inset strip on the live main view (real bundle)', () => {
  inApp('boot', { view: 'main' }, ({ test, page }) => {
    test('a window with no titleBar is stamped inset', () => {
      return page.document.documentElement.getAttribute('data-title-bar');
    }, (mode) => assert.strictEqual(mode, 'inset'));

    test('the strip\'s drag child drags the window', () => {
      const drag = page.document.querySelector('.omega-titlebar__drag');
      return drag && page.getComputedStyle(drag).getPropertyValue('-webkit-app-region');
    }, (region) => assert.strictEqual(region, 'drag'));

    test('the strip clears the native controls on the Mac and on Windows, and is hidden on Linux', () => {
      const style = page.getComputedStyle(page.document.querySelector('.omega-titlebar'));
      return { paddingLeft: style.paddingLeft, paddingRight: style.paddingRight, display: style.display };
    }, ({ paddingLeft, paddingRight, display }) => {
      if (process.platform === 'darwin') {
        assert.ok(parseFloat(paddingLeft) > 0, `left padding ${paddingLeft}`);
      } else if (process.platform === 'win32') {
        assert.ok(parseFloat(paddingRight) > 0, `right padding ${paddingRight}`);
      } else {
        assert.strictEqual(display, 'none');
      }
    });
  });
});

// The fixture's view hands its window the renderer's omega
describe('titlebar: omega\'s own notice over the strip', { skip: fixtureOnly() }, () => {
  inApp('boot', { view: 'main' }, ({ test, page, waitFor }) => {
    test('a click on its close button does not drag the window', async () => {
      const omega = await waitFor(() => page.__omegaInstance);
      const $notice = omega.utilities.showNotification('Over the strip', { timeout: 0 });
      const region = page.getComputedStyle($notice).getPropertyValue('-webkit-app-region');
      $notice.remove();
      return region;
    }, (region) => assert.strictEqual(region, 'no-drag'));
  });
});

describe('titlebar: a native window on the live main view (real bundle)', () => {
  inApp('boot', ({ test, omega, waitFor }) => {
    test('a native window is stamped native and draws no strip, on every platform', async () => {
      const win = await omega.windows.create('titlebar-native', { view: 'main', titleBar: 'native', show: false, persistBounds: false });
      try {
        const read = (source) => win.webContents.executeJavaScript(source);
        await waitFor(() => read("document.readyState === 'complete' && Boolean(document.querySelector('.omega-titlebar'))"));
        return await read(`({
          mode: document.documentElement.getAttribute('data-title-bar'),
          display: getComputedStyle(document.querySelector('.omega-titlebar')).display,
        })`);
      } finally {
        win.destroy();
      }
    }, (value) => assert.deepStrictEqual(value, { mode: 'native', display: 'none' }));
  });
});
