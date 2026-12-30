/**
 * FirebaseAPI tests: the poller's two endings, a terminal failure (the
 * operation reported an error, or the caller has no notion of "still running")
 * and a KNOWN-PENDING state (a hosting custom-domain claim runs until DNS
 * verification lands, which is normal), what a call says whose API Google never
 * finishes turning on, then what each read takes for "not there", then the two
 * organization calls: where a project sits, and the move into another organization.
 *
 * Every test drives the real class with a stubbed `request` (the one seam
 * that would touch the network).
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');

const { refusedCall } = require('@omega.js/config');
const { change } = require('../../../src/lib/change.js');
const { GOOGLE_LIMIT_MS } = require('../../../src/lib/write-when-ready.js');
const { FirebaseAPI } = require('../../../src/services/cloud/lib/firebase-api.js');
const { googleError, serviceOff, throughWaits } = require('../../lib/cloud-fixture.js');

const OP_NAME = 'projects/fixture-proj/sites/fixture-proj/operations/op-1';

/** A client whose every request is answered from `responses` (a queue or fn). */
function stubbedApi(responder) {
  const api = new FirebaseAPI({ clientId: 'x', clientSecret: 'y' });
  api.calls = [];
  api.request = async (url, options = {}) => {
    api.calls.push({ url, method: options.method || 'GET', ...(options.body ? { body: JSON.parse(options.body) } : {}) });
    return responder(url, options);
  };
  return api;
}

const ORGANIZATION = '123456789';
const RESOURCE_MANAGER = 'https://cloudresourcemanager.googleapis.com';

/** Each read of a thing that may not be there: what it answers then, and what it is asked beside the project. */
const READS = {
  getProject: { absent: null },
  listOrganizations: { absent: [] },
  getGcpProject: { absent: null },
  isServiceEnabled: { absent: false, asked: ['fcm.googleapis.com'] },
  listServiceAccounts: { absent: [] },
  getProjectBillingInfo: { absent: null },
  listBrands: { absent: [] },
  getAuthenticatedEmail: { absent: null },
  getIdentityConfig: { absent: null },
  getIdpConfig: { absent: null, asked: ['google.com'] },
  getFirestoreDatabase: { absent: null },
  listRealtimeDatabases: { absent: [] },
  getStorageBucket: { absent: null },
  getImageStore: { absent: null },
  getCustomDomain: { absent: null, asked: ['fixture-proj', 'api.fixture.test'] },
};

const REFUSED = [
  googleError('Requested entity was not found.', 'NOT_FOUND'),
  googleError('The caller does not have permission', 'PERMISSION_DENIED'),
];

// What a request may end on that says nothing of the thing asked for
const NO_ANSWER = [
  googleError('Internal error encountered.', 'INTERNAL'),
  googleError('Quota exceeded for quota metric \'Read requests\'.', 'RESOURCE_EXHAUSTED'),
  new TypeError('fetch failed'),
  // The sign-in was never given the permission, as the Google client words it
  refusedCall(googleError('Request had insufficient authentication scopes.', 'PERMISSION_DENIED'), {
    key: 'GOOGLE_SIGN_IN', call: 'GET https://firebase.googleapis.com/v1beta1/projects/fixture-proj', said: 'Request had insufficient authentication scopes.', env: {},
  }),
];

// What a call says whose API Google has not finished turning on: which one, and the command that does the rest
const STILL_TURNING_ON = /^Google is still turning on firestore\.googleapis\.com; finish it with npx omega manage --service=cloud$/;

/** A client that has just turned Firestore's and the sign-in's API on, which Google then refuses as off for good. */
async function neverReadyApi() {
  const services = ['firestore.googleapis.com', 'identitytoolkit.googleapis.com'];
  const api = stubbedApi((url) => {
    const { host } = new URL(url);
    if (services.includes(host)) serviceOff(host);
    return { projectNumber: '1' };
  });
  await api.enableServices('fixture-proj', services);
  return api;
}

/** getAncestry's answer: the project first, then each `[type, id]` above it, nearest first. */
const ancestry = (...above) => ({ ancestor: [['project', 'fixture-proj'], ...above].map(([type, id]) => ({ resourceId: { type, id } })) });

/** A move whose operation answers each look with `poll`, its waits cut to nothing. */
function movingApi(poll) {
  const api = stubbedApi((url, options) => (options.method === 'POST' ? { name: 'operations/pm.1' } : poll));
  const wait = api.waitForOperation.bind(api);
  api.waitForOperation = (name, base, options) => wait(name, base, { ...options, delayMs: 0 });
  return api;
}

