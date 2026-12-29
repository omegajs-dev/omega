/**
 * Test: the Cloud Functions a full boot declares, and what each event hands its handler.
 *
 * A function's settings are read where the deploy and the emulator read them, off the
 * manifest the functions library puts on it. Its event goes in as Google sends it, to the
 * declared function itself, over a Firestore of the case's own: which event calls it on a
 * running stack is the emulator suites' (test/events, test/routes).
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree, applyEnv } = require('@omega.js/backend/test');

// The emulator's own switch, since a blocking event's signature is checked with keys fetched from
// Google. The functions library reads it from the process as it loads, so it stands ahead of the rest.
applyEnv({ FIREBASE_DEBUG_MODE: 'true', FIREBASE_DEBUG_FEATURES: JSON.stringify({ skipTokenVerification: true }) });

const { bootFull, KEY_ACCOUNT } = require('../lib/_boot-omega.js');
const { serveOnce, signInRequest } = require('../lib/_handler-cases.js');
const { ownFirestore } = require('../lib/_own-firestore.js');

const REGION = 'europe-west1';
const UID = 'functions-suite-ada';
const EMAIL = 'ada@omegajs-test.dev';
const TIME = '2026-01-01T00:10:00.000Z';

// Each function, by the call that starts it: a schedule by its times, an event by its v2 type
const DECLARED = {
  omega_api: 'request',
  omega_authBeforeCreate: 'providers/cloud.auth/eventTypes/user.beforeCreate',
  omega_authBeforeSignIn: 'providers/cloud.auth/eventTypes/user.beforeSignIn',
  omega_authOnCreate: 'google.firebase.auth.user.v2.created',
  omega_authOnDelete: 'google.firebase.auth.user.v2.deleted',
  omega_notificationsOnWrite: 'google.cloud.firestore.document.v1.written',
  omega_paymentsWebhookOnWrite: 'google.cloud.firestore.document.v1.written',
  omega_paymentsDisputeOnWrite: 'google.cloud.firestore.document.v1.written',
  omega_usersSignupOnWrite: 'google.cloud.firestore.document.v1.written',
  omega_usersDeletionOnWrite: 'google.cloud.firestore.document.v1.written',
  omega_backgroundJobOnWrite: 'google.cloud.firestore.document.v1.written',
  omega_cronDaily: '0 0 * * *',
  omega_cronFrequent: '*/10 * * * *',
};
const NAMES = Object.keys(DECLARED).sort();

// A brand's own handler: it keeps what it was handed, one turn of the event loop late, so an
// answer that did not wait for it comes before `omega.kept`
const KEEPS = `export default async ({ ctx, omega, ...payload }) => {
  await new Promise((resolve) => setImmediate(resolve));
  omega.kept = payload;
};
`;

/** The manifest of each declared function, by name, as it reaches the deploy: plain JSON. */
function manifestOf(omega) {
  return Object.fromEntries(Object.entries(omega.functions).map(([name, fn]) => [name, JSON.parse(JSON.stringify(fn.__endpoint))]));
}

/** One value of every function's manifest, by name. */
function each(omega, read) {
  return Object.fromEntries(Object.entries(manifestOf(omega)).map(([name, endpoint]) => [name, read(endpoint)]));
}

/** The same value for every function. */
const forAll = (value) => Object.fromEntries(NAMES.map((name) => [name, value]));

/** What starts a function, as DECLARED names it. */
function startedBy({ httpsTrigger, blockingTrigger, eventTrigger, scheduleTrigger }) {
  if (httpsTrigger) return 'request';

  return scheduleTrigger?.schedule || (blockingTrigger || eventTrigger).eventType;
}

/**
 * A backend booted in full, over a Firestore of the case's own.
 * @param {object} t - The case
 * @param {object} [options]
 * @param {object} [options.files] - The brand's own handlers, by path
 * @param {object} [options.world] - What the Firestore starts with (_own-firestore.js)
 * @param {boolean} [options.deployed] - Whether it says it is deployed and holds the brand's edge key,
 *   for a case that shows Google starts a function without it: such a backend sends its mails for real
 * @returns {Promise<{ omega: object, own: object }>}
 */
async function ownBackend(t, { files = {}, world, deployed = false } = {}) {
  const own = await ownFirestore(world);
  const omega = bootFull(t);
  omega.firebase.admin = own.admin;
  omega.cwd = writeTree(files, 'omega-functions-');
  if (deployed) {
    Object.assign(omega.options.env, { OMEGA_ENVIRONMENT: 'production', OMEGA_EDGE_KEY: 'made-up-edge-key' });
    // A demo project has no edge key
    omega.config.cloud = { provider: 'firebase', config: { projectId: 'acme-live' } };
  }

  return { omega, own };
}

