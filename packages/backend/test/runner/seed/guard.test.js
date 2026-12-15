/**
 * The seed's wipe refuses a Firestore it cannot prove is the emulator's: a
 * client bound to the real host before the emulator env was set, and an app
 * emulatorAdmin did not make. Offline: the connect trap is armed in this file's
 * process and each connect or lookup is recorded, so a refusal proves nothing
 * went out.
 */
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { describe, test, withEnv, freePort } = require('@omega.js/backend/test');
const { recordAttempts } = require('../../lib/_connect-attempts.js');
const { emulatorAdmin } = require('../../../dist/test/emulator-admin.js');
const { flushEmulatorFirestore } = require('../../../dist/test/test-accounts.js');

// How long a wipe may take to answer before the case reads it as gone to the network.
const ANSWER_BOUND = 10000;

// A fresh demo project id, one per case.
const demoProject = () => `demo-guard-${crypto.randomBytes(4).toString('hex')}`;

/**
 * A firebase-admin app of this case's own, on a fresh demo project, deleted at the case's end.
 * @param {object} t - The case
 * @returns {{app: object, projectId: string}}
 */
function ownApp(t) {
  const projectId = demoProject();
  const app = admin.initializeApp({ projectId }, `seed-guard-${projectId}`);
  t.after(() => app.delete());
  return { app, projectId };
}

/**
 * The wipe's refusal, or what it did instead: `null` for a wipe that went
 * through, `'unanswered'` for one still going at ANSWER_BOUND.
 * @param {object} app - The app handed to the wipe
 * @returns {Promise<Error|null|string>}
 */
async function wipeOutcome(app) {
  let bound;
  const unanswered = new Promise((resolve) => { bound = setTimeout(() => resolve('unanswered'), ANSWER_BOUND); });
  try {
    return await Promise.race([Promise.resolve().then(() => flushEmulatorFirestore(app)).then(() => null), unanswered]);
  } catch (error) {
    return error;
  } finally {
    clearTimeout(bound);
  }
}

/**
 * Run one step with the process's Firestore host at `host`, or with none. The
 * process is changed and put back: firebase-admin reads the host off it alone.
 * @param {string|undefined} host - The `host:port`, or undefined for the real one
 * @param {Function} fn - The step
 * @returns {*} What the step returns
 */
const onFirestoreHost = (host, fn) => withEnv({ FIRESTORE_EMULATOR_HOST: host }, fn);

describe('the seed\'s Firestore wipe', () => {
  test('refuses a client bound to the real host before the emulator env was set, naming the project, and reaches nothing', async (t) => {
    // The free port's own listen looks its host up, so it is taken before the recording starts.
    const emulatorHost = `127.0.0.1:${await freePort()}`;
    const attempts = recordAttempts(t);
    const projectId = demoProject();
    // emulatorAdmin's own app, so the refusal can only come from the client's binding.
    const made = await emulatorAdmin(projectId, { database: null });
    t.after(() => made.app().delete());
    onFirestoreHost(undefined, () => made.firestore());

    const outcome = await onFirestoreHost(emulatorHost, () => wipeOutcome(made));

    assert.ok(outcome instanceof Error, `the wipe refused, got ${outcome}`);
    assert.match(outcome.message, /Firestore client is bound to the real host/, `the refusal names the client's binding: ${outcome.message}`);
    assert.ok(outcome.message.includes(projectId), `the refusal names ${projectId}: ${outcome.message}`);
    assert.deepStrictEqual(attempts, [], 'the wipe reached nothing');
  });

  test('refuses an app emulatorAdmin did not make, naming the project, and reaches nothing', async (t) => {
    const emulatorHost = `127.0.0.1:${await freePort()}`;
    const attempts = recordAttempts(t);
    const { app, projectId } = ownApp(t);

    const outcome = await onFirestoreHost(emulatorHost, () => {
      app.firestore();
      return wipeOutcome(app);
    });

    assert.ok(outcome instanceof Error, `the wipe refused, got ${outcome}`);
    assert.match(outcome.message, /not made by emulatorAdmin/, `the refusal names the app's maker: ${outcome.message}`);
    assert.ok(outcome.message.includes(projectId), `the refusal names ${projectId}: ${outcome.message}`);
    assert.deepStrictEqual(attempts, [], 'the wipe reached nothing');
  });

  test('a flush the client cannot make fails loud, never passing for a clean slate', async (t) => {
    const emulatorHost = `127.0.0.1:${await freePort()}`;
    const made = await emulatorAdmin(demoProject(), { database: null });
    t.after(() => made.app().delete());

    // An ended client refuses every call at once, offline, as a dead emulator would after its retries.
    const outcome = await onFirestoreHost(emulatorHost, async () => {
      await made.firestore().terminate();
      return wipeOutcome(made);
    });

    assert.ok(outcome instanceof Error, `the flush failed, got ${outcome}`);
    assert.match(outcome.message, /terminated/, `the failure is the client's own: ${outcome.message}`);
  });
});
