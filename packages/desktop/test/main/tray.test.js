// Main-process tests for lib/tray.js: file-based tray definition + builder API.
//
// The harness boots in @omega.js/desktop's repo root, where there's no consumer `src/tray/index.js`,
// so the tray initializes empty. We test the builder API by calling `tray.define()`
// at runtime (same code path the consumer's file-based definition uses).
//
// We don't assert on the actual macOS Tray rendering: we'd need a real icon file
// and would pop UI during tests. Instead we verify the API state surface.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('tray (main)', () => {
  inApp('main', ({ test, after, steps, thrownBy, omega }) => {
    const step = steps();
    after(() => {
      omega.tray.destroy();
    });

    test('initialize ran (enabled by default)', step(() => {
      return omega.tray._initialized;
    }), (value) => assert.strictEqual(value, true));

    test('tray init populates items (consumer file or default template)', step(() => {
      // With or without a consumer file, items is a non-empty array: a consumer file
      // declares what it wants; absent consumer → @omega.js/desktop ships its default template
      // (title, open, check-for-updates, quit, ...).
      const items = omega.tray.getItems();
      return { isArray: Array.isArray(items), count: items.length };
    }), ({ isArray, count }) => {
      assert.strictEqual(isArray, true);
      assert.ok(count > 0);
    });

    test('define() runs the builder fn and stores items', step(() => {
      omega.tray.define(({ tray }) => {
        tray.tooltip('TestApp');
        tray.item({ label: 'Hello', click: () => {} });
        tray.separator();
        tray.item({ label: 'World', click: () => {} });
      });

      const items = omega.tray.getItems();
      return {
        count: items.length,
        first: items[0].label,
        second: items[1].type,
        third: items[2].label,
        tooltip: omega.tray.getTooltip(),
      };
    }), ({ count, first, second, third, tooltip }) => {
      assert.strictEqual(count, 3);
      assert.strictEqual(first, 'Hello');
      assert.strictEqual(second, 'separator');
      assert.strictEqual(third, 'World');
      assert.strictEqual(tooltip, 'TestApp');
    });

    test('define() throws on non-function input', step(() => ({
      nullInput: thrownBy(() => omega.tray.define(null)),
      stringInput: thrownBy(() => omega.tray.define('nope')),
    })), ({ nullInput, stringInput }) => {
      assert.match(nullInput, /must be a function/);
      assert.match(stringInput, /must be a function/);
    });

    test('define() replaces previous items (not append)', step(() => {
      omega.tray.define(({ tray }) => {
        tray.item({ label: 'First' });
      });
      const firstCount = omega.tray.getItems().length;

      omega.tray.define(({ tray }) => {
        tray.item({ label: 'Second' });
        tray.item({ label: 'Third' });
      });
      const items = omega.tray.getItems();
      return { firstCount, count: items.length, first: items[0].label };
    }), ({ firstCount, count, first }) => {
      assert.strictEqual(firstCount, 1);
      assert.strictEqual(count, 2);
      assert.strictEqual(first, 'Second');
    });

    test('addItem appends without nuking existing items', step(() => {
      omega.tray.define(({ tray }) => {
        tray.item({ label: 'A' });
        tray.item({ label: 'B' });
      });
      omega.tray.addItem({ label: 'C' });
      const labels = omega.tray.getItems().map((i) => i.label);
      return labels;
    }), (value) => assert.deepStrictEqual(value, ['A', 'B', 'C']));

    test('clearItems empties the list', step(() => {
      omega.tray.addItem({ label: 'X' });
      omega.tray.clearItems();
      return omega.tray.getItems();
    }), (value) => assert.deepStrictEqual(value, []));

    test('setIcon / setTooltip update state', step(() => {
      const path = require('path');
      const { app } = require('electron');
      // An absolute path in this run's own userData dir; no file need exist there.
      const iconPath = path.join(app.getPath('userData'), 'some-icon.png');
      omega.tray.setIcon(iconPath);
      omega.tray.setTooltip('Hover me');
      return { iconPath, icon: omega.tray.getIcon(), tooltip: omega.tray.getTooltip() };
    }), ({ iconPath, icon, tooltip }) => {
      assert.strictEqual(icon, iconPath);
      assert.strictEqual(tooltip, 'Hover me');
    });

    test('dynamic label functions are evaluated on refresh', step(() => {
      let count = 0;
      omega.tray.define(({ tray }) => {
        tray.item({ label: () => `Count: ${count}` });
      });

      // Resolve internally to confirm the fn is called.
      const resolved1 = omega.tray._resolveItem(omega.tray.getItems()[0]);
      const first = resolved1.label;

      count = 5;
      const resolved2 = omega.tray._resolveItem(omega.tray.getItems()[0]);
      return { first, second: resolved2.label };
    }), ({ first, second }) => {
      assert.strictEqual(first, 'Count: 0');
      assert.strictEqual(second, 'Count: 5');
    });

    test('click handlers are wrapped to catch errors', step(() => {
      let called = false;
      omega.tray.define(({ tray }) => {
        tray.item({ label: 'Boom', click: () => { called = true; throw new Error('boom'); } });
      });

      const resolved = omega.tray._resolveItem(omega.tray.getItems()[0]);
      const click = typeof resolved.click;

      // Invoking the wrapped click must NOT throw, even though the handler does.
      resolved.click(null, null, null);
      return { click, called };
    }), ({ click, called }) => {
      assert.strictEqual(click, 'function');
      assert.strictEqual(called, true);
    });

    test('separator descriptor resolves to {type:"separator"}', step(() => {
      omega.tray.define(({ tray }) => {
        tray.separator();
      });
      const resolved = omega.tray._resolveItem(omega.tray.getItems()[0]);
      return resolved;
    }), (value) => assert.deepStrictEqual(value, { type: 'separator' }));

    test('submenu items are recursively resolved', step(() => {
      omega.tray.define(({ tray }) => {
        tray.item({
          label: 'Parent',
          submenu: [
            { label: () => 'Dyn child', click: () => {} },
            { type: 'separator' },
          ],
        });
      });
      const resolved = omega.tray._resolveItem(omega.tray.getItems()[0]);
      return {
        label: resolved.label,
        submenuIsArray: Array.isArray(resolved.submenu),
        child: resolved.submenu[0].label,
        separator: resolved.submenu[1].type,
      };
    }), ({ label, submenuIsArray, child, separator }) => {
      assert.strictEqual(label, 'Parent');
      assert.strictEqual(submenuIsArray, true);
      assert.strictEqual(child, 'Dyn child');
      assert.strictEqual(separator, 'separator');
    });

    test('refresh() does not throw when no icon set', step(() => {
      // Clear the icon. refresh() should be safe (warns + early-returns inside _render).
      // We don't assert isRendered() because @omega.js/desktop auto-resolves an icon at init time, so
      // tray._tray may already exist from earlier: refresh() with null _icon just
      // skips the re-render but leaves the existing Tray instance alone.
      omega.tray._icon = null;
      // Should not throw.
      omega.tray.refresh();
    }));

    test('consumer function receives omega + tray builder (incl. id-path API)', step(() => {
      let receivedOmega;
      let receivedTray;
      omega.tray.define((arg) => {
        receivedOmega = arg.omega;
        receivedTray = arg.tray;
        arg.tray.item({ label: 'probe' });
      });
      const names = ['icon', 'tooltip', 'item', 'separator', 'submenu', 'useDefaults', 'find', 'update', 'remove', 'insertAfter'];
      return {
        sameOmega: receivedOmega === omega,
        builder: Object.fromEntries(names.map((name) => [name, typeof receivedTray[name]])),
      };
    }), ({ sameOmega, builder }) => {
      assert.strictEqual(sameOmega, true);
      assert.strictEqual(builder.icon, 'function');
      assert.strictEqual(builder.tooltip, 'function');
      assert.strictEqual(builder.item, 'function');
      assert.strictEqual(builder.separator, 'function');
      assert.strictEqual(builder.submenu, 'function');
      assert.strictEqual(builder.useDefaults, 'function');
      assert.strictEqual(builder.find, 'function');
      assert.strictEqual(builder.update, 'function');
      assert.strictEqual(builder.remove, 'function');
      assert.strictEqual(builder.insertAfter, 'function');
    });

    test('useDefaults() ships an id-tagged template (open, quit, ...)', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      return {
        open: Boolean(omega.tray.find('open')),
        quit: Boolean(omega.tray.find('quit')),
        updates: Boolean(omega.tray.find('check-for-updates')),
      };
    }), ({ open, quit, updates }) => {
      assert.ok(open);
      assert.ok(quit);
      assert.ok(updates);
    });

    test('tray.update patches an item by id-path', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      const ok = omega.tray.update('quit', { label: 'GOODBYE' });
      return { ok, label: omega.tray.find('quit').label };
    }), ({ ok, label }) => {
      assert.strictEqual(ok, true);
      assert.strictEqual(label, 'GOODBYE');
    });

    test('tray.remove deletes an item by id-path', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      const foundBefore = Boolean(omega.tray.find('check-for-updates'));
      const ok = omega.tray.remove('check-for-updates');
      return { foundBefore, ok, after: omega.tray.find('check-for-updates') };
    }), ({ foundBefore, ok, after }) => {
      assert.ok(foundBefore);
      assert.strictEqual(ok, true);
      assert.strictEqual(after, null);
    });

    test('tray.insertAfter splices a new sibling', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      const ok = omega.tray.insertAfter('open', { id: 'probe', label: 'PROBE' });
      const items = omega.tray.getItems();
      const openIdx = items.findIndex((i) => i.id === 'open');
      return { ok, nextId: items[openIdx + 1].id };
    }), ({ ok, nextId }) => {
      assert.strictEqual(ok, true);
      assert.strictEqual(nextId, 'probe');
    });

    test('tray.hide / tray.enable / tray.show are sugar over update', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      omega.tray.hide('quit');
      const hidden = omega.tray.find('quit').visible;
      omega.tray.show('quit');
      const shown = omega.tray.find('quit').visible;
      omega.tray.enable('quit', false);
      const disabled = omega.tray.find('quit').enabled;
      omega.tray.enable('quit');
      return { hidden, shown, disabled, enabled: omega.tray.find('quit').enabled };
    }), ({ hidden, shown, disabled, enabled }) => {
      assert.strictEqual(hidden, false);
      assert.strictEqual(shown, true);
      assert.strictEqual(disabled, false);
      assert.strictEqual(enabled, true);
    });

    test('tray.has reports presence', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      return { quit: omega.tray.has('quit'), missing: omega.tray.has('does-not-exist') };
    }), ({ quit, missing }) => {
      assert.strictEqual(quit, true);
      assert.strictEqual(missing, false);
    });

    test('tray.insertBefore splices a new sibling', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });
      const ok = omega.tray.insertBefore('quit', { id: 'before-quit', label: 'BEFORE' });
      const items = omega.tray.getItems();
      const quitIdx = items.findIndex((i) => i.id === 'quit');
      return { ok, previousId: items[quitIdx - 1].id };
    }), ({ ok, previousId }) => {
      assert.strictEqual(ok, true);
      assert.strictEqual(previousId, 'before-quit');
    });

    test('tray.appendTo pushes into a submenu (creates one if absent)', step(() => {
      omega.tray.define(({ tray }) => {
        tray.item({ id: 'parent', label: 'Parent' });
      });
      const ok = omega.tray.appendTo('parent', { id: 'child', label: 'Child' });
      const parent = omega.tray.find('parent');
      return {
        ok,
        submenuIsArray: Array.isArray(parent.submenu),
        firstId: parent.submenu[0].id,
        // Resolves a nested id-path too:
        nestedLabel: omega.tray.find('parent/child').label,
      };
    }), ({ ok, submenuIsArray, firstId, nestedLabel }) => {
      assert.strictEqual(ok, true);
      assert.strictEqual(submenuIsArray, true);
      assert.strictEqual(firstId, 'child');
      assert.strictEqual(nestedLabel, 'Child');
    });

    test('tray submenu items resolvable by parent/child path', step(() => {
      omega.tray.define(({ tray }) => {
        tray.item({ id: 'account', label: 'Account', submenu: [
          { id: 'sign-out', label: 'Sign out' },
        ]});
      });
      const before = omega.tray.find('account/sign-out').label;
      omega.tray.update('account/sign-out', { label: 'Bye' });
      return { before, after: omega.tray.find('account/sign-out').label };
    }), ({ before, after }) => {
      assert.strictEqual(before, 'Sign out');
      assert.strictEqual(after, 'Bye');
    });

    test('auto-updater status updates the tray check-for-updates label', step(() => {
      omega.tray.define(({ tray }) => { tray.useDefaults(); });

      omega.autoUpdater._state = {
        code: 'downloaded', version: '7.0.0', percent: 100, error: null, downloadedAt: Date.now(), lastCheckedAt: null,
      };
      omega.autoUpdater._updateTrayItem();

      const item = omega.tray.find('check-for-updates');
      return { label: item.label, enabled: item.enabled };
    }), ({ label, enabled }) => {
      assert.ok(label.includes('Restart to Update'), `expected ${JSON.stringify(label)} to include ${JSON.stringify('Restart to Update')}`);
      assert.ok(label.includes('7.0.0'), `expected ${JSON.stringify(label)} to include ${JSON.stringify('7.0.0')}`);
      assert.strictEqual(enabled, true);
    });
  });
});
