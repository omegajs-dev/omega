// The ONE messaging lane (lib/messaging.js): every context, background included,
// builds its messenger with its own name as the sender, and the auth sync between
// background and the page contexts rides it. The class runs between a real worker and
// a real popup, over Chrome's own runtime messages; source pins hold the wiring of
// the context modules. A worker case builds its messenger under a name of its own,
// so no other case's messages reach it.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, before, after, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const read = (...segments) => fs.readFileSync(path.join(SRC, ...segments), 'utf8');

// Every context, and the file that names it
const PAGE_CONTEXTS = ['popup', 'options', 'sidepanel', 'page'];
const BASE_CONTEXTS = ['background', 'content', 'offscreen'];

// In the page: send `command` to `destination` through the popup's own messenger, and
// answer the reply, the word `nothing` for none.
const send = async (destination, command) => (await omega.messenger.send({ destination, command })) ?? 'nothing';

// In the page: the same, left pending under `window.sent[command]` until its reply arrives.
const sendAside = (destination, command) => {
  window.sent = window.sent || {};
  window.sent[command] = 'pending';
  omega.messenger.send({ destination, command }).then((answer) => { window.sent[command] = answer ?? 'nothing'; });
};

describe('lib/messaging: a real worker and a real popup', { skip: chromeMissing(__dirname) }, () => {
  let extension;
  before(async () => { extension = await omegaExtension(); });
  after(() => extension?.close());

  /**
   * Build the worker messenger `name`, whose handler notes every command it hears,
   * answers `mine` late, throws on `broken` and claims nothing else.
   */
  const listenAs = (name) => extension.inWorker((sender) => {
    const messenger = new omega.messenger.constructor({ sender });
    const box = { messenger, heard: [], holds: {} };
    (globalThis.boxes ||= {})[sender] = box;
    box.off = messenger.onMessage((message, _sender, sendResponse) => {
      box.heard.push(message.command);
      if (message.command === 'broken') throw new Error('handler broke');
      if (message.command !== 'mine') return false;
      setTimeout(() => sendResponse({ ok: true }), 20);
      return true;
    });
  }, name);

  // Hold the worker messenger `name` until `settle(name, hold, how)`.
  const holdAs = (name, hold) => extension.inWorker((sender, key) => {
    const box = boxes[sender];
    box.messenger.holdUntil(new Promise((resolve, reject) => { box.holds[key] = { resolve, reject }; }));
  }, name, hold);
  const settle = (name, hold, how = 'resolve') => extension.inWorker(async (sender, key, way) => {
    boxes[sender].holds[key][way](new Error('restore failed'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }, name, hold, how);

  const heard = (name) => extension.inWorker((sender) => boxes[sender].heard, name);
  const unhandled = () => extension.inWorker(() => globalThis.unhandled);
  // The popup's pending sends, once none of `commands` is pending.
  const settled = async (t, popup, commands) => {
    await t.waitFor(async () => assert.ok((await popup.run((names) => names.every((name) => window.sent[name] !== 'pending'), commands)), 'an answer is pending'), { timeout: SPAWN_TIMEOUT });
    return popup.run(() => window.sent);
  };

  test('send() carries the sender, and resolves with the receiver\'s answer to the one message it heard', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await extension.inWorker(() => {
      globalThis.received = [];
      omega.messenger.onMessage((message, _sender, sendResponse) => {
        if (message.command !== 'ping') return;
        received.push(message);
        sendResponse({ answered: message.command });
      });
    });

    const answer = await popup.run(() => omega.messenger.send({ destination: 'background', command: 'ping', payload: { a: 1 } }));

    assert.deepStrictEqual(answer, { answered: 'ping' });
    assert.deepStrictEqual(await extension.inWorker(() => received), [{ sender: 'popup', destination: 'background', command: 'ping', payload: { a: 1 } }]);
    // The sender is validated
    const threw = await popup.run(() => { try { new omega.messenger.constructor({}); return null; } catch (error) { return error.message; } });
    assert.match(threw, /init\.sender/);
  });

  test('onMessage handlers get the messages addressed to this context, a broadcast, or no one', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    const other = await extension.openPage(t, 'popup');
    const listen = () => {
      window.heard = [];
      omega.messenger.onMessage((message) => { window.heard.push(message.command); });
    };
    await popup.run(listen);

    await extension.inWorker(async () => {
      const { BROADCAST } = omega.messenger.constructor;
      await omega.messenger.send({ destination: 'popup', command: 'mine' });
      await omega.messenger.send({ destination: BROADCAST, command: 'everyone' });
      await chrome.runtime.sendMessage({ command: 'raw' });
    });
    // A page's message to background also reaches every other open page: it is not theirs
    await other.run(send, 'background', 'not-a-popup-command');
    await other.run(send, 'popup', 'last');

    assert.deepStrictEqual(await popup.run(() => window.heard), ['mine', 'everyone', 'raw', 'last']);
  });

  // What a message carries can be a sign-in's token, and a console is what a person copies when they ask for help.
  test('a message nobody is there for is one line in the log with its receiver and its command, and nothing it carried', async () => {
    const before = extension.workerLines().length;

    await extension.inWorker(async () => { await omega.messenger.send({ destination: 'popup', command: 'unheard', payload: { token: 'a-token-1' } }); });

    const said = (await extension.workerConsole()).slice(before);
    const told = said.filter((line) => line.includes('unheard'));
    assert.strictEqual(told.length, 1, JSON.stringify(said));
    assert.ok(told[0].includes('popup'), told[0]);
    assert.deepStrictEqual(said.filter((line) => line.includes('a-token-1')), []);
  });

  test('a handler returning true keeps the channel open for an async answer; the unsubscribe removes it', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('async-answer');

    assert.deepStrictEqual(await popup.run(send, 'async-answer', 'mine'), { ok: true });

    await extension.inWorker(() => { boxes['async-answer'].off(); });
    assert.strictEqual(await popup.run(send, 'async-answer', 'mine'), 'nothing');
    assert.deepStrictEqual(await heard('async-answer'), ['mine']);
  });

  test('holdUntil delays dispatch until the promise settles, keeping the channel open meanwhile', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('held');
    await holdAs('held', 'restore');

    await popup.run(sendAside, 'held', 'mine');
    // A second context's answered round trip is later than the held message's arrival.
    await popup.run(send, 'nobody-home', 'flush');
    assert.deepStrictEqual(await heard('held'), []);
    assert.strictEqual(await popup.run(() => window.sent.mine), 'pending');

    await settle('held', 'restore');
    assert.deepStrictEqual(await settled(t, popup, ['mine']), { mine: { ok: true } });

    // Released: the next message is dispatched at once
    await popup.run(send, 'held', 'after');
    assert.deepStrictEqual(await heard('held'), ['mine', 'after']);
  });

  test('holdUntil: a message for another context is turned away before the hold, never queued', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('turns-away');
    await holdAs('turns-away', 'restore');

    // Nobody else is there, so the send settles while the hold stands only if nothing queued it.
    await popup.run(sendAside, 'nobody-home', 'omega:signOut');
    assert.deepStrictEqual(await settled(t, popup, ['omega:signOut']), { 'omega:signOut': 'nothing' });

    await settle('turns-away', 'restore');
    assert.deepStrictEqual(await heard('turns-away'), []);
  });

  test('holdUntil: a held message no handler claims is answered with nothing; a claimed one is left to its handler', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('claims');
    await holdAs('claims', 'restore');
    await popup.run(sendAside, 'claims', 'nobody');
    await popup.run(sendAside, 'claims', 'mine');
    assert.deepStrictEqual(await popup.run(() => window.sent), { nobody: 'pending', mine: 'pending' });

    await settle('claims', 'restore');

    assert.deepStrictEqual(await settled(t, popup, ['nobody', 'mine']), { nobody: 'nothing', mine: { ok: true } });
  });

  test('holdUntil: a second hold replaces the first, and the first settling releases nothing', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('replaced');
    await holdAs('replaced', 'first');
    await holdAs('replaced', 'second');

    await popup.run(sendAside, 'replaced', 'held');
    await popup.run(send, 'nobody-home', 'flush');
    await settle('replaced', 'first');
    assert.deepStrictEqual(await heard('replaced'), []);

    // Still held by the second: a new message waits too
    await popup.run(sendAside, 'replaced', 'later');
    await popup.run(send, 'nobody-home', 'flush');
    assert.deepStrictEqual(await heard('replaced'), []);

    await settle('replaced', 'second');
    assert.deepStrictEqual(await settled(t, popup, ['held', 'later']), { held: 'nothing', later: 'nothing' });
    assert.deepStrictEqual(await heard('replaced'), ['held', 'later']);
  });

  test('holdUntil: a rejected promise still releases the held messages, and leaves no unhandled rejection', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('rejected');
    await holdAs('rejected', 'restore');
    await popup.run(sendAside, 'rejected', 'notes:count');
    await popup.run(send, 'nobody-home', 'flush');

    await settle('rejected', 'restore', 'reject');

    assert.deepStrictEqual(await settled(t, popup, ['notes:count']), { 'notes:count': 'nothing' });
    assert.deepStrictEqual(await unhandled(), []);

    // Released for good
    await popup.run(send, 'rejected', 'after');
    assert.deepStrictEqual(await heard('rejected'), ['notes:count', 'after']);
  });

  test('holdUntil: a handler that throws on a held message still answers it, with no unhandled rejection', async (t) => {
    const popup = await extension.openPage(t, 'popup');
    await listenAs('throws');
    await holdAs('throws', 'restore');
    await popup.run(sendAside, 'throws', 'broken');
    await popup.run(send, 'nobody-home', 'flush');

    await settle('throws', 'restore');

    assert.deepStrictEqual(await settled(t, popup, ['broken']), { broken: 'nothing' });
    assert.deepStrictEqual(await heard('throws'), ['broken']);
    assert.deepStrictEqual(await unhandled(), []);
  });
});

