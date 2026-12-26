// Which sign-in service the background worker talks to, by what its build is for: the auth emulator
// in a testing and in a development build, on the port its `config.dev.ports` names, and never in a
// production build, though the worker is told of that port too. Each is a real build with its real
// worker in a real Chrome, signed in as a person does. A local server stands in the emulator's
// place and tells what it was asked; the run's offline switch keeps every build off Google's own.

const assert = require('node:assert/strict');
const { describe, test, before, after, happensWithin, SPAWN_TIMEOUT } = require('@omega.js/extension/test');
const { chromeMissing } = require('../../../dist/vendor/devkit/test/browser.js');
const { answerOf } = require('../../../dist/vendor/devkit/test/sign-in-trips.js');
const { omegaExtension } = require('../../lib/_omega-extension.js');
const { identityServer, startSignIn, signIn, BRAND } = require('../../lib/_identity-server.js');

// Notes each address the worker asks, the Firebase SDK's among them: every call is passed on.
const NOTES_REQUESTS = `
globalThis.asked = [];
const { fetch } = globalThis;
globalThis.fetch = (address, ...rest) => {
  asked.push(address.url ?? String(address));
  return fetch(address, ...rest);
};
omega.initialize();
`;

// The same, but a worker that starts once `isUnnamed` is stored is not told of the emulator's port.
const LOSES_PORT = NOTES_REQUESTS.replace('omega.initialize();', `
chrome.storage.local.get('isUnnamed').then(({ isUnnamed }) => {
  if (isUnnamed) delete omega.config.dev.ports.auth;
  omega.initialize();
});`);

// Counts the sign-ins the worker is done with, however each one ended: every call is passed on.
const COUNTS = `
globalThis.ended = 0;
const { finishSignIn } = omega.auth;
omega.auth.finishSignIn = async (address) => {
  try { return await finishSignIn.call(omega.auth, address); } finally { globalThis.ended += 1; }
};
omega.initialize();
`;

const BUILDS = [
  { environment: 'testing', emulated: true },
  { environment: 'development', emulated: true },
  { environment: 'production', emulated: false },
];

describe('the auth emulator and the background worker', { skip: chromeMissing(__dirname) }, () => {
  let identity;
  before(async () => { identity = await identityServer(); });
  after(() => identity?.close());

  for (const { environment, emulated } of BUILDS) {
    test(`a ${environment} build ${emulated ? 'signs in to the emulator, on the port it was told of' : 'never asks the emulator'}`, async (t) => {
      const token = `a-token-of-${environment}`;
      const extension = await omegaExtension({ ...BRAND, ports: identity.ports, top: COUNTS, environment });
      t.after(() => extension.close());

      await extension.visit(t, answerOf(await startSignIn(t, extension), { token }));
      await t.waitFor(async () => assert.ok(await extension.inWorker(() => globalThis.ended) > 0, 'the worker never finished the sign-in'), { timeout: SPAWN_TIMEOUT });

      assert.deepStrictEqual(identity.tokens().filter((asked) => asked === token), emulated ? [token] : []);
      assert.strictEqual(await extension.inWorker(() => omega.auth.user.authenticated), emulated);
    });
  }

  test('a development build whose map names no emulator port holds no Firebase sign-in: a custom token is refused, and nothing asks the live project', async (t) => {
    const { hosting } = identity.ports;
    const extension = await omegaExtension({ ...BRAND, ports: { hosting }, top: NOTES_REQUESTS, environment: 'development' });
    t.after(() => extension.close());

    const isRefused = await extension.inWorker(() => omega.auth.signInWithCustomToken('a-token').then(() => false, () => true));
    const { holds, asked } = await extension.inWorker(() => ({ holds: Boolean(omega.auth._firebaseAuth), asked: globalThis.asked }));

    assert.deepStrictEqual({ isRefused, holds, live: asked.filter((address) => address.includes('googleapis.com')) }, { isRefused: true, holds: false, live: [] });
  });

  // Firebase asks its project about a saved session as it starts
  test('a development build that has lost its emulator port leaves the session it kept alone: nobody is signed in, and nothing asks the live project about it', async (t) => {
    const extension = await omegaExtension({ ...BRAND, ports: identity.ports, top: LOSES_PORT, environment: 'development' });
    t.after(() => extension.close());
    await signIn(t, extension);
    await extension.inWorker(async () => { await chrome.storage.local.set({ isUnnamed: true }); });
    await extension.stopWorker(t);

    // A message wakes the next worker, which waits until it is attached
    const woken = extension.openPage(t, 'popup').then((popup) => popup.run(async () => {
      await omega.messenger.send({ destination: 'background', command: 'nobody-answers' });
    }));
    await extension.attachWorker();
    await woken;
    await t.waitFor(async () => assert.strictEqual(await extension.inWorker(() => omega.auth.state !== null), true), { timeout: SPAWN_TIMEOUT });

    const asksLive = async () => assert.ok(await extension.inWorker(() => globalThis.asked.some((address) => address.includes('googleapis.com'))));
    assert.strictEqual(await happensWithin(t, asksLive, { timeout: 750, interval: 1 }), false);
    assert.strictEqual(await extension.inWorker(() => omega.auth.user.uid), null);
  });
});
