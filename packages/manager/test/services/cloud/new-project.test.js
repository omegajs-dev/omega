/**
 * The cloud service on a brand new project, over the stand-in for Google's services: the
 * roles of Google's own accounts and the store of the images a first deploy needs, what
 * Google makes in its own time and the run waits for, and what a wait that is over leaves.
 * Each wait runs on the case's own clock (`throughWaits`).
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { waitForOutput } = require('@omega.js/devkit/test/prompt-streams');
const opener = require('@omega.js/devkit/open');
const jetpack = require('fs-jetpack');
const { googleScopes } = require('@omega.js/config');

const { OPERATIONS } = require('../../../src/config.js');
const { GOOGLE_LIMIT_MS } = require('../../../src/lib/write-when-ready.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone } = require('../../lib/changes.js');
const { readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const {
  DOMAIN, PROJECT, PROJECT_NUMBER, SA_EMAIL, COMPUTE_SA, PUBSUB_SA, EVENTARC_SA, ACT_AS_ROLE, ALL_SERVICES, DEPLOY_RIGHTS, IMAGE_STORE,
  tmpRoot, stagedRoot, brandConfig, fakeFirebase, fakeCf, runService, convergedResponses, imageRegistry, imageStore, clientAsking,
  runOnly, walkDrifted, holds, policyWithout, actAsPolicy, runtimePolicies,
  googleError, serviceOff, atThirdLook, throughWaits,
} = require('../../lib/cloud-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined });

// How a wait that is over names the one command that does the rest
const FINISH = /finish it with npx omega manage --service=cloud$/;

// What a run says when it leaves work to another one
const RUN_AGAIN = /\brerun\b|run (this|it) again|finish it with/i;

// The Admin account a run makes where Firebase made none
const MADE_SA = `firebase-adminsdk@${PROJECT}.iam.gserviceaccount.com`;

/** Google's refusal of a role for an account that is not there, or does not show there yet. */
const noSuchAccount = (email) => () => { throw googleError(`Service account ${email} does not exist.`, 'INVALID_ARGUMENT'); };

/** Its answer when it is asked for the account itself. */
const unknownAccount = () => { throw googleError('Unknown service account', 'NOT_FOUND'); };

/** The policy a run wrote last. */
const lastPolicy = (firebase, method = 'setIamPolicy') => firebase.callsTo(method).at(-1).args.at(-1);

/** An account of Google's with no role yet, which it refuses roles for until the third look. */
const lateForRoles = (account) => ({
  drift: () => ({ getIamPolicy: policyWithout({ email: account }), generateServiceIdentity: {}, setIamPolicy: atThirdLook(noSuchAccount(account)) }),
  settled: ({ firebase }) => assert.deepStrictEqual(DEPLOY_RIGHTS.filter((right) => !holds(lastPolicy(firebase), right)), [], 'every right is in the policy it took'),
});

/** The accounts a run needs right after they are asked for: how the project differs, and what the one run leaves. */
const LATE_ACCOUNTS = {
  'the compute account, for its roles': lateForRoles(COMPUTE_SA),
  'Pub/Sub\'s account, for its roles': lateForRoles(PUBSUB_SA),
  'Eventarc\'s account, for its role': lateForRoles(EVENTARC_SA),
  'the Admin account it made, for its roles and its key': {
    noKey: true,
    drift: () => ({
      listServiceAccounts: [],
      createServiceAccount: { email: MADE_SA },
      setIamPolicy: atThirdLook(noSuchAccount(MADE_SA)),
      getServiceAccountIamPolicy: { bindings: [] },
      setServiceAccountIamPolicy: {},
      createServiceAccountKey: atThirdLook(unknownAccount, () => ({ client_email: MADE_SA })),
    }),
    settled: ({ firebase, brandRoot }) => {
      assert.ok(holds(lastPolicy(firebase), { role: 'roles/firebase.admin', email: MADE_SA }));
      assert.strictEqual(jetpack.read(path.join(brandRoot, '.omega', 'secrets', 'service-account.json'), 'json')?.client_email, MADE_SA);
    },
  },
  'the compute account, for the right to deploy as it': {
    drift: () => {
      const compute = atThirdLook(unknownAccount, () => ({ bindings: [] }));
      return {
        getServiceAccountIamPolicy: runtimePolicies((email) => (email === COMPUTE_SA ? compute() : actAsPolicy([`serviceAccount:${SA_EMAIL}`]))),
        setServiceAccountIamPolicy: {},
      };
    },
    settled: ({ firebase }) => {
      assert.deepStrictEqual(firebase.callsTo('setServiceAccountIamPolicy').map(({ args }) => args[1]), [COMPUTE_SA]);
      assert.ok(holds(lastPolicy(firebase, 'setServiceAccountIamPolicy'), { role: ACT_AS_ROLE, email: SA_EMAIL }));
    },
  },
};

