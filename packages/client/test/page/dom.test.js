const assert = require('node:assert/strict');
const { describe, test, clientPage } = require('../lib/door.js');

describe('dom', () => {
  test('DOM Module > pageDocument answers null where there is no document, as in a worker', async () => {
    const { pageDocument } = await import('../../src/modules/dom.js');
    assert.strictEqual(pageDocument(), null);
  });

  test('DOM Module > pageDocument answers the page\'s document', async () => {
    const { call } = await clientPage();
    assert.strictEqual(await call(({ omega }) => omega.dom.pageDocument() === document), true);
  });

  test('DOM Module > should expose loadScript and ready, which resolves immediately when DOM is complete', async () => {
    const { call } = await clientPage();
    const seen = await call(async ({ omega }) => {
      const { loadScript, ready } = omega.dom;
      await ready();
      return [typeof loadScript, document.readyState];
    });
    assert.deepStrictEqual(seen, ['function', 'complete']);
  });

  test('DOM Module > loadScript should reject when no src provided', async () => {
    const { call } = await clientPage();
    await assert.rejects(call(({ omega }) => omega.dom.loadScript({})), { message: /source is required/ });
  });

  test('DOM Module > replaceChildren swaps the children, with and without the browser\'s native replaceChildren', async () => {
    const { call } = await clientPage({ html: '<ul><li>stale</li></ul>' });
    const swap = (...texts) => call(({ omega }, given) => {
      const $list = document.querySelector('ul');
      omega.dom.replaceChildren($list, ...given.map((text) => Object.assign(document.createElement('li'), { textContent: text })));
      return $list.innerHTML;
    }, texts);

    assert.strictEqual(await swap('a', 'b'), '<li>a</li><li>b</li>');
    // A browser at the floor, where the method is newer than it is
    await call(() => { delete Element.prototype.replaceChildren; });
    assert.strictEqual(await swap('c', 'd'), '<li>c</li><li>d</li>');
  });
});
