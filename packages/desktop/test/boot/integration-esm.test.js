// Boot-layer self-test: the fixture consumer's three integrations under
// src/integrations/ are ES modules (`export default`, an `import`, and
// `import.meta.dirname`), loaded by the real app through `require()`.

// Each one's default export adds an item named for its folder, so finding the item
// proves the file loaded and its default export ran. The frame is sent into the
// booted main process as text: no closures.

const assert = require('node:assert/strict');
const { describe, inApp, fixtureOnly } = require('@omega.js/desktop/test');

// Every case reads an integration only the fixture ships.
describe('ES module integrations load and run in the real app', { skip: fixtureOnly() }, () => {
  inApp('boot', ({ test, omega }) => {
    test('the tray integration loaded and its default export ran', () => {
      return { trayEsm: omega.tray.has('tray-esm'), quit: omega.tray.has('quit') };
    }, ({ trayEsm, quit }) => {
      assert.strictEqual(trayEsm, true);
      assert.strictEqual(quit, true, 'the useDefaults() call before it ran too');
    });

    test('the menu integration loaded and its default export ran', () => {
      return { rendered: omega.menu.isRendered(), probe: omega.menu.has('menu-esm/probe') };
    }, ({ rendered, probe }) => {
      assert.strictEqual(rendered, true);
      assert.strictEqual(probe, true);
    });

    test('the context-menu integration loaded and its default export runs on a right-click', () => {
      const customDefinition = omega.contextMenu.hasCustomDefinition();
      const ids = omega.contextMenu.buildItems({}).map((item) => item.id);
      return { customDefinition, ids };
    }, ({ customDefinition, ids }) => {
      assert.strictEqual(customDefinition, true);
      assert.ok(ids.includes('context-menu-esm'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('context-menu-esm')}`);
    });
  });
});
