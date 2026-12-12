// Renderer-layer round-trip tests for window.desktop.{analytics,context,usage,remoteConfig}.
// Verifies the contextBridge surfaces actually round-trip through IPC into main.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

describe('analytics + context + usage + remote-config bridges (renderer)', () => {
  inApp('renderer', ({ test, steps }) => {
    const step = steps();

    test('window.desktop.analytics has event / pageview / screenview / setUserProperties / getStatus', step(() => {
      return {
        event: typeof window.desktop.analytics.event,
        pageview: typeof window.desktop.analytics.pageview,
        screenview: typeof window.desktop.analytics.screenview,
        setUserProperties: typeof window.desktop.analytics.setUserProperties,
        getStatus: typeof window.desktop.analytics.getStatus,
      };
    }), ({ event, pageview, screenview, setUserProperties, getStatus }) => {
      assert.strictEqual(event, 'function');
      assert.strictEqual(pageview, 'function');
      assert.strictEqual(screenview, 'function');
      assert.strictEqual(setUserProperties, 'function');
      assert.strictEqual(getStatus, 'function');
    });

    test('window.desktop.analytics.getStatus round-trips main state', step(async () => {
      const status = await window.desktop.analytics.getStatus();
      return { defined: status !== undefined, enabled: typeof status.enabled };
    }), ({ defined, enabled }) => {
      assert.strictEqual(defined, true);
      // Should always have the enabled boolean, even when analytics is off.
      assert.strictEqual(enabled, 'boolean');
    });

    test('window.desktop.analytics.event is fire-and-forget (no throw)', step(() => {
      // No await: send is one-way. Just verify it doesn't throw.
      window.desktop.analytics.event('renderer_test_event', { from: 'renderer' });
      window.desktop.analytics.pageview('/test/path');
      window.desktop.analytics.screenview('TestScreen');
      return true;
    }), (value) => assert.strictEqual(value, true));

    // A renderer's own `omega.analytics.event(...)` forwards over this bridge,
    // and main's sender is the one that fires it.
    test('a renderer-originated omega.analytics event reaches main\'s sender exactly once, with main\'s identity', step(async () => {
      const read = () => window.desktop.ipc.invoke('desktop:__test:read-analytics-sends');
      const baseline = (await read()).length;

      window.__omegaTestClientAnalytics.event('vert_click', { vert_id: 'pin-411' });

      // The forward is fire-and-forget IPC: poll until main records it.
      let sends = [];
      const t0 = Date.now();
      while (sends.length <= baseline) {
        // The client's own state says WHY when this fails: an unbridged one
        // carries a client id of its own, the identity fork.
        if (Date.now() - t0 > 3000) throw new Error(`timed out waiting for main to record the forwarded event, client state ${JSON.stringify(window.__omegaTestClientAnalytics.state())}`);
        await new Promise((r) => setTimeout(r, 25));
        sends = await read();
      }

      const fired = sends.slice(baseline).filter((s) => s.name === 'vert_click');
      const status = await window.desktop.analytics.getStatus();
      const snapshot = await window.desktop.context.get();
      return { count: fired.length, first: fired[0], clientId: status.clientId, sessionId: snapshot.session.id };
    }), ({ count, first, clientId, sessionId }) => {
      assert.strictEqual(count, 1);
      assert.strictEqual(first.provider, 'google');
      assert.strictEqual(first.payload.vert_id, 'pin-411');

      // Main's identity, never a renderer-minted one, read on the WIRE payload:
      // the `client_id` GA would receive is the one main reports over its own
      // status channel, and the session id is the one main minted for this launch.
      assert.strictEqual(first.body.client_id, clientId);
      assert.strictEqual(first.body.events[0].name, 'vert_click');
      assert.strictEqual(first.body.events[0].params.session_id, sessionId);
      assert.strictEqual(first.body.events[0].params.engagement_time_msec > 0, true);
    });

    test('the bridged renderer holds no sender of its own: no secret, no second device id', step(() => {
      const state = window.__omegaTestClientAnalytics.state();
      return { state };
    }), ({ state }) => {
      assert.strictEqual(state.initialized, true);
      assert.strictEqual(state.bridged, true);
      assert.strictEqual(state.secret, null);
      assert.strictEqual(state.clientId, null);
    });

    test('window.desktop.context.get returns the context snapshot', step(async () => {
      const snap = await window.desktop.context.get();
      return { snap };
    }), ({ snap }) => {
      assert.notStrictEqual(snap, undefined);
      assert.notStrictEqual(snap.session, undefined);
      assert.notStrictEqual(snap.client, undefined);
      assert.strictEqual(typeof snap.session.id, 'string');
      assert.strictEqual(snap.session.id.length, 36);   // uuid
      assert.strictEqual(typeof snap.client.platform, 'string');
    });

    test('window.desktop.usage.get returns the usage snapshot', step(async () => {
      const snap = await window.desktop.usage.get();
      return { snap };
    }), ({ snap }) => {
      assert.notStrictEqual(snap, undefined);
      assert.strictEqual(typeof snap.opens, 'number');
      assert.strictEqual(typeof snap.hoursTotal, 'number');
      assert.strictEqual(typeof snap.hoursThisSession, 'number');
    });

    test('window.desktop.remoteConfig.get / refreshNow / onUpdate are functions', step(() => {
      return {
        get: typeof window.desktop.remoteConfig.get,
        refreshNow: typeof window.desktop.remoteConfig.refreshNow,
        onUpdate: typeof window.desktop.remoteConfig.onUpdate,
      };
    }), ({ get, refreshNow, onUpdate }) => {
      assert.strictEqual(get, 'function');
      assert.strictEqual(refreshNow, 'function');
      assert.strictEqual(onUpdate, 'function');
    });

    test('window.desktop.remoteConfig.onUpdate returns an unsub function', step(() => {
      const off = window.desktop.remoteConfig.onUpdate(() => {});
      const offType = typeof off;
      off();
      return offType;
    }), (value) => assert.strictEqual(value, 'function'));
  });
});