describe('lib/messaging: every context\'s own sender, and the auth lane on it (source pins)', () => {
  test('contextMembers builds the one Messaging, and every context names itself (source pin)', () => {
    assert.strictEqual(read('omega.js').includes('messenger: new Messaging({ sender: name }),'), true);
    // Both classes take the members from that one home
    assert.strictEqual(read('omega.js').includes('Object.assign(this, contextMembers(name));'), true);
    assert.strictEqual(read('page-context.js').includes('Object.assign(this, contextMembers(name));'), true);

    for (const name of PAGE_CONTEXTS) {
      assert.strictEqual(read(`${name}.js`).includes(`new Omega('${name}')`), true);
    }
    for (const name of BASE_CONTEXTS) {
      assert.strictEqual(read(`${name}.js`).includes(`super('${name}');`), true);
    }
  });

  test('the auth lane rides the messenger: no raw runtime messaging, no service-worker postMessage (source pin)', () => {
    const helpers = read('lib', 'auth-helpers.js');
    const backgroundAuth = read('lib', 'background-auth.js');

    for (const source of [helpers, backgroundAuth]) {
      assert.strictEqual(source.includes('runtime.sendMessage'), false);
      assert.strictEqual(source.includes('runtime.onMessage'), false);
      assert.strictEqual(source.includes('postMessage'), false);
      assert.strictEqual(source.includes('clients.matchAll'), false);
    }

    assert.strictEqual(helpers.includes("omega.messenger.send({\n      destination: 'background',\n      command: 'omega:syncAuth',"), true);
    assert.strictEqual(helpers.includes("omega.messenger.send({ destination: 'background', command: 'omega:signOut' })"), true);
    assert.strictEqual(helpers.includes('omega.messenger.onMessage('), true);
    assert.strictEqual(backgroundAuth.includes('this.omega.messenger.onMessage('), true);
    assert.strictEqual(backgroundAuth.includes("destination: Messaging.BROADCAST, command: 'omega:signOut'"), true);
    assert.strictEqual(backgroundAuth.includes("destination: Messaging.BROADCAST, command: 'omega:signInWithToken'"), true);
  });
});