/**
 * Google over a converged project with no Firestore database, whose Firestore API answers from the
 * third call on, as one just turned on does.
 *
 * @param {string[]} on - The APIs that are on before the run
 * @param {object} [options]
 * @param {boolean} [options.neverReady] - Whether Google goes on refusing that API as off instead
 * @returns {{ answer: Function, firebase: object, asked: string[], database: function(): object|null }} What it answers a
 *   request, the real client on it, each call of Firestore, and the database as it stands
 */
function firestoreGoogle(on, { neverReady = false } = {}) {
  const images = imageRegistry(IMAGE_STORE);
  const asked = [];
  let database = null;
  const isOff = () => serviceOff('firestore.googleapis.com');
  const firestore = neverReady ? isOff : atThirdLook(isOff, (url, { method = 'GET' } = {}) => {
    if (url.includes('/operations/')) return { done: true, response: {} };
    if (method === 'GET' && !database) throw googleError('Requested entity was not found.', 'NOT_FOUND');
    if (method !== 'GET') database = { locationId: 'nam5', ...(method === 'PATCH' && { pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED' }) };
    return method === 'POST' ? { name: `projects/${PROJECT}/databases/(default)/operations/op-1` } : { ...database, done: true };
  });

  const answer = (url, options = {}) => {
    const { host, pathname } = new URL(url);
    if (host === 'firestore.googleapis.com') {
      asked.push(`${options.method ?? 'GET'} ${pathname}`);
      return firestore(url, options);
    }
    if (host === 'artifactregistry.googleapis.com') return images.answer(url, options);
    if (host === 'serviceusage.googleapis.com') return { done: true, services: on.map((name) => ({ name: `projects/${PROJECT_NUMBER}/services/${name}` })) };
    return pathname.endsWith(':getIamPolicy') ? convergedResponses().getIamPolicy() : { projectNumber: PROJECT_NUMBER };
  };

  return { answer, firebase: clientAsking(answer), asked, database: () => database };
}

/** What `answer` gives, as the `fetch` the real Google client calls: a refusal is Google's envelope under its status. */
const overFetch = (answer) => async (url, options) => {
  try {
    return Response.json(answer(String(url), options));
  } catch ({ message, status, httpStatus, details }) {
    return Response.json({ error: { message, status, details } }, { status: httpStatus });
  }
};

/** The steps that turn Firestore's API on and make its database. */
const FIRESTORE_STEPS = OPERATIONS.cloud.filter(({ name }) => ['services', 'firestore'].includes(name));

// Google's switch of its sign-in, in a project where nobody has turned it on
const SIGN_IN_OFF = null;
const SIGN_IN_ON = convergedResponses().getIdpConfig;

/** What a domain of Hosting is asked for until Firebase sees its records. */
const DOMAIN_PENDING = {
  verified: false, exists: true, ownershipState: 'OWNERSHIP_PENDING', hostState: 'HOST_UNHOSTED',
  requiredDnsUpdates: [{ domainName: `api.${DOMAIN}`, desired: { records: [{ type: 'TXT', rdata: `hosting-site=${PROJECT}` }] } }],
};

describe('a new project', () => {
  // ─── What a first deploy needs of Google's own accounts ──────────────────────
  test('one with nothing in it gets every API, then its accounts, then every role in one write of the policy', async (t) => {
    captureConsole(t);
    const firebase = fakeFirebase({
      ...convergedResponses(),
      listEnabledServices: [],
      enableServices: {},
      getIamPolicy: { bindings: [] },
      generateServiceIdentity: {},
      setIamPolicy: {},
    });

    const result = await throughWaits(t, () => runOnly('services', firebase));

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firebase.callsTo('enableServices').flatMap(({ args }) => args[1]).sort(), [...ALL_SERVICES].sort());
    assert.deepStrictEqual(firebase.callsTo('generateServiceIdentity').map(({ args }) => args[1]).sort(), ['eventarc.googleapis.com', 'pubsub.googleapis.com']);
    const order = firebase.mutations().map(({ method }) => method);
    assert.strictEqual(order.filter((method) => method === 'setIamPolicy').length, 1);
    assert.ok(order.indexOf('setIamPolicy') > order.lastIndexOf('generateServiceIdentity'), order.join(', '));
    assert.deepStrictEqual(DEPLOY_RIGHTS.filter((right) => !holds(lastPolicy(firebase), right)), []);
  });

  // ─── What Google makes in its own time ───────────────────────────────────────
  for (const [what, { drift, settled, noKey }] of Object.entries(LATE_ACCOUNTS)) {
    test(`Google shows ${what}, only at the third look: one run does it all, and leaves nothing for another`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const brandRoot = noKey ? tmpRoot() : stagedRoot();

      const { firebase, result } = await throughWaits(t, () => walkDrifted(drift(), { brandRoot }));

      assert.strictEqual(result.status, 'success', JSON.stringify(result.failed ?? result.warned));
      settled({ firebase, brandRoot });
      assert.deepStrictEqual(lines.filter((line) => RUN_AGAIN.test(line)), []);
    });
  }

  for (const absent of [COMPUTE_SA, PUBSUB_SA, EVENTARC_SA]) {
    test(`Google never shows ${absent}: the wait ends, names it alone and the command that finishes it, and the later steps run`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);

      const { firebase, result } = await throughWaits(t, () => walkDrifted({
        getIamPolicy: policyWithout({ email: absent }), generateServiceIdentity: {}, setIamPolicy: noSuchAccount(absent),
      }));

      assert.strictEqual(result.status, 'warned', 'so the walk goes on');
      assert.deepStrictEqual(operationsOf(result.warned), ['services']);
      const [{ reason }] = result.warned;
      assert.match(reason, FINISH);
      assert.deepStrictEqual([COMPUTE_SA, PUBSUB_SA, EVENTARC_SA].filter((account) => reason.includes(account)), [absent], reason);
      assert.ok(firebase.callsTo('setIamPolicy').length > 2, 'it was asked again and again');
      assert.ok(firebase.callsTo('getWebAppConfig').length > 0, 'the last step ran');
    });
  }

  test('Google never shows the compute account to deploy as: the wait ends in a warning with the command, and nothing is granted', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const firebase = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: runtimePolicies((email) => (email === COMPUTE_SA ? unknownAccount() : actAsPolicy([`serviceAccount:${SA_EMAIL}`]))),
    });

    const result = await throughWaits(t, () => runOnly('service-account', firebase, { brandRoot: stagedRoot() }));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['service-account']);
    assert.match(result.warned[0].reason, FINISH);
    assert.deepStrictEqual(firebase.mutations(), []);
  });

  test('Google shows the compute account neither for its roles nor to deploy as: it is waited for once, and both steps name the command', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const waits = [];

    const { result } = await throughWaits(t, () => walkDrifted({
      getIamPolicy: policyWithout({ email: COMPUTE_SA }),
      generateServiceIdentity: {},
      setIamPolicy: noSuchAccount(COMPUTE_SA),
      getServiceAccountIamPolicy: runtimePolicies((email) => (email === COMPUTE_SA ? unknownAccount() : actAsPolicy([`serviceAccount:${SA_EMAIL}`]))),
    }), waits);

    assert.strictEqual(waits.reduce((sum, ms) => sum + ms, 0), GOOGLE_LIMIT_MS);
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['services', 'service-account']);
    for (const { operation, reason } of result.warned) assert.match(reason, FINISH, operation);
  });

  // ─── An API that is not ready at once ────────────────────────────────────────
  test('an API this run turned on that refuses twice is asked again, and what it is for is made once', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { firebase, asked, database } = firestoreGoogle(ALL_SERVICES.filter((name) => name !== 'firestore.googleapis.com'));

    const result = await throughWaits(t, () => runService(brandConfig(), { firebase, operations: FIRESTORE_STEPS }));

    assert.strictEqual(result.status, 'success', JSON.stringify(result.failed ?? result.warned));
    assert.ok(asked.length > 3, asked.join(', '));
    assert.strictEqual(database().pointInTimeRecoveryEnablement, 'POINT_IN_TIME_RECOVERY_ENABLED');
    assert.strictEqual(wordsOf(result, 'made').filter((what) => /Firestore database/.test(what)).length, 1);
  });

  test('an API this run turned on that Google never finishes: the read it is for ends its step in a warning with the command, and the later steps run', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { firebase } = firestoreGoogle(ALL_SERVICES.filter((name) => name !== 'firestore.googleapis.com'), { neverReady: true });
    const operations = [...FIRESTORE_STEPS, ...OPERATIONS.cloud.filter(({ name }) => name === 'functions')];

    const result = await throughWaits(t, () => runService(brandConfig(), { firebase, operations }));

    assert.strictEqual(result.failed, undefined);
    assert.strictEqual(result.warned[0].operation, 'firestore');
    assert.match(result.warned[0].reason, /^Google is still turning on firestore\.googleapis\.com; /);
    assert.match(result.warned[0].reason, FINISH);
    assert.deepStrictEqual(wordsOf(result, 'made').filter((what) => /Firestore database/.test(what)), []);
    assert.ok(result.state.functions, 'the step after it ran');
  });

  test('an API Google never finishes that two steps need: the run waits for it once, and both name the command', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { firebase } = firestoreGoogle(ALL_SERVICES.filter((name) => name !== 'firestore.googleapis.com'), { neverReady: true });
    const waits = [];

    // The step stands twice for any two that ask one API
    const result = await throughWaits(t, () => runService(brandConfig(), { firebase, operations: [...FIRESTORE_STEPS, FIRESTORE_STEPS.at(-1)] }), waits);

    assert.strictEqual(waits.reduce((sum, ms) => sum + ms, 0), GOOGLE_LIMIT_MS);
    assert.deepStrictEqual(operationsOf(result.warned), ['firestore', 'firestore']);
    for (const { reason } of result.warned) assert.match(reason, FINISH);
  });

  test('an API that was on before this run is refused at once', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { firebase, asked } = firestoreGoogle(ALL_SERVICES);

    const result = await throughWaits(t, () => runService(brandConfig(), { firebase, operations: FIRESTORE_STEPS }));

    assertRefusedAlone(result, 'firestore', /it is disabled/);
    assert.deepStrictEqual(asked, [...new Set(asked)], 'no call was sent twice');
  });

  test('a run told not to wait, as `omega dev` tells its walk, tells the service\'s own client too: an API it turned on names the command at once', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { answer, asked } = firestoreGoogle(ALL_SERVICES.filter((name) => name !== 'firestore.googleapis.com'));
    t.mock.method(globalThis, 'fetch', overFetch(answer));
    const brandRoot = stagedRoot('{ cloud: { shared: false } }');
    jetpack.write(path.join(brandRoot, '.omega', 'auth', 'google-tokens.json'), { access_token: 'made-up', refresh_token: 'r', expiry: Date.now() + 3_600_000, scopes: googleScopes() });
    const options = { wait: false, env: ownEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' }) };
    const waits = [];

    const result = await throughWaits(t, () => runService(brandConfig(), { brandRoot, options, operations: FIRESTORE_STEPS }), waits);

    assert.deepStrictEqual(waits, []);
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['firestore']);
    assert.match(result.warned[0].reason, FINISH);
    assert.deepStrictEqual(asked, [...new Set(asked)], 'no call was sent twice');
  });

  // ─── The store of the images ─────────────────────────────────────────────────
  const BRAND_RULE = { 'keep-ten': { id: 'keep-ten', action: 'KEEP', mostRecentVersions: { keepCount: 10 } } };
  const { cleanupPolicies: FIREBASE_RULE, ...NO_RULE } = IMAGE_STORE;

  test('a project with no image store gets one, with the rule Firebase itself sets', async (t) => {
    captureConsole(t);
    const images = imageStore(null);

    const { firebase, result } = await walkDrifted(images.responses);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(firebase.callsTo('createImageStore').length, 1);
    assert.strictEqual(images.held().format, 'DOCKER');
    assert.deepStrictEqual(images.held().cleanupPolicies, FIREBASE_RULE);
    assert.ok(!images.held().cleanupPolicyDryRun, 'the rule deletes, it does not only say what it would');
  });

  test('an image store with no rule gets the rule alone', async (t) => {
    captureConsole(t);
    const images = imageStore(NO_RULE);

    const { firebase, result } = await walkDrifted(images.responses);

    assert.deepStrictEqual(ended(result), ['made']);
    assert.deepStrictEqual(firebase.mutations().map(({ method }) => method), ['setImageRule']);
    assert.deepStrictEqual(images.held().cleanupPolicies, FIREBASE_RULE);
  });

  test('an image store with a rule of the brand\'s own is left alone', async (t) => {
    captureConsole(t);
    const { firebase, result } = await walkDrifted(imageStore({ ...NO_RULE, cleanupPolicies: BRAND_RULE }).responses);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firebase.mutations(), []);
  });

  // ─── What a person turns on meanwhile ────────────────────────────────────────
  test('Google sign-in turned on during the wait: the same run asks for the redirect addresses', async (t) => {
    captureConsole(t);
    let signIn = SIGN_IN_OFF;
    const firebase = fakeFirebase({ ...convergedResponses(), getIdpConfig: () => signIn });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => {
      opened.push(url);
      signIn = SIGN_IN_ON;
      return true;
    });
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    const brandRoot = stagedRoot('{ cloud: { shared: false } }');

    const run = runOnly('authentication', firebase, { brandRoot, options: { env: ownEnv(['OMEGA_YES']) } });
    // The step may ask first whether to do it now, as the consent screen does
    await Promise.race(['Set up now?', 'Press Enter to open'].map((text) => waitForOutput(tty.streams, text)));
    if (tty.streams.getRendered().includes('Set up now?')) tty.streams.input.write('\r');
    await tty.answer('Press Enter to open', '\r');
    await tty.answer('Press Enter to open the OAuth client settings', '\r');
    await tty.answer('Origins + redirect URIs configured in the OAuth client?', 'y\r');
    const result = await run;

    assert.strictEqual(result.status, 'success', JSON.stringify(result.warned));
    assert.match(readConfigSource(brandRoot), /oauthRedirectsConfigured: true/);
    assert.match(opened[0], /\/authentication\/providers$/);
    assert.match(opened[1], /\/apis\/credentials\/oauthclient\//);
  });

  // ─── The address of the API ──────────────────────────────────────────────────
  test('with no terminal, an API address Firebase verifies at the third look is served in the same run', async (t) => {
    captureConsole(t);
    let looks = 0;
    const firebase = fakeFirebase({
      ...convergedResponses(),
      checkDomainStatus: () => ((looks += 1) < 3 ? DOMAIN_PENDING : { exists: true, verified: true }),
    });
    const cloudflare = fakeCf();

    const result = await throughWaits(t, () => runOnly('hosting', firebase, { cloudflare }));

    assert.strictEqual(result.status, 'success', JSON.stringify(result.warned));
    assert.deepStrictEqual(result.state.hosting.domains, [{ domain: `api.${DOMAIN}`, status: 'verified' }]);
    assert.strictEqual(cloudflare.mutations().filter(({ body }) => body.type === 'CNAME').at(-1).body.proxied, true, 'and its alias is on the proxy');
  });
});
