// Main-process tests for lib/menu.js: file-based application menu + builder API.
//
// In the harness, no consumer src/menu/index.js exists, so menu falls back to
// the default template. We then exercise the runtime define()/builder API.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('menu (main)', () => {
  inApp('main', ({ test, after, steps, thrownBy, omega }) => {
    const step = steps();
    after(() => {
      omega.menu.destroy();
    });

    test('initialize ran (enabled by default)', step(() => {
      return omega.menu._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('no consumer definition file → default template loaded', step(() => {
      const items = omega.menu.getItems();
      // Find expected top-level entries (some are platform-specific; Edit/View/Window are universal).
      return { isArray: Array.isArray(items), count: items.length, labels: items.map((i) => i.label) };
    }), ({ isArray, count, labels }) => {
      assert.strictEqual(isArray, true);
      assert.ok(count > 0);
      assert.ok(labels.includes('Edit'), `expected ${JSON.stringify(labels)} to include ${JSON.stringify('Edit')}`);
      assert.ok(labels.includes('View'), `expected ${JSON.stringify(labels)} to include ${JSON.stringify('View')}`);
      assert.ok(labels.includes('Window'), `expected ${JSON.stringify(labels)} to include ${JSON.stringify('Window')}`);
    });

    test('default template renders and Menu.setApplicationMenu was called', step(() => ({
      rendered: omega.menu.isRendered(),
      hasMenu: Boolean(omega.menu.getMenu()),
    })), ({ rendered, hasMenu }) => {
      assert.strictEqual(rendered, true);
      assert.ok(hasMenu);
    });

    test('macOS: first menu is the app menu (productName)', step((t) => {
      if (process.platform !== 'darwin') {
        return t.skip('macOS-only behavior');
      }
      // Menu falls back to brand.name when no productName is configured (lib/menu.js).
      const productName = omega.config.app?.productName || omega.config.brand.name;
      const items = omega.menu.getItems();
      return { label: items[0].label, productName };
    }), ({ label, productName }) => assert.strictEqual(label, productName));

    test('define() runs the builder fn and replaces items', step(() => {
      omega.menu.define(({ menu }) => {
        menu.menu('Test', [
          { label: 'Hello', click: () => {} },
          { type: 'separator' },
          { label: 'World', click: () => {} },
        ]);
      });

      const items = omega.menu.getItems();
      return {
        count: items.length,
        label: items[0].label,
        submenuIsArray: Array.isArray(items[0].submenu),
        submenuCount: items[0].submenu.length,
      };
    }), ({ count, label, submenuIsArray, submenuCount }) => {
      assert.strictEqual(count, 1);
      assert.strictEqual(label, 'Test');
      assert.strictEqual(submenuIsArray, true);
      assert.strictEqual(submenuCount, 3);
    });

    test('define() throws on non-function input', step(() => {
      return thrownBy(() => omega.menu.define(null));
    }), (message) => assert.match(message, /must be a function/));

    test('menu.menu(label, items) appends a top-level entry', step(() => {
      omega.menu.define(({ menu }) => {
        menu.menu('First', [{ label: 'a' }]);
        menu.menu('Second', [{ label: 'b' }]);
      });
      const labels = omega.menu.getItems().map((i) => i.label);
      return labels;
    }), (value) => assert.deepStrictEqual(value, ['First', 'Second']));

    test('useDefaults() replaces items with the platform default template', step(() => {
      omega.menu.define(({ menu }) => {
        menu.menu('Custom', [{ label: 'x' }]);
        menu.useDefaults();
      });
      const labels = omega.menu.getItems().map((i) => i.label);
      return { labels };
    }), ({ labels }) => {
      assert.ok(labels.includes('Edit'), `expected ${JSON.stringify(labels)} to include ${JSON.stringify('Edit')}`);
      assert.ok(!labels.includes('Custom'), `expected ${JSON.stringify(labels)} not to include ${JSON.stringify('Custom')}`);
    });

    test('clear() empties the items list', step(() => {
      omega.menu.define(({ menu }) => {
        menu.menu('A', [{ label: 'a' }]);
        menu.clear();
      });
      return omega.menu.getItems();
    }), (value) => assert.deepStrictEqual(value, []));

    test('append() adds a raw descriptor at top level', step(() => {
      omega.menu.define(({ menu }) => {
        menu.append({ label: 'Raw', submenu: [{ label: 'inside' }] });
      });
      const items = omega.menu.getItems();
      return { count: items.length, label: items[0].label };
    }), ({ count, label }) => {
      assert.strictEqual(count, 1);
      assert.strictEqual(label, 'Raw');
    });

    test('dynamic label functions are evaluated at resolve time', step(() => {
      let count = 0;
      omega.menu.define(({ menu }) => {
        menu.menu('Counter', [{ label: () => `Count: ${count}` }]);
      });

      const item = omega.menu.getItems()[0].submenu[0];
      const resolved1 = omega.menu._resolveItem(item);
      const first = resolved1.label;

      count = 7;
      const resolved2 = omega.menu._resolveItem(item);
      return { first, second: resolved2.label };
    }), ({ first, second }) => {
      assert.strictEqual(first, 'Count: 0');
      assert.strictEqual(second, 'Count: 7');
    });

    test('click handlers are wrapped to catch errors', step(() => {
      let called = false;
      omega.menu.define(({ menu }) => {
        menu.menu('M', [
          { label: 'Boom', click: () => { called = true; throw new Error('boom'); } },
        ]);
      });
      const inner = omega.menu.getItems()[0].submenu[0];
      const resolved = omega.menu._resolveItem(inner);
      resolved.click(null, null, null);
      return called;
    }), (value) => assert.strictEqual(value, true));

    test('submenu items are recursively resolved', step(() => {
      omega.menu.define(({ menu }) => {
        menu.menu('Top', [
          {
            label: 'Parent',
            submenu: [
              { label: () => 'Dyn child' },
              { type: 'separator' },
            ],
          },
        ]);
      });
      const top = omega.menu.getItems()[0];
      const resolved = omega.menu._resolveItem(top);
      return {
        parent: resolved.submenu[0].label,
        child: resolved.submenu[0].submenu[0].label,
        separator: resolved.submenu[0].submenu[1].type,
      };
    }), ({ parent, child, separator }) => {
      assert.strictEqual(parent, 'Parent');
      assert.strictEqual(child, 'Dyn child');
      assert.strictEqual(separator, 'separator');
    });

    test('default template includes platform-appropriate check-for-updates item', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      // Mac → main/check-for-updates; win/linux → help/check-for-updates.
      const id = process.platform === 'darwin' ? 'main/check-for-updates' : 'help/check-for-updates';
      const item = omega.menu.find(id);
      return { found: Boolean(item), label: typeof item?.label, click: typeof item?.click };
    }), ({ found, label, click }) => {
      assert.ok(found);
      assert.strictEqual(label, 'string');
      assert.strictEqual(click, 'function');
    });

    test('find returns null for unknown id', step(() => {
      return omega.menu.find('does-not-exist');
    }), (value) => assert.strictEqual(value, null));

    test('update patches label and re-renders', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      const id = process.platform === 'darwin' ? 'main/check-for-updates' : 'help/check-for-updates';
      const ok = omega.menu.update(id, { label: 'PROBE LABEL' });
      const item = omega.menu.find(id);
      return { ok, label: item.label };
    }), ({ ok, label }) => {
      assert.strictEqual(ok, true);
      assert.strictEqual(label, 'PROBE LABEL');
    });

    test('update returns false for unknown id', step(() => {
      const ok = omega.menu.update('nope', { label: 'nope' });
      return ok;
    }), (value) => assert.strictEqual(value, false));

    test('remove deletes item from tree', step(() => {
      // Recreate the default template so we have the item to remove (previous test may have mutated).
      omega.menu.define(({ menu: m }) => m.useDefaults());
      const id = process.platform === 'darwin' ? 'main/check-for-updates' : 'help/check-for-updates';
      const foundBefore = Boolean(omega.menu.find(id));

      const removed = omega.menu.remove(id);
      const after = omega.menu.find(id);

      // Restore for subsequent tests.
      omega.menu.define(({ menu: m }) => m.useDefaults());
      return { foundBefore, removed, after };
    }), ({ foundBefore, removed, after }) => {
      assert.ok(foundBefore);
      assert.strictEqual(removed, true);
      assert.strictEqual(after, null);
    });

    test('insertAfter splices in a new sibling by id-path', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      const anchor = process.platform === 'darwin' ? 'main/check-for-updates' : 'help/check-for-updates';
      const ok = omega.menu.insertAfter(anchor, { id: 'main/preferences', label: 'PREF PROBE' });
      return { ok, found: Boolean(omega.menu.find('main/preferences')) };
    }), ({ ok, found }) => {
      assert.strictEqual(ok, true);
      assert.ok(found);
    });

    test('auto-updater status updates the menu item label', step(async () => {
      omega.menu.define(({ menu: m }) => m.useDefaults());

      // Force a known state and trigger menu update.
      omega.autoUpdater._state = {
        code: 'downloaded', version: '5.0.0', percent: 100, error: null, downloadedAt: Date.now(), lastCheckedAt: null,
      };
      omega.autoUpdater._updateMenuItem();

      const id = process.platform === 'darwin' ? 'main/check-for-updates' : 'help/check-for-updates';
      const item = omega.menu.find(id);
      return { label: item.label, enabled: item.enabled };
    }), ({ label, enabled }) => {
      assert.ok(label.includes('Restart to Update'), `expected ${JSON.stringify(label)} to include ${JSON.stringify('Restart to Update')}`);
      assert.ok(label.includes('5.0.0'), `expected ${JSON.stringify(label)} to include ${JSON.stringify('5.0.0')}`);
      assert.strictEqual(enabled, true);
    });

    test('auto-updater downloading status disables item', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());

      omega.autoUpdater._state = {
        code: 'downloading', version: '5.0.0', percent: 42, error: null, downloadedAt: null, lastCheckedAt: null,
      };
      omega.autoUpdater._updateMenuItem();

      const id = process.platform === 'darwin' ? 'main/check-for-updates' : 'help/check-for-updates';
      const item = omega.menu.find(id);
      return { label: item.label, enabled: item.enabled };
    }), ({ label, enabled }) => {
      assert.ok(label.includes('42%'), `expected ${JSON.stringify(label)} to include ${JSON.stringify('42%')}`);
      assert.strictEqual(enabled, false);
    });

    test('consumer function receives omega + menu builder + defaults (no manager key)', step(() => {
      let received;
      omega.menu.define((arg) => {
        received = arg;
        arg.menu.menu('probe', []);
      });
      return {
        sameOmega: received.omega === omega,
        manager: typeof received.manager,
        builder: ['menu', 'useDefaults', 'clear', 'append', 'find', 'has', 'insertBefore', 'appendTo']
          .map((name) => typeof received.menu[name]),
        defaultsIsArray: Array.isArray(received.defaults),
      };
    }), ({ sameOmega, manager, builder, defaultsIsArray }) => {
      const [menu, useDefaults, clear, append, find, has, insertBefore, appendTo] = builder;
      assert.strictEqual(sameOmega, true);
      assert.strictEqual(manager, 'undefined');
      assert.strictEqual(menu, 'function');
      assert.strictEqual(useDefaults, 'function');
      assert.strictEqual(clear, 'function');
      assert.strictEqual(append, 'function');
      assert.strictEqual(find, 'function');
      assert.strictEqual(has, 'function');
      assert.strictEqual(insertBefore, 'function');
      assert.strictEqual(appendTo, 'function');
      assert.strictEqual(defaultsIsArray, true);
    });

    test('menu.has reports presence by id-path', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      return { copy: omega.menu.has('edit/copy'), missing: omega.menu.has('edit/does-not-exist') };
    }), ({ copy, missing }) => {
      assert.strictEqual(copy, true);
      assert.strictEqual(missing, false);
    });

    test('menu.hide / menu.show toggle visibility by id-path', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      omega.menu.hide('edit/copy');
      const hidden = omega.menu.find('edit/copy').visible;
      omega.menu.show('edit/copy');
      return { hidden, shown: omega.menu.find('edit/copy').visible };
    }), ({ hidden, shown }) => {
      assert.strictEqual(hidden, false);
      assert.strictEqual(shown, true);
    });

    test('menu.enable toggles enabled by id-path', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      omega.menu.enable('edit/copy', false);
      const disabled = omega.menu.find('edit/copy').enabled;
      omega.menu.enable('edit/copy');
      return { disabled, enabled: omega.menu.find('edit/copy').enabled };
    }), ({ disabled, enabled }) => {
      assert.strictEqual(disabled, false);
      assert.strictEqual(enabled, true);
    });

    test('menu.insertBefore splices into a submenu by id-path', step(() => {
      omega.menu.define(({ menu: m }) => m.useDefaults());
      const ok = omega.menu.insertBefore('edit/copy', { id: 'edit/probe', label: 'PROBE' });
      // Find the edit submenu and confirm probe is right before copy.
      const edit = omega.menu.find('edit');
      const sub  = edit.submenu;
      const copyIdx  = sub.findIndex((i) => i.id === 'edit/copy');
      const probeIdx = sub.findIndex((i) => i.id === 'edit/probe');
      return { ok, copyIdx, probeIdx };
    }), ({ ok, copyIdx, probeIdx }) => {
      assert.strictEqual(ok, true);
      assert.strictEqual(probeIdx, copyIdx - 1);
    });

    test('menu.appendTo pushes into a submenu (creating it if absent)', step(() => {
      omega.menu.define(({ menu: m }) => {
        m.menu('Tools', []);
      });
      // 'Tools' was added with label='Tools' but no id field, and appendTo looks up an id-path,
      // so this should miss. Use a different anchor that has an id.
      const ok = omega.menu.appendTo('Tools', { id: 'tools/x', label: 'X' });

      omega.menu.define(({ menu: m }) => {
        m.append({ id: 'tools', label: 'Tools', submenu: [] });
      });
      const ok2 = omega.menu.appendTo('tools', { id: 'tools/x', label: 'X' });
      return { ok, ok2, firstId: omega.menu.find('tools').submenu[0].id };
    }), ({ ok, ok2, firstId }) => {
      assert.strictEqual(ok, false);
      assert.strictEqual(ok2, true);
      assert.strictEqual(firstId, 'tools/x');
    });

    test('menu deep-path lookup walks segments (view/developer/toggle-devtools)', step(() => {
      // Force isDevelopment() so the dev menu renders.
      const orig = omega.isDevelopment;
      omega.isDevelopment = () => true;
      try {
        omega.menu.define(({ menu: m }) => m.useDefaults());
        return {
          developer: omega.menu.has('view/developer'),
          devtools: omega.menu.has('view/developer/toggle-devtools'),
        };
      } finally {
        omega.isDevelopment = orig;
      }
    }), ({ developer, devtools }) => {
      assert.strictEqual(developer, true);
      assert.strictEqual(devtools, true);
    });

    test('view/developer carries the Simulate update submenu (dev only)', step(() => {
      const orig = omega.isDevelopment;
      const facts = {};
      omega.isDevelopment = () => true;
      try {
        omega.menu.define(({ menu: m }) => m.useDefaults());
        const item = omega.menu.find('view/developer/simulate-update');
        facts.found = Boolean(item);
        facts.label = item?.label;
        facts.ids = item?.submenu.map((i) => i.id);
      } finally {
        omega.isDevelopment = orig;
      }

      omega.isDevelopment = () => false;
      try {
        omega.menu.define(({ menu: m }) => m.useDefaults());
        facts.inProduction = omega.menu.has('view/developer/simulate-update');
        return facts;
      } finally {
        omega.isDevelopment = orig;
      }
    }), ({ found, label, ids, inProduction }) => {
      assert.ok(found);
      assert.strictEqual(label, 'Simulate update');
      assert.deepStrictEqual(ids, [
        'view/developer/simulate-update/available',
        'view/developer/simulate-update/unavailable',
        'view/developer/simulate-update/error',
      ]);
      assert.strictEqual(inProduction, false);
    });

    test('menu development top-level appears only in dev mode', step(() => {
      const orig = omega.isDevelopment;
      const facts = {};
      omega.isDevelopment = () => true;
      try {
        omega.menu.define(({ menu: m }) => m.useDefaults());
        facts.development = omega.menu.has('development');
        facts.openLogs = omega.menu.has('development/open-logs');
      } finally {
        omega.isDevelopment = orig;
      }

      omega.isDevelopment = () => false;
      try {
        omega.menu.define(({ menu: m }) => m.useDefaults());
        facts.inProduction = omega.menu.has('development');
        return facts;
      } finally {
        omega.isDevelopment = orig;
      }
    }), ({ development, openLogs, inProduction }) => {
      assert.strictEqual(development, true);
      assert.strictEqual(openLogs, true);
      assert.strictEqual(inProduction, false);
    });
  });
});