const SIGN_IN = signInRequest({ uid: UID, email: EMAIL, time: TIME });

/** The event Google sends as notifications/<token> is written: its document before and after. */
function documentEvent({ id, token, before, after }) {
  const place = 'projects/demo-functions/databases/(default)';
  const documentOf = (fields) => ({
    name: `${place}/documents/notifications/${token}`,
    fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { stringValue: value }])),
    createTime: TIME,
    updateTime: TIME,
  });

  return {
    specversion: '1.0',
    id,
    time: TIME,
    type: 'google.cloud.firestore.document.v1.written',
    source: `//firestore.googleapis.com/${place}`,
    subject: `documents/notifications/${token}`,
    datacontenttype: 'application/json',
    project: 'demo-functions',
    database: '(default)',
    namespace: '(default)',
    location: 'nam5',
    document: `notifications/${token}`,
    data: { ...(before && { oldValue: documentOf(before) }), ...(after && { value: documentOf(after) }) },
  };
}

describe('the functions a full boot declares', () => {
  test('thirteen-functions-under-their-names-each-v2-and-started-by-its-own-event', (t) => {
    const omega = bootFull(t);

    assert.deepStrictEqual(each(omega, startedBy), DECLARED);
    assert.deepStrictEqual(each(omega, ({ platform }) => platform), forAll('gcfv2'));
    assert.strictEqual(manifestOf(omega).omega_cronDaily.scheduleTrigger.timeZone, 'Etc/UTC', 'the daily run is at midnight UTC');
  });

  test('each-names-the-region-512-mb-and-the-account-of-the-key-and-the-api-is-open-to-everyone', (t) => {
    const omega = bootFull(t, { resourceZone: REGION });
    const settings = each(omega, ({ region, availableMemoryMb, serviceAccountEmail }) => ({ region, availableMemoryMb, serviceAccountEmail }));

    assert.deepStrictEqual(settings, forAll({ region: [REGION], availableMemoryMb: 512, serviceAccountEmail: KEY_ACCOUNT }));
    assert.deepStrictEqual(manifestOf(omega).omega_api.httpsTrigger.invoker, ['public']);
  });

  test('a-task-function-of-the-brand-is-not-open-to-everyone', (t) => {
    const omega = bootFull(t);
    omega.functions.items = omega.firebase.functions.tasks.onTaskDispatched(() => {});

    assert.strictEqual(manifestOf(omega).items.taskQueueTrigger.invoker ?? null, null, 'whoever may call it is named by the brand alone');
  });

  test('the-blocking-pair-gives-up-after-7-seconds-the-frequent-cron-a-deletion-and-a-background-job-after-540-and-what-waits-for-a-service-after-180-or-300', (t) => {
    const {
      omega_api: api, omega_authBeforeCreate: create, omega_authBeforeSignIn: signIn, omega_authOnDelete: farewell, omega_notificationsOnWrite: push, omega_paymentsWebhookOnWrite: payment, omega_usersSignupOnWrite: signUp, omega_usersDeletionOnWrite: deletion, omega_backgroundJobOnWrite: job, omega_cronDaily: daily, omega_cronFrequent: frequent,
    } = each(bootFull(t), ({ timeoutSeconds }) => timeoutSeconds);

    assert.deepStrictEqual({ api, create, signIn, farewell, push, payment, signUp, deletion, job, daily, frequent }, { api: 300, create: 7, signIn: 7, farewell: 300, push: 180, payment: 300, signUp: 300, deletion: 540, job: 540, daily: 300, frequent: 540 });
  });

  test('with-no-key-file-no-account-is-named-and-the-boot-goes-on', (t) => {
    const omega = bootFull(t, { key: false });

    assert.deepStrictEqual(each(omega, ({ serviceAccountEmail }) => serviceAccountEmail ?? null), forAll(null));
  });

  test('identity-false-leaves-out-the-blocking-pair-alone', (t) => {
    const omega = bootFull(t, { identity: false });

    assert.deepStrictEqual(Object.keys(omega.functions).sort(), NAMES.filter((name) => !name.startsWith('omega_authBefore')));
  });
});

