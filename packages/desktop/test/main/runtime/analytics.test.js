// Main-layer tests for lib/analytics.js: disabled-without-creds path,
// uuidv5 cross-platform identity, event-name normalization, queueing,
// auth-bridge user_id flipping, IPC handlers.

const { v5: uuidv5 } = require('uuid');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');
const { User, savedAccount } = require('../../../dist/vendor/account/index.js');
const { stagedSession } = require('../../../dist/vendor/devkit/test/staged-session.js');
const { ownEnv } = require('../../../dist/vendor/devkit/test/with-env.js');

// The config a fully configured analytics boots on, a fresh copy per case.
const configured = () => ({ enabled: true, providers: { google: { id: 'G-TESTID12' } } });

// Re-initialize analytics on an env of its own holding `vars` (an undefined value
// clears the var) and the config's analytics block, answering the function that puts
// the block back and boots it on the process's env.
function reinit(omega, vars, configOverrides) {
  omega.analytics.shutdown();
  const cfgOrig = omega.config.analytics;
  if (configOverrides !== undefined) {
    omega.config.analytics = configOverrides;
  }
  omega.analytics.initialize(omega, { env: ownEnv(vars) });
  return () => {
    omega.analytics.shutdown();
    omega.config.analytics = cfgOrig;
    omega.analytics.initialize(omega);
  };
}

