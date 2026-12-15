// Main-process tests for lib/context-menu.js: file-based right-click menus.
//
// We can't actually trigger a real right-click event in tests, so we exercise
// the surface that gets called when one fires: the definition fn, the items
// builder, and the resolver. `buildItems(params)` is the test entry point.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('context-menu (main)', () => {
  inApp('main', ({ test, before, after, steps, thrownBy, omega }) => {
    const step = steps();
    // A real hidden window, opened raw so nothing has attached to its webContents yet.
    let win;
    before(() => {
      const { BrowserWindow } = require('electron');
      win = new BrowserWindow({ show: false });
    });
    after(() => {
      win.destroy();
      // Reset to the built-in default fn so subsequent test runs aren't affected.
      omega.contextMenu._definitionFn = null;
    });

    test('initialize ran (enabled by default)', step(() => {
      return omega.contextMenu._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('definition presence reflects whether src/integrations/context-menu/index.js exists', step(() => {
      const path = require('path');
      const fs   = require('fs');
      // Resolve the file the SAME way the lib does: via app-root.js, never process.cwd(), which is the
      // consumer project dir when run from a consumer, while appRoot() is where the omega instance looks.
      // Keying the expectation off appRoot() keeps it self-consistent in the self-test and any consumer run.
      const appRoot = require('../../../dist/utils/app-root.js')();
      const consumerFile = path.join(appRoot, 'src', 'integrations', 'context-menu', 'index.js');
      return { custom: omega.contextMenu.hasCustomDefinition(), hasConsumer: fs.existsSync(consumerFile) };
    }), ({ custom, hasConsumer }) => assert.strictEqual(custom, hasConsumer));

    test('default fn: editable params produce cut/copy/paste', step(() => {
      const items = omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true },
      });
      const roles = items.filter((i) => i.role).map((i) => i.role);
      return { roles };
    }), ({ roles }) => {
      assert.ok(roles.includes('cut'), `expected ${JSON.stringify(roles)} to include ${JSON.stringify('cut')}`);
      assert.ok(roles.includes('copy'), `expected ${JSON.stringify(roles)} to include ${JSON.stringify('copy')}`);
      assert.ok(roles.includes('paste'), `expected ${JSON.stringify(roles)} to include ${JSON.stringify('paste')}`);
    });

    test('default fn: text selection produces copy only', step(() => {
      const items = omega.contextMenu.buildItems({
        isEditable: false,
        selectionText: 'hello world',
      });
      const roles = items.filter((i) => i.role).map((i) => i.role);
      return { roles };
    }), ({ roles }) => {
      assert.ok(roles.includes('copy'), `expected ${JSON.stringify(roles)} to include ${JSON.stringify('copy')}`);
      assert.ok(!roles.includes('cut'), `expected ${JSON.stringify(roles)} not to include ${JSON.stringify('cut')}`);
      assert.ok(!roles.includes('paste'), `expected ${JSON.stringify(roles)} not to include ${JSON.stringify('paste')}`);
    });

    test('default fn: link adds Open / Copy Address items', step(() => {
      const items = omega.contextMenu.buildItems({
        linkURL: 'https://example.com',
      });
      const labels = items.filter((i) => i.label).map((i) => i.label);
      return { labels };
    }), ({ labels }) => {
      assert.ok(labels.includes('Open Link in Browser'), `expected ${JSON.stringify(labels)} to include ${JSON.stringify('Open Link in Browser')}`);
      assert.ok(labels.includes('Copy Link Address'), `expected ${JSON.stringify(labels)} to include ${JSON.stringify('Copy Link Address')}`);
    });

    test('default fn: empty params → only the always-on items (reload)', step(() => {
      // Force isDevelopment false so dev-only items don't appear.
      const orig = omega.isDevelopment;
      omega.isDevelopment = () => false;
      try {
        const items = omega.contextMenu.buildItems({});
        // With no editFlags, no selection, no link → only `reload` is always-on.
        return items.filter((i) => i.id).map((i) => i.id);
      } finally {
        omega.isDevelopment = orig;
      }
    }), (ids) => assert.deepStrictEqual(ids, ['reload']));

    test('define() replaces the fn', step(() => {
      omega.contextMenu.define(({ menu, params }) => {
        menu.item({ label: `Selected: ${params.selectionText}` });
      });
      const custom = omega.contextMenu.hasCustomDefinition();

      const items = omega.contextMenu.buildItems({ selectionText: 'foo' });
      return { custom, labels: items.map((i) => i.label) };
    }), ({ custom, labels }) => {
      assert.strictEqual(custom, true);
      assert.strictEqual(labels.length, 1);
      assert.strictEqual(labels[0], 'Selected: foo');
    });

    test('define() throws on non-function input', step(() => {
      return thrownBy(() => omega.contextMenu.define(null));
    }), (message) => assert.match(message, /must be a function/));

    test('menu.separator() pushes a separator descriptor', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.item({ label: 'A' });
        menu.separator();
        menu.item({ label: 'B' });
      });
      const items = omega.contextMenu.buildItems({});
      return { count: items.length, middleType: items[1].type };
    }), ({ count, middleType }) => {
      assert.strictEqual(count, 3);
      assert.strictEqual(middleType, 'separator');
    });

    test('menu.submenu() builds a nested submenu', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.submenu('More', [{ label: 'X' }, { label: 'Y' }]);
      });
      const items = omega.contextMenu.buildItems({});
      return { label: items[0].label, submenuLength: items[0].submenu.length };
    }), ({ label, submenuLength }) => {
      assert.strictEqual(label, 'More');
      assert.strictEqual(submenuLength, 2);
    });

    test('definition fn receives omega, params, webContents (no manager key)', step(() => {
      const { webContents } = win;
      let received;
      omega.contextMenu.define((arg) => {
        received = arg;
        arg.menu.item({ label: 'probe' });
      });
      omega.contextMenu.buildItems({ x: 100, y: 200 }, webContents);
      return {
        sameOmega: received.omega === omega,
        manager: received.manager,
        params: received.params,
        sameWebContents: received.webContents === webContents,
        item: typeof received.menu.item,
        separator: typeof received.menu.separator,
        submenu: typeof received.menu.submenu,
      };
    }), ({ sameOmega, manager, params, sameWebContents, item, separator, submenu }) => {
      assert.strictEqual(sameOmega, true);
      assert.strictEqual(manager, undefined);
      assert.deepStrictEqual(params, { x: 100, y: 200 });
      assert.strictEqual(sameWebContents, true);
      assert.strictEqual(item, 'function');
      assert.strictEqual(separator, 'function');
      assert.strictEqual(submenu, 'function');
    });

    test('_resolveItem evaluates dynamic labels', step(() => {
      let n = 0;
      const resolved = omega.contextMenu._resolveItem({
        label: () => `Items: ${n}`,
      });
      const first = resolved.label;
      n = 4;
      const resolved2 = omega.contextMenu._resolveItem({ label: () => `Items: ${n}` });
      return { first, second: resolved2.label };
    }), ({ first, second }) => {
      assert.strictEqual(first, 'Items: 0');
      assert.strictEqual(second, 'Items: 4');
    });

    test('_resolveItem wraps click handlers to swallow errors', step(() => {
      let called = false;
      const resolved = omega.contextMenu._resolveItem({
        label: 'X',
        click: () => { called = true; throw new Error('nope'); },
      });
      resolved.click(null, null, null);
      return called;
    }), (value) => assert.strictEqual(value, true));

    test('attach is idempotent per webContents', step(() => {
      const { webContents } = win;
      const before = webContents.listenerCount('context-menu');
      omega.contextMenu.attach(webContents);
      omega.contextMenu.attach(webContents); // second call should be a no-op
      return { before, after: webContents.listenerCount('context-menu') };
    }), ({ before, after }) => {
      assert.strictEqual(before, 0);
      assert.strictEqual(after, 1);
    });

    test('menu.useDefaults() ships id-tagged items (cut, copy, paste, ...)', step(() => {
      omega.contextMenu.define(({ menu }) => { menu.useDefaults(); });
      const items = omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true },
      });
      const ids = items.filter((i) => i.id).map((i) => i.id);
      return { ids };
    }), ({ ids }) => {
      assert.ok(ids.includes('cut'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('cut')}`);
      assert.ok(ids.includes('copy'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('copy')}`);
      assert.ok(ids.includes('paste'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('paste')}`);
    });

    test('menu.remove() drops an item by id within the event', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.useDefaults();
        menu.remove('paste');
      });
      const items = omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true },
      });
      const ids = items.filter((i) => i.id).map((i) => i.id);
      return { ids };
    }), ({ ids }) => {
      assert.ok(ids.includes('cut'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('cut')}`);
      assert.ok(ids.includes('copy'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('copy')}`);
      assert.ok(!ids.includes('paste'), `expected ${JSON.stringify(ids)} not to include ${JSON.stringify('paste')}`);
    });

    test('menu.insertAfter splices a new item by id', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.useDefaults();
        menu.insertAfter('copy', { id: 'search', label: 'Search...' });
      });
      const items = omega.contextMenu.buildItems({
        isEditable: false,
        selectionText: 'foo',
      });
      const ids = items.filter((i) => i.id).map((i) => i.id);
      return { copyIdx: ids.indexOf('copy'), searchIdx: ids.indexOf('search') };
    }), ({ copyIdx, searchIdx }) => {
      assert.strictEqual(copyIdx >= 0, true);
      assert.strictEqual(searchIdx, copyIdx + 1);
    });

    test('menu.update() patches a default item before popup', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.useDefaults();
        menu.update('copy', { label: 'CUSTOM COPY' });
      });
      const items = omega.contextMenu.buildItems({
        isEditable: false,
        selectionText: 'foo',
      });
      const copy = items.find((i) => i.id === 'copy');
      return { found: Boolean(copy), label: copy && copy.label };
    }), ({ found, label }) => {
      assert.ok(found);
      assert.strictEqual(label, 'CUSTOM COPY');
    });

    test('defaults: undo/redo appear when canUndo/canRedo flags set', step(() => {
      const items = omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canUndo: true, canRedo: true, canCut: true, canCopy: true, canPaste: true },
      });
      const ids = items.filter((i) => i.id).map((i) => i.id);
      return { ids };
    }), ({ ids }) => {
      assert.ok(ids.includes('undo'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('undo')}`);
      assert.ok(ids.includes('redo'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('redo')}`);
    });

    test('defaults: paste-and-match-style appears in editable contexts', step(() => {
      const items = omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true },
      });
      const ids = items.filter((i) => i.id).map((i) => i.id);
      return ids;
    }), (value) => assert.ok(value.includes('paste-and-match-style'), `expected ${JSON.stringify(value)} to include ${JSON.stringify('paste-and-match-style')}`));

    test('defaults: reload always present', step(() => {
      const orig = omega.isDevelopment;
      omega.isDevelopment = () => false;
      try {
        const items = omega.contextMenu.buildItems({ selectionText: 'hi' });
        return items.filter((i) => i.id).map((i) => i.id);
      } finally {
        omega.isDevelopment = orig;
      }
    }), (ids) => assert.ok(ids.includes('reload'), `expected ${JSON.stringify(ids)} to include ${JSON.stringify('reload')}`));

    test('menu.find / menu.has work within event builder', step(() => {
      let foundCopy, hasCut, hasNope;
      omega.contextMenu.define(({ menu }) => {
        menu.useDefaults();
        foundCopy = Boolean(menu.find('copy'));
        hasCut    = menu.has('cut');
        hasNope   = menu.has('does-not-exist');
      });
      omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true },
      });
      return { foundCopy, hasCut, hasNope };
    }), ({ foundCopy, hasCut, hasNope }) => {
      assert.ok(foundCopy);
      assert.strictEqual(hasCut, true);
      assert.strictEqual(hasNope, false);
    });

    test('menu.insertBefore splices a new item by id', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.useDefaults();
        menu.insertBefore('copy', { id: 'pre-copy', label: 'BEFORE COPY' });
      });
      const items = omega.contextMenu.buildItems({
        isEditable: false,
        selectionText: 'foo',
      });
      const ids = items.filter((i) => i.id).map((i) => i.id);
      return { copyIdx: ids.indexOf('copy'), preCopyIdx: ids.indexOf('pre-copy') };
    }), ({ copyIdx, preCopyIdx }) => assert.strictEqual(preCopyIdx, copyIdx - 1));

    test('menu.hide / menu.enable / menu.show within event', step(() => {
      omega.contextMenu.define(({ menu }) => {
        menu.useDefaults();
        menu.hide('copy');
        menu.enable('paste', false);
      });
      const items = omega.contextMenu.buildItems({
        isEditable: true,
        editFlags: { canCut: true, canCopy: true, canPaste: true },
      });
      const copy  = items.find((i) => i.id === 'copy');
      const paste = items.find((i) => i.id === 'paste');
      return { copyVisible: copy.visible, pasteEnabled: paste.enabled };
    }), ({ copyVisible, pasteEnabled }) => {
      assert.strictEqual(copyVisible, false);
      assert.strictEqual(pasteEnabled, false);
    });

    test('menu.appendTo pushes into a submenu created via menu.submenu(...)', step(() => {
      omega.contextMenu.define(({ menu }) => {
        // Build a parent submenu with an id.
        menu.item({ id: 'more', label: 'More', submenu: [] });
        menu.appendTo('more', { id: 'extra', label: 'Extra' });
      });
      const items = omega.contextMenu.buildItems({});
      const more = items.find((i) => i.id === 'more');
      return { found: Boolean(more), firstChildId: more && more.submenu[0].id };
    }), ({ found, firstChildId }) => {
      assert.ok(found);
      assert.strictEqual(firstChildId, 'extra');
    });
  });
});