describe('firebase-api', () => {
  test('waitForOperation: a finished operation returns its response', async () => {
    const api = stubbedApi(() => ({ done: true, response: { name: 'built' } }));

    const result = await api.waitForOperation(OP_NAME, 'https://api.test/v1');

    assert.deepStrictEqual(result, { name: 'built' });
  });

  test('waitForOperation: an operation that reports an error throws it', async () => {
    const api = stubbedApi(() => ({ done: true, error: { message: 'domain already claimed' } }));

    await assert.rejects(api.waitForOperation(OP_NAME, 'https://api.test/v1'), { message: /Operation failed: domain already claimed/ });
  });

  test('waitForOperation: a spent poll budget is a timeout by default', async () => {
    const api = stubbedApi(() => ({ done: false }));

    await assert.rejects(api.waitForOperation(OP_NAME, 'https://api.test/v1', { maxAttempts: 2, delayMs: 0 }), { message: /Operation timed out/ });
    assert.strictEqual(api.calls.length, 2);
  });

  test('waitForOperation: pendingOk reports still-running instead of throwing', async () => {
    const api = stubbedApi(() => ({ done: false }));

    const result = await api.waitForOperation(OP_NAME, 'https://api.test/v1', {
      maxAttempts: 2,
      delayMs: 0,
      pendingOk: true,
    });

    assert.deepStrictEqual(result, { pending: true, operationName: OP_NAME });
    assert.strictEqual(api.calls.length, 2);
  });

  test('waitForOperation: pendingOk still throws on a terminal operation error', async () => {
    const api = stubbedApi(() => ({ done: true, error: { message: 'invalid domain' } }));

    await assert.rejects(api.waitForOperation(OP_NAME, 'https://api.test/v1', { pendingOk: true }), { message: /Operation failed: invalid domain/ });
  });

  test('createCustomDomain: a claim pending DNS verification resolves as pending, not a timeout', async () => {
    // The claim's operation never finishes while DNS verification is outstanding.
    const api = stubbedApi((url, options) => (options.method === 'POST'
      ? { name: OP_NAME }
      : { done: false }));

    const result = await api.createCustomDomain('fixture-proj', 'fixture-proj', 'api.fixture.test');

    assert.strictEqual(result.pending, true, 'pending-OK, so the ensure step keeps going');
    assert.ok(api.calls.length > 1, 'the operation was polled before concluding pending');
  });

  test('createCustomDomain: a claim that completes carries no pending flag', async () => {
    const api = stubbedApi((url, options) => (options.method === 'POST'
      ? { name: OP_NAME }
      : { done: true, response: {} }));

    const result = await api.createCustomDomain('fixture-proj', 'fixture-proj', 'api.fixture.test');

    assert.strictEqual(result.pending, undefined);
  });

  test('undeleteCustomDomain: a restored claim pending verification is pending too', async () => {
    const api = stubbedApi((url, options) => (options.method === 'POST'
      ? { name: OP_NAME }
      : { done: false }));

    const result = await api.undeleteCustomDomain('fixture-proj', 'fixture-proj', 'api.fixture.test');

    assert.strictEqual(result.pending, true);
  });

  test('enableFirestorePITR: a done-on-arrival operation is never polled', async () => {
    // The real API's answer: the PITR PATCH returns a FINISHED operation (done:
    // true, the updated Database embedded) and Firestore purges its record at once,
    // so a GET on its name 404s "Operation does not exist" from the very first
    // poll, for real state changes and no-op updates alike.
    const api = stubbedApi((url, options) => {
      if (options.method === 'PATCH') {
        return {
          name: 'projects/fixture-proj/databases/(default)/operations/BhADso3t2BAG08XIuQgMChAa',
          metadata: { '@type': 'type.googleapis.com/google.firestore.admin.v1.UpdateDatabaseMetadata' },
          done: true,
          response: { '@type': 'type.googleapis.com/google.firestore.admin.v1.Database', name: 'projects/fixture-proj/databases/(default)' },
        };
      }
      const error = new Error('Google API Error: Operation does not exist');
      error.status = 'NOT_FOUND';
      throw error;
    });

    const result = await api.enableFirestorePITR('fixture-proj');

    assert.strictEqual(result.done, true);
    assert.strictEqual(api.calls.length, 1, 'the PATCH is the only request — nothing polls a purged operation');
  });

  test('enableFirestorePITR: a done-on-arrival operation carrying an error still throws it', async () => {
    const api = stubbedApi(() => ({
      name: 'projects/fixture-proj/databases/(default)/operations/BhADso3t2BAG08XIuQgMChAa',
      done: true,
      error: { message: 'update rejected' },
    }));

    await assert.rejects(api.enableFirestorePITR('fixture-proj'), { message: /Operation failed: update rejected/ });
    assert.strictEqual(api.calls.length, 1, 'the failure comes from the PATCH response itself, never a poll');
  });

  // ─── The account a Google service works as ───────────────────────────────────
  test('generateServiceIdentity: asks Google once to make the service\'s own account, and a refusal throws', async () => {
    // The Service Usage API may be asked by the project's number, a read of its own
    const google = (answer) => stubbedApi((url, { method = 'GET' } = {}) => (method === 'GET' ? { projectNumber: '1' } : answer()));
    const api = google(() => ({ done: true, response: { email: 'service-1@gcp-sa-pubsub.iam.gserviceaccount.com' } }));

    await api.generateServiceIdentity('fixture-proj', 'pubsub.googleapis.com');

    const posts = api.calls.filter(({ method }) => method === 'POST').map(({ url }) => url);
    assert.strictEqual(posts.length, 1);
    assert.match(posts[0], /^https:\/\/serviceusage\.googleapis\.com\/v1beta1\/projects\/(?:1|fixture-proj)\/services\/pubsub\.googleapis\.com:generateServiceIdentity$/);

    const [, refused] = REFUSED;
    await assert.rejects(google(() => { throw refused; }).generateServiceIdentity('fixture-proj', 'pubsub.googleapis.com'), { message: refused.message });
  });

  // ─── The APIs of a project ───────────────────────────────────────────────────
  test('enableServices: a list of 21 APIs goes out in two requests, each API once, since Google takes 20 in one', async () => {
    const services = Array.from({ length: 21 }, (_, index) => `api-${index}.googleapis.com`);
    const api = stubbedApi(() => ({ projectNumber: '1' }));

    await api.enableServices('fixture-proj', services);

    const lists = api.calls.filter(({ url }) => url.endsWith('/services:batchEnable')).map(({ body }) => body.serviceIds);
    assert.deepStrictEqual(lists.map((list) => list.length), [20, 1]);
    assert.deepStrictEqual(lists.flat(), services);
  });

  test('an API this run turned on that Google never finishes: the change waits, and its reason ends with the command', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const api = await neverReadyApi();
    const context = { options: {}, changes: [] };

    // What a step knows of a refusal of its own says nothing of an API that is not ready
    const made = await throughWaits(t, () => change(context, {
      what: 'create the Firestore database', write: () => api.createFirestoreDatabase('fixture-proj'), known: () => 'the plan is the free one',
    }));

    assert.strictEqual(made, null);
    assert.deepStrictEqual(context.changes.map(({ status }) => status), ['waiting']);
    assert.match(context.changes[0].reason, STILL_TURNING_ON);
  });

  test('an API this run turned on that Google never finishes: a read of what may not be there throws it too, and never says "not there"', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const api = await neverReadyApi();

    await assert.rejects(throughWaits(t, () => api.getFirestoreDatabase('fixture-proj')), { message: STILL_TURNING_ON });
  });

  test('an API Google never finishes is waited for once by a client: each later call says the same at once, and another API has a wait of its own', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const api = await neverReadyApi();
    const waited = async (call) => {
      const waits = [];
      await throughWaits(t, () => assert.rejects(call(), { message: /^Google is still turning on / }), waits);
      return waits.reduce((sum, ms) => sum + ms, 0);
    };

    assert.strictEqual(await waited(() => api.getFirestoreDatabase('fixture-proj')), GOOGLE_LIMIT_MS);
    assert.strictEqual(await waited(() => api.createFirestoreDatabase('fixture-proj')), 0);
    assert.strictEqual(await waited(() => api.getIdentityConfig('fixture-proj')), GOOGLE_LIMIT_MS);
    // Another run has a client of its own, so it waits again
    const nextRun = await neverReadyApi();
    assert.strictEqual(await waited(() => nextRun.getFirestoreDatabase('fixture-proj')), GOOGLE_LIMIT_MS);
  });

  // ─── The sign-in settings ────────────────────────────────────────────────────
  for (const [what, config, fields, mask] of [
    ['with no field named the top keys of what is sent', { signIn: { email: { enabled: true } }, autodeleteAnonymousUsers: true }, undefined, 'signIn,autodeleteAnonymousUsers'],
    ['the one field that is named, however deep it stands', { client: { permissions: { disabledUserDeletion: true } } }, ['client.permissions.disabledUserDeletion'], 'client.permissions.disabledUserDeletion'],
  ]) {
    test(`updateIdentityConfig: Google writes what the mask names, ${what}`, async () => {
      const api = stubbedApi(() => ({}));

      await api.updateIdentityConfig('fixture-proj', config, fields);

      const [{ method, url, body }, ...more] = api.calls;
      const { pathname, searchParams } = new URL(url);
      assert.deepStrictEqual([method, pathname, searchParams.get('updateMask'), body], ['PATCH', '/v2/projects/fixture-proj/config', mask, config]);
      assert.deepStrictEqual(more, []);
    });
  }

  // ─── A read of what may not be there ─────────────────────────────────────────
  for (const [read, { absent, asked = [] }] of Object.entries(READS)) {
    test(`${read}: a read Google refuses says the thing is not there, and one it does not answer throws`, async () => {
      const ending = (error) => stubbedApi((url) => {
        // The Service Usage API is asked by the project's number, a read of its own
        if (url === `${RESOURCE_MANAGER}/v1/projects/fixture-proj`) return { projectNumber: '1' };
        throw error;
      })[read]('fixture-proj', ...asked);

      for (const error of REFUSED) assert.deepStrictEqual(await ending(error), absent, error.message);
      for (const error of NO_ANSWER) await assert.rejects(ending(error), { message: error.message });
    });
  }

  // ─── Where a project sits, and the move ──────────────────────────────────────
  test('getProjectOrganization: the organization a project sits in, straight or through folders, and null for a project in none', async () => {
    const answers = [
      [ancestry(['organization', ORGANIZATION]), ORGANIZATION],
      [ancestry(['folder', '55'], ['folder', '44'], ['organization', ORGANIZATION]), ORGANIZATION],
      [ancestry(), null],
    ];

    for (const [answer, organization] of answers) {
      const api = stubbedApi(() => answer);
      assert.strictEqual(await api.getProjectOrganization('fixture-proj'), organization);
      // Google takes this read as a POST alone
      assert.deepStrictEqual(api.calls.map(({ url, method }) => [method, url]), [['POST', `${RESOURCE_MANAGER}/v1/projects/fixture-proj:getAncestry`]]);
    }
  });

  test('getProjectOrganization: a refused read throws Google\'s reason, and a folder with no organization above it is no answer either', async () => {
    const refused = stubbedApi(() => { throw new Error('The caller does not have permission'); });
    await assert.rejects(refused.getProjectOrganization('fixture-proj'), { message: /The caller does not have permission/ });

    // The account sees the folder and nothing over it: "in no organization" would be a guess
    await assert.rejects(stubbedApi(() => ancestry(['folder', '55'])).getProjectOrganization('fixture-proj'));
    // What the client answers for an empty body
    await assert.rejects(stubbedApi(() => ({ success: true })).getProjectOrganization('fixture-proj'));
  });

  test('moveProject: one move names the organization as the destination, and the wait ends with the operation', async () => {
    const api = movingApi({ done: true, response: { name: 'projects/fixture-proj' } });

    const result = await api.moveProject('fixture-proj', ORGANIZATION);

    assert.notStrictEqual(result?.pending, true);
    const [move, ...looks] = api.calls;
    assert.deepStrictEqual(move, { method: 'POST', url: `${RESOURCE_MANAGER}/v3/projects/fixture-proj:move`, body: { destinationParent: `organizations/${ORGANIZATION}` } });
    assert.deepStrictEqual(looks, [{ method: 'GET', url: `${RESOURCE_MANAGER}/v3/operations/pm.1` }]);
  });

  test('moveProject: a move still running when the wait ends says so, and one Google fails throws', async () => {
    assert.strictEqual((await movingApi({ done: false }).moveProject('fixture-proj', ORGANIZATION)).pending, true);

    await assert.rejects(
      movingApi({ done: true, error: { message: 'the policy forbids it' } }).moveProject('fixture-proj', ORGANIZATION),
      { message: /the policy forbids it/ },
    );
  });

  test('moveProject: a move Google refuses throws, and a lost look at one it took is a move still running', async () => {
    await assert.rejects(stubbedApi(() => { throw new Error('denied'); }).moveProject('fixture-proj', ORGANIZATION), { message: /denied/ });

    const lost = stubbedApi((url, options) => {
      if (options.method === 'POST') return { name: 'operations/pm.1' };
      throw new Error('fetch failed');
    });
    assert.strictEqual((await lost.moveProject('fixture-proj', ORGANIZATION)).pending, true);
  });
});
