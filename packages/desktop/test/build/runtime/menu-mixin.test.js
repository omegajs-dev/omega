// Build-layer tests for lib/_menu-mixin.js: the shared id-path utility used by
// tray, menu, and context-menu. These run in plain Node (no Electron) so we test
// the algorithms directly without booting the framework.

const mixin = require('../../../dist/lib/_menu-mixin.js');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');

describe('menu-mixin (id-path utilities)', () => {
  const step = steps();

  test('findItem: full-id match anywhere in the tree', step(() => {
    const items = [
      { id: 'main', submenu: [
        { id: 'main/check-for-updates', label: 'Updates' },
        { id: 'main/quit', label: 'Quit' },
      ]},
    ];
    assert.strictEqual(mixin.findItem(items, 'main/check-for-updates').label, 'Updates');
    assert.strictEqual(mixin.findItem(items, 'main/quit').label, 'Quit');
    assert.ok(mixin.findItem(items, 'main'));
  }));

  test('findItem: walks segments when full-id misses', step(() => {
    // No item is tagged with 'main/preferences', but the structure has 'main' → 'preferences'.
    const items = [
      { id: 'main', submenu: [
        { id: 'preferences', label: 'Prefs' },
      ]},
    ];
    assert.strictEqual(mixin.findItem(items, 'main/preferences').label, 'Prefs');
  }));

  test('findItem: returns null for missing path', step(() => {
    assert.strictEqual(mixin.findItem([], 'foo'), null);
    assert.strictEqual(mixin.findItem([{ id: 'a' }], 'b'), null);
    assert.strictEqual(mixin.findItem([{ id: 'a' }], 'a/b'), null);
  }));

  test('insertRelative: before & after', step(() => {
    const items = [
      { id: 'a' },
      { id: 'b' },
      { id: 'c' },
    ];
    mixin.insertRelative(items, 'b', { id: 'before-b' }, 'before');
    mixin.insertRelative(items, 'b', { id: 'after-b' }, 'after');
    const ids = items.map((i) => i.id);
    assert.deepStrictEqual(ids, ['a', 'before-b', 'b', 'after-b', 'c']);
  }));

  test('appendInside: pushes into a submenu, creating it if absent', step(() => {
    const items = [{ id: 'parent' }];
    const ok = mixin.appendInside(items, 'parent', { id: 'child' });
    assert.strictEqual(ok, true);
    assert.strictEqual(items[0].submenu.length, 1);
    assert.strictEqual(items[0].submenu[0].id, 'child');
  }));

  test('updateItem: patches in place, returns false on miss', step(() => {
    const items = [{ id: 'a', label: 'A' }];
    assert.strictEqual(mixin.updateItem(items, 'a', { label: 'A2' }), true);
    assert.strictEqual(items[0].label, 'A2');
    assert.strictEqual(mixin.updateItem(items, 'nope', { label: 'X' }), false);
  }));

  test('removeItem: splices and returns true on hit', step(() => {
    const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.strictEqual(mixin.removeItem(items, 'b'), true);
    assert.deepStrictEqual(items.map((i) => i.id), ['a', 'c']);
    assert.strictEqual(mixin.removeItem(items, 'nope'), false);
  }));

  test('removeItem: deep path removes from submenu', step(() => {
    const items = [
      { id: 'parent', submenu: [
        { id: 'parent/x' },
        { id: 'parent/y' },
      ]},
    ];
    assert.strictEqual(mixin.removeItem(items, 'parent/x'), true);
    assert.deepStrictEqual(items[0].submenu.map((i) => i.id), ['parent/y']);
  }));

  test('buildIdApi: wraps mutations + calls render', step(() => {
    const items = [{ id: 'a', label: 'A' }];
    let renderCount = 0;
    const api = mixin.buildIdApi({
      getItems: () => items,
      render:   () => { renderCount += 1; },
      logger:   { warn: () => {} },
    });

    assert.strictEqual(api.update('a', { label: 'A2' }), true);
    assert.strictEqual(items[0].label, 'A2');
    assert.strictEqual(renderCount, 1);

    assert.strictEqual(api.hide('a'), true);
    assert.strictEqual(items[0].visible, false);
    assert.strictEqual(renderCount, 2);

    // Misses don't render.
    assert.strictEqual(api.update('nope', {}), false);
    assert.strictEqual(renderCount, 2);
  }));
});