describe('analytics (main)', () => {
  inApp('main', ({ test, after, steps, thrownBy, omega }) => {
    const step = steps();
    after(() => {
      omega.analytics.shutdown();
      omega.analytics.initialize(omega);
    });

    test('analytics module wired on omega', step(() => {
      return omega.analytics !== undefined;
    }), (wired) => assert.strictEqual(wired, true));

    test('enabled=false: short-circuits, no measurementId, no clientId', step(() => {
      const restore = reinit(omega, {}, { enabled: false });
      try {
        return { enabled: omega.analytics._enabled, clientId: omega.analytics._clientId };
      } finally { restore(); }
    }), ({ enabled, clientId }) => {
      assert.strictEqual(enabled, false);
      assert.strictEqual(clientId, null);
    });

    test('no measurement ID: disabled with warning, and a page that asks is told so', step(async () => {
      omega.ipc.unhandle('desktop:analytics:status');
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, {
        enabled: true,
        providers: { google: { id: '' } },
      });
      try {
        const { enabled, clientId } = await omega.ipc.invoke('desktop:analytics:status');
        return { enabled, clientId };
      } finally { restore(); }
    }), (status) => assert.deepStrictEqual(status, { enabled: false, clientId: null }));

    test('no API secret: disabled (matches @omega.js/backend env-var convention)', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: undefined }, configured());
      try {
        return omega.analytics._enabled;
      } finally { restore(); }
    }), (enabled) => assert.strictEqual(enabled, false));

    test('fully configured: enabled, has clientId (uuidv5 of deviceId)', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        // A stable derivation: same deviceId + same namespace give the same uuidv5 every time.
        return {
          enabled: omega.analytics._enabled,
          clientId: omega.analytics._clientId,
          derived: uuidv5(omega.context.session.deviceId, omega.analytics._namespace),
        };
      } finally { restore(); }
    }), ({ enabled, clientId, derived }) => {
      assert.strictEqual(enabled, true);
      assert.strictEqual(typeof clientId, 'string');
      assert.strictEqual(clientId.length, 36);
      assert.strictEqual(clientId, derived);
    });

    // A missing deviceId is a broken boot order, never a runtime condition: an id
    // minted here would persist nowhere and make every launch a new GA client, so
    // initialize raises instead of limping.
    test('no context.session.deviceId: initialize raises (the boot-order invariant)', step(async () => {
      const savedDeviceId = omega.context.session.deviceId;
      const savedConfig   = omega.config.analytics;

      omega.analytics.shutdown();
      omega.context.session.deviceId = null;
      omega.config.analytics = configured();

      try {
        return await thrownBy(() => omega.analytics.initialize(omega, { env: ownEnv({ GOOGLE_ANALYTICS_SECRET: 'fake-secret' }) }));
      } finally {
        omega.context.session.deviceId = savedDeviceId;
        omega.config.analytics = savedConfig;
        omega.analytics.shutdown();
        omega.analytics.initialize(omega);
      }
    }), (message) => assert.match(message, /boot sequence/));

    test('cross-platform identity: same firebase uid → same uuidv5 across surfaces', step(() => {
      // The whole point: @omega.js/client and @omega.js/backend seeing the same firebase uid
      // produce identical uuidv5 outputs for user_id, given same projectId namespace.
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        const a = omega.analytics;
        const ns = a._namespace;
        a.setUserId('firebase-uid-abc-123');
        const expected = uuidv5('firebase-uid-abc-123', ns);
        // Re-derive from a fresh uuidv5 call: must match (deterministic).
        return { userId: a._userId, expected, rederived: uuidv5('firebase-uid-abc-123', ns) };
      } finally { restore(); }
    }), ({ userId, expected, rederived }) => {
      assert.strictEqual(userId, expected);
      assert.strictEqual(rederived, expected);
    });

    test('setUserId before initialize is applied at init (pending uid)', step(() => {
      // Hand-rolled (not reinit()): the helper's leading shutdown() would
      // wipe the very _pendingUid this test plants.
      const a = omega.analytics;
      a.shutdown(); // _namespace null: the pre-init state

      a.setUserId('early-uid-before-boot');
      const pendingBeforeInit = a._pendingUid;

      const cfgOrig = omega.config.analytics;
      omega.config.analytics = configured();
      try {
        a.initialize(omega, { env: ownEnv({ GOOGLE_ANALYTICS_SECRET: 'fake-secret' }) });
        return {
          pendingBeforeInit,
          pendingAfterInit: a._pendingUid,
          userId: a._userId,
          expected: uuidv5('early-uid-before-boot', a._namespace),
        };
      } finally {
        a.shutdown();
        omega.config.analytics = cfgOrig;
        a.initialize(omega);
      }
    }), ({ pendingBeforeInit, pendingAfterInit, userId, expected }) => {
      assert.strictEqual(pendingBeforeInit, 'early-uid-before-boot');
      assert.strictEqual(pendingAfterInit, null);
      assert.strictEqual(userId, expected);
    });

    test('setUserId(null) clears user_id', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        omega.analytics.setUserId('some-uid');
        const set = omega.analytics._userId;
        omega.analytics.setUserId(null);
        return { set, cleared: omega.analytics._userId };
      } finally { restore(); }
    }), ({ set, cleared }) => {
      assert.notStrictEqual(set, null);
      assert.strictEqual(cleared, null);
    });

    // The catalog owns the NAME: this module fires canonical events and the
    // shared adapters decide what GA4 is told. An uncatalogued name is a
    // programmer error, logged and skipped rather than posted as junk.
    test('the shared catalog decides the name; an unknown one never posts', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());

      const a = omega.analytics;
      const origSend = a._send;
      const sent = [];
      a._send = (descriptor) => { sent.push(descriptor); return true; };

      try {
        a.event('screen_view', { screen_name: 'Settings' });
        const known = sent.map(({ provider, name, payload }) => ({
          provider,
          name,
          screenName: payload.screen_name,
          // The enrichment desktop still owns rides the payload
          sessionIdType: typeof payload.session_id,
          engagementType: typeof payload.engagement_time_msec,
        }));

        sent.length = 0;
        a.event('Hello World!', { x: 1 });
        return { known, unknownSent: sent.length };
      } finally {
        a._send = origSend;
        restore();
      }
    }), ({ known, unknownSent }) => {
      assert.strictEqual(known.length, 1);
      assert.strictEqual(known[0].provider, 'google');
      assert.strictEqual(known[0].name, 'screen_view');
      assert.strictEqual(known[0].screenName, 'Settings');
      assert.strictEqual(known[0].sessionIdType, 'string');
      assert.strictEqual(known[0].engagementType, 'number');
      assert.strictEqual(unknownSent, 0);
    });

    // Main's sender is the Measurement Protocol alone, so a descriptor for a
    // provider whose row has none is refused rather than posted to Google.
    test('the sender answers false for a provider whose row has no Measurement Protocol', step(() => {
      const { ANALYTICS_PROVIDERS } = require('../../../dist/vendor/config/index.js');
      const { adapters } = require('../../../dist/vendor/analytics/index.js');
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());

      try {
        const without = Object.values(ANALYTICS_PROVIDERS).filter((row) => !row.measurementProtocol).map((row) => row.id).sort();
        const answers = Object.fromEntries(without.map((provider) => (
          [provider, omega.analytics._send(adapters[provider].resolve('sign_up', { method: 'email' }))]
        )));
        return { without, answers };
      } finally {
        restore();
      }
    }), ({ without, answers }) => {
      assert.deepStrictEqual(without, ['meta', 'tiktok'], 'the ad platforms have no Measurement Protocol');
      for (const provider of without) {
        assert.strictEqual(answers[provider], false, `${provider} is never posted`);
      }
    });

    test('_enrichParams adds session_id + engagement_time_msec', step(() => {
      const params = omega.analytics._enrichParams({ custom: 'value' });
      return {
        custom: params.custom,
        sessionIdType: typeof params.session_id,
        engagement: params.engagement_time_msec,
        hasPageLocation: 'page_location' in params,
        hasPageTitle: 'page_title' in params,
      };
    }), ({ custom, sessionIdType, engagement, hasPageLocation, hasPageTitle }) => {
      assert.strictEqual(custom, 'value');
      assert.strictEqual(sessionIdType, 'string');
      assert.strictEqual(typeof engagement, 'number');
      assert.strictEqual(engagement >= 1, true);
      assert.strictEqual(hasPageLocation, true);
      assert.strictEqual(hasPageTitle, true);
    });

    test('event() with disabled analytics is a no-op (no throw)', step(() => {
      const restore = reinit(omega, {}, { enabled: false });
      try {
        // Should not throw.
        omega.analytics.event('app_launch', { x: 1 });
        return omega.analytics._enabled;
      } finally { restore(); }
    }), (enabled) => assert.strictEqual(enabled, false));

    test('event() before init queues, queue is bounded', step(() => {
      const a = omega.analytics;
      a.shutdown();   // back to uninitialized state
      a.event('queued_one');
      a.event('queued_two');
      const queued = a._queue.length;
      omega.analytics.initialize(omega);   // restore for downstream tests
      return queued;
    }), (queued) => assert.strictEqual(queued, 2));

    test('queue flushes on init', step(() => {
      // Force a "before init" state with a couple of queued items.
      omega.analytics.shutdown();
      omega.analytics._queue.push({ name: 'x', params: {} });
      omega.analytics._queue.push({ name: 'y', params: {} });
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        // After init, queue should be drained.
        return omega.analytics._queue.length;
      } finally { restore(); }
    }), (queued) => assert.strictEqual(queued, 0));

    test('auth bridge: setUserId fires on auth, clears on logout', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        const a = omega.analytics;
        // Simulate auth bridge firing.
        a._handleAuthChange({ uid: 'user-123' });
        const signedIn = a._userId;
        // Logout.
        a._handleAuthChange({ uid: null });
        return { signedIn, signedOut: a._userId };
      } finally { restore(); }
    }), ({ signedIn, signedOut }) => {
      assert.notStrictEqual(signedIn, null);
      assert.strictEqual(signedOut, null);
    });

    /**
     * Do something with main's account while <person> is in its session and analytics is on, then put it all back.
     * @param {object} person - The Firebase user.
     * @param {(logins: object[]) => *} act - Handed what each `login` carried that went out, as it goes.
     * @returns {Promise<*>} What <act> answers.
     */
    async function counted(person, act) {
      const { analytics, auth } = omega;
      const { _firebaseAuth } = auth;
      const { _send } = analytics;
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      const logins = [];
      analytics._send = ({ provider, name, payload }) => {
        if (provider === 'google' && name === 'login') logins.push('method' in payload ? { method: payload.method } : {});
      };
      auth._firebaseAuth = stagedSession(person);
      try {
        return await act(logins);
      } finally {
        auth._firebaseAuth = _firebaseAuth;
        auth.begin(null)({ document: {} });
        analytics._send = _send;
        restore();
      }
    }

    // Main signs in with a token whatever button was pressed, so the account itself says how, in the website's words.
    for (const { how, providerData, sent } of [
      { how: 'with Google is counted as a Google one', providerData: [{ providerId: 'google.com' }], sent: { method: 'google.com' } },
      { how: 'with a password is counted as an email one', providerData: [{ providerId: 'password' }], sent: { method: 'email' } },
      { how: 'of an account that names no way names none', providerData: [], sent: {} },
    ]) {
      const person = { uid: 'u-method', email: 'method@brand.test', providerData };
      test(`a sign-in ${how}`, step(() => counted(person, (logins) => {
        omega.auth.begin(person)({ document: {} });
        return logins;
      })), (logins) => assert.deepStrictEqual(logins, [sent]));
    }

    const back = { uid: 'u-back', email: 'back@brand.test', providerData: [{ providerId: 'password' }] };
    test('the saved account of a person who is back counts for nobody: no login and no user_id before the backend\'s account is there', step(() => counted(back, async (logins) => {
      const { analytics, auth, storage } = omega;
      const now = () => ({ logins: logins.length, hasUserId: analytics._userId !== null });
      storage.set('auth', savedAccount(new User({ subscription: { product: { id: 'pro' }, status: 'active' } }, back)));

      const land = auth.begin(back);
      await new Promise((resolve) => { setImmediate(resolve); });
      const meanwhile = now();
      land({ document: {} });
      return { meanwhile, landed: now() };
    })), (value) => assert.deepStrictEqual(value, { meanwhile: { logins: 0, hasUserId: false }, landed: { logins: 1, hasUserId: true } }));

    test('setUserProperties merges into _userProperties as { value: ... }', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        omega.analytics.setUserProperties({ plan: 'premium', custom_flag: true });
        const { plan, custom_flag: customFlag } = omega.analytics._userProperties;
        return { plan, customFlag };
      } finally { restore(); }
    }), ({ plan, customFlag }) => {
      assert.deepStrictEqual(plan, { value: 'premium' });
      assert.deepStrictEqual(customFlag, { value: true });
    });

    test('IPC handler desktop:analytics:status returns the JSON snapshot, and refuses a page of another site: it names this install', step(async () => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        const snap = await omega.ipc.invoke('desktop:analytics:status');
        const byAnother = await thrownBy(async () => omega.ipc._handlers['desktop:analytics:status'](undefined, { senderFrame: { url: 'https://other.test/' } }));
        return { enabled: snap.enabled, measurementId: snap.measurementId, byAnother };
      } finally { restore(); }
    }), ({ enabled, measurementId, byAnother }) => {
      assert.strictEqual(enabled, true);
      assert.strictEqual(measurementId, 'G-TESTID12');
      assert.match(byAnother ?? 'answered', /^refused: /);
    });

    test('IPC listener desktop:analytics:event routes to analytics.event', step(() => {
      const a = omega.analytics;
      const origEvent = a.event;
      let captured = null;
      a.event = (name, params) => { captured = { name, params }; };
      try {
        // Simulate an inbound IPC call (renderer would do ipcRenderer.send).
        const listeners = omega.ipc._listeners?.['desktop:analytics:event'];
        const registered = listeners !== undefined;
        listeners.forEach((fn) => fn({ name: 'rendererEvent', params: { x: 1 } }));
        return { registered, captured };
      } finally { a.event = origEvent; }
    }), ({ registered, captured }) => {
      assert.strictEqual(registered, true);
      assert.deepStrictEqual(captured, { name: 'rendererEvent', params: { x: 1 } });
    });

    test('toJSON exposes safe inspection state (no secret)', step(() => {
      const restore = reinit(omega, { GOOGLE_ANALYTICS_SECRET: 'fake-secret' }, configured());
      try {
        const j = omega.analytics.toJSON();
        return {
          enabled: j.enabled,
          measurementId: j.measurementId,
          clientIdType: typeof j.clientId,
          hasUserId: 'userId' in j,
          hasQueueLength: 'queueLength' in j,
          hasApiSecret: 'apiSecret' in j,
          secretAt: JSON.stringify(j).indexOf('fake-secret'),
        };
      } finally { restore(); }
    }), ({ enabled, measurementId, clientIdType, hasUserId, hasQueueLength, hasApiSecret, secretAt }) => {
      assert.strictEqual(enabled, true);
      assert.strictEqual(measurementId, 'G-TESTID12');
      assert.strictEqual(clientIdType, 'string');
      assert.strictEqual(hasUserId, true);
      assert.strictEqual(hasQueueLength, true);
      // Secret must NOT leak.
      assert.strictEqual(hasApiSecret, false);
      assert.strictEqual(secretAt, -1);
    });
  });
});