describe('what an event hands its handler', () => {
  test('a-blocking-event-reaches-the-brands-hook-as-user-and-context', async (t) => {
    const { omega } = await ownBackend(t, { files: { 'hooks/auth/before-signin.js': KEEPS }, deployed: true });

    const answer = await serveOnce(omega.functions.omega_authBeforeSignIn, SIGN_IN);

    assert.strictEqual(answer.status, 200, `the sign-in goes through: ${answer.text}`);
    const { user, context } = omega.kept;
    assert.deepStrictEqual([user.uid, user.email, user.providerData[0].providerId], [UID, EMAIL, 'password']);
    assert.deepStrictEqual([context.ipAddress, context.userAgent, context.locale], ['203.0.113.9', 'Mozilla/5.0 (Functions Suite)', 'de-DE']);
    assert.strictEqual(context.additionalUserInfo.providerId, 'password');
    assert.strictEqual('data' in context, false, 'the user is no part of the context');
  });

  test('a-block-thrown-by-that-hook-answers-its-own-status-and-text', async (t) => {
    const blocks = `export default async ({ omega }) => {
      throw new omega.firebase.functions.https.HttpsError('permission-denied', 'Please sign in with Google.');
    };`;
    const { omega } = await ownBackend(t, { files: { 'hooks/auth/before-signin.js': blocks } });

    const { status, text } = await serveOnce(omega.functions.omega_authBeforeSignIn, SIGN_IN);

    assert.strictEqual(status, 403, text);
    assert.deepStrictEqual(JSON.parse(text).error, { message: 'Please sign in with Google.', status: 'PERMISSION_DENIED' });
  });

  test('an-account-event-reaches-on-create-as-user-and-the-events-context', async (t) => {
    const { omega } = await ownBackend(t, {
      files: { 'hooks/auth/on-create.js': KEEPS },
      world: { docs: { 'meta/stats': { users: { total: 0 } } }, authUids: [UID] },
    });

    await omega.functions.omega_authOnCreate({
      specversion: '1.0',
      id: 'account-event',
      time: TIME,
      type: 'google.firebase.auth.user.v2.created',
      source: '//identitytoolkit.googleapis.com/projects/demo-functions',
      subject: `users/${UID}`,
      data: { value: { uid: UID, email: EMAIL, metadata: { createTime: TIME }, providerData: [{ providerId: 'google.com', uid: 'google-ada', email: EMAIL }] } },
    });

    const { user, context } = omega.kept;
    assert.deepStrictEqual([user.uid, user.email], [UID, EMAIL]);
    assert.deepStrictEqual(user.providerData.map(({ providerId }) => providerId), ['google.com']);
    assert.strictEqual(context.eventId, 'account-event');
  });

  test('a-document-event-reaches-its-handler-as-change-and-the-params-of-its-path', async (t) => {
    const { omega, own } = await ownBackend(t, { deployed: true });
    const seen = [];
    // The dispatcher hands this hook, named for the function its process runs as, what it hands the handler
    omega.options.env.FUNCTION_TARGET = 'omega_notificationsOnWrite';
    omega.handlers.omega_notificationsOnWrite = async ({ change, context }, phase) => {
      if (phase === 'pre') seen.push({ before: change.before.data(), after: change.after.data(), params: context.params });
    };

    await omega.functions.omega_notificationsOnWrite(documentEvent({ id: 'made', token: 'token-1', after: { owner: 'ada' } }));
    await omega.functions.omega_notificationsOnWrite(documentEvent({ id: 'changed', token: 'token-1', before: { owner: 'ada' }, after: { owner: 'ben' } }));

    assert.deepStrictEqual(seen, [
      { before: undefined, after: { owner: 'ada' }, params: { token: 'token-1' } },
      { before: { owner: 'ada' }, after: { owner: 'ben' }, params: { token: 'token-1' } },
    ]);
    assert.strictEqual((await own.read('meta/stats')).notifications.total, 1, 'the new document alone is a new subscription');
  });

  test('a-scheduled-call-runs-the-cron-jobs-and-answers-once-they-ended', async (t) => {
    const { omega } = await ownBackend(t, { files: { 'hooks/cron/frequent/keeps.js': KEEPS }, deployed: true });

    const answer = await serveOnce(omega.functions.omega_cronFrequent, {
      path: '/',
      method: 'POST',
      body: {},
      headers: { 'X-CloudScheduler-JobName': 'firebase-schedule-omega_cronFrequent', 'X-CloudScheduler-ScheduleTime': TIME },
    });

    assert.strictEqual(answer.status, 200, answer.text);
    assert.strictEqual(omega.kept?.context.timestamp, TIME, 'the brand\'s job ran, and its context names the scheduled time');
  });
});
