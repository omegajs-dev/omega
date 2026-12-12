/**
 * Build-layer test: background's notes commands (src/assets/js/components/background/notes.js).
 *
 * The handlers ride the REAL messenger (@omega.js/extension/lib/messaging), handed each
 * message through a `chrome.runtime` that records its one listener, as the browser would.
 *
 * Two narrow stubs, each a dependency a build-layer run cannot provide
 * (@omega.js/manager/docs/extension/test-framework.md, exception 2): background's
 * `omega.request` (a real call needs extended mode and a signed-in session), and its
 * auth and action badge (they exist only in a service worker). The boot layer covers
 * the wired path in the real packaged extension (test/boot/notes-count.test.js).
 */
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');

const NOTES_MODULE = path.join(__dirname, '..', '..', 'src', 'assets', 'js', 'components', 'background', 'notes.js');

// Load the real Messaging against a runtime that records its listener
function loadMessaging() {
  const extensionPath = require.resolve('@omega.js/extension/lib/extension');
  const messagingPath = require.resolve('@omega.js/extension/lib/messaging');
  const listeners = [];

  global.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      sendMessage: async () => undefined,
    },
  };
  delete require.cache[extensionPath];
  delete require.cache[messagingPath];

  const Messaging = require(messagingPath);
  const cleanup = () => {
    delete global.chrome;
    delete require.cache[extensionPath];
    delete require.cache[messagingPath];
  };

  return { Messaging, listeners, cleanup };
}

// Background's instance as registerNotes reads it, plus what the test records
function setup({ authenticated, notes = [] }) {
  const { Messaging, listeners, cleanup } = loadMessaging();
  const { registerNotes } = require(NOTES_MODULE);
  const calls = [];
  const badges = [];
  const authListeners = [];

  const omega = {
    messenger: new Messaging({ sender: 'background' }),
    auth: {
      user: { authenticated },
      listen: (callback) => authListeners.push(callback),
    },
    extension: {
      action: { setBadgeText: ({ text }) => badges.push(text) },
    },
    request: async (url, options = {}) => {
      calls.push({ url, method: options.method || 'GET', body: options.body });

      if (options.method === 'POST') {
        return { note: { id: 'new', text: options.body.text } };
      }
      if (options.method === 'DELETE') {
        return { id: options.body.id };
      }
      return { notes };
    },
  };

  const parse = async (html) => `parsed:${html}`;

  registerNotes({ omega, parse });

  // Hand one message to the runtime listener; resolve with its answer, or
  // with the listener's own return when it declined the message
  const send = (message) => new Promise((resolve) => {
    const kept = listeners[0]({ destination: 'background', ...message }, {}, resolve);

    if (kept !== true) {
      resolve({ declined: true });
    }
  });

  return { omega, send, calls, badges, authListeners, cleanup };
}

describe('background notes commands over the real messenger', () => {
  test('signed out: notes:count answers 0 without calling the API, and notes:list refuses', async () => {
    const { send, calls, cleanup } = setup({ authenticated: false });
    try {
      assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 0 });
      assert.deepStrictEqual(await send({ command: 'notes:list' }), { ok: false, error: 'Sign in to use notes.' });
      assert.strictEqual(calls.length, 0);
    } finally {
      cleanup();
    }
  });

  test('signed in: the first notes:count lists once, the next answers from the cache, and the badge follows', async () => {
    const { send, calls, badges, cleanup } = setup({ authenticated: true, notes: [{ id: 'a' }, { id: 'b' }] });
    try {
      assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 2 });
      assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 2 });

      assert.deepStrictEqual(calls, [{ url: '/notes?limit=100', method: 'GET', body: undefined }]);
      assert.strictEqual(badges[badges.length - 1], '2');
    } finally {
      cleanup();
    }
  });

  test('notes:create posts the offscreen-parsed text and moves the count up; notes:delete moves it down', async () => {
    const { send, calls, badges, cleanup } = setup({ authenticated: true, notes: [{ id: 'a' }] });
    try {
      await send({ command: 'notes:count' });

      const created = await send({ command: 'notes:create', payload: { text: '<b>hi</b>' } });
      assert.deepStrictEqual(created, { ok: true, note: { id: 'new', text: 'parsed:<b>hi</b>' } });
      assert.deepStrictEqual(calls[1], { url: '/notes', method: 'POST', body: { text: 'parsed:<b>hi</b>' } });
      assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 2 });

      assert.deepStrictEqual(await send({ command: 'notes:delete', payload: { id: 'a' } }), { ok: true, id: 'a' });
      assert.deepStrictEqual(calls[2], { url: '/notes', method: 'DELETE', body: { id: 'a' } });
      assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 1 });
      assert.strictEqual(badges[badges.length - 1], '1');

      // No list beyond the first: create and delete moved the cache
      assert.strictEqual(calls.filter((call) => call.method === 'GET').length, 1);
    } finally {
      cleanup();
    }
  });

  test('a payload that is not a non-empty string is refused before any call', async () => {
    const { send, calls, cleanup } = setup({ authenticated: true });
    try {
      const created = await send({ command: 'notes:create', payload: { text: 42 } });
      const deleted = await send({ command: 'notes:delete', payload: { id: '  ' } });

      assert.strictEqual(created.ok, false);
      assert.ok(created.error.includes('"text"'), `expected ${JSON.stringify(created.error)} to include ${JSON.stringify('"text"')}`);
      assert.strictEqual(deleted.ok, false);
      assert.ok(deleted.error.includes('"id"'), `expected ${JSON.stringify(deleted.error)} to include ${JSON.stringify('"id"')}`);
      assert.strictEqual(calls.length, 0);
    } finally {
      cleanup();
    }
  });

  test('a sign-out drops the cached count and clears the badge', async () => {
    const { omega, send, badges, authListeners, cleanup } = setup({ authenticated: true, notes: [{ id: 'a' }] });
    try {
      await send({ command: 'notes:count' });
      assert.strictEqual(badges[badges.length - 1], '1');

      omega.auth.user = { authenticated: false };
      authListeners.forEach((callback) => callback({ user: omega.auth.user }));

      assert.strictEqual(badges[badges.length - 1], '');
      assert.deepStrictEqual(await send({ command: 'notes:count' }), { ok: true, count: 0 });
    } finally {
      cleanup();
    }
  });

  test('commands it does not own, and messages addressed elsewhere, are left alone', async () => {
    const { send, cleanup } = setup({ authenticated: true });
    try {
      assert.deepStrictEqual(await send({ command: 'omega:syncAuth' }), { declined: true });
      assert.deepStrictEqual(await send({ command: 'toString' }), { declined: true });
      assert.deepStrictEqual(await send({ command: 'notes:count', destination: 'popup' }), { declined: true });
    } finally {
      cleanup();
    }
  });
});
