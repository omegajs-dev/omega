// Boot-layer titlebar test: the main view of the app the run boots, as BUILT. Its
// page template draws the `.omega-titlebar` strip in place of the OS title bar,
// and desktop's own core stylesheet makes that strip drag the window, clear of
// the native controls, and hides it where the native frame draws a title bar.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('titlebar: the inset strip on the live main view (real bundle)', () => {
  inApp('boot', { view: 'main' }, ({ test, page }) => {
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
