/**
 * What a write that Google or Cloudflare refuses does to a run of the cloud service: its step
 * fails with the reason and the later ones run. A thing that is there already counts as made, and
 * a refusal for want of a plan or by an organization's own rule is a warning, never a failure.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/devkit/test');

const { operationsOf, ended, assertRefusedAlone } = require('../../../lib/changes.js');
const {
  PROJECT_NUMBER, COMPUTE_SA, EVENTARC_SA, SCHEDULER_ROLE, ALL_SERVICES, NO_EMAIL_SIGN_IN,
  tmpRoot, brandConfig, fakeCf, clientAsking, runOnly, walkDrifted, policyWithout,
  googleError, denied, needsBilling, serviceOff,
} = require('../../../lib/cloud-fixture.js');
const { forbidden } = require('../../../lib/edge-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

const NO_RECOVERY = { locationId: 'nam5', pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED' };
const WITHOUT_FCM = ALL_SERVICES.filter((name) => name !== 'fcm.googleapis.com');
// What Google turns on for a project with billing alone
const PAID_SERVICES = [
  'compute.googleapis.com', 'cloudfunctions.googleapis.com', 'cloudbuild.googleapis.com', 'run.googleapis.com',
  'eventarc.googleapis.com', 'cloudscheduler.googleapis.com', 'artifactregistry.googleapis.com',
];

/**
 * What Google may refuse: the step it fails, how the project differs, and the
 * call that builds on the refused one, which is never sent.
 */
const REFUSALS = {
  'the project\'s name': { step: 'project-settings', drift: { getGcpProject: { displayName: 'Old Name' }, updateProjectName: denied } },
  'an API': { step: 'services', drift: { listEnabledServices: WITHOUT_FCM, enableServices: denied, enableService: denied } },
  'a role of the compute account': { step: 'services', drift: { getIamPolicy: policyWithout({ email: COMPUTE_SA }), generateServiceIdentity: {}, setIamPolicy: denied } },
  'a role of the deploy account': { step: 'service-account', drift: { getIamPolicy: policyWithout({ role: SCHEDULER_ROLE }), setIamPolicy: denied } },
  'a sign-in setting': { step: 'authentication', drift: { getIdentityConfig: NO_EMAIL_SIGN_IN, updateIdentityConfig: denied } },
  'the recovery of the database': { step: 'firestore', drift: { getFirestoreDatabase: NO_RECOVERY, enableFirestorePITR: denied } },
  'the database': { step: 'firestore', drift: { getFirestoreDatabase: null, createFirestoreDatabase: denied }, unsent: 'enableFirestorePITR' },
  'the realtime database': { step: 'database', drift: { listRealtimeDatabases: [], createRealtimeDatabase: denied } },
  'the bucket': { step: 'storage', drift: { getStorageBucket: null, createDefaultStorageBucket: denied } },
  'the consent screen': { step: 'oauth-consent', drift: { listBrands: [], getAuthenticatedEmail: 'owner@example.com', createBrand: denied } },
  'the paid plan': {
    step: 'billing', drift: { getProjectBillingInfo: { billingEnabled: false }, linkBillingAccount: denied }, cloud: { billingAccount: 'billingAccounts/MY-OWN' },
  },
};

describe('cloud', () => {
  for (const [what, { step, drift, cloud, unsent }] of Object.entries(REFUSALS)) {
    test(`${step}: ${what} refused fails the step with Google's reason, and the later steps run`, async () => {
      const { firebase, result } = await walkDrifted(drift, { cloud });

      assertRefusedAlone(result, step, /The caller does not have permission/);
      assert.ok(firebase.callsTo('getWebAppConfig').length > 0, 'the last step ran');
      if (unsent) assert.deepStrictEqual(firebase.callsTo(unsent), [], `${unsent} builds on it`);
    });
  }

  test('hosting: the record of the API address refused fails the step with Cloudflare\'s reason, and the later steps run', async () => {
    const { firebase, result } = await walkDrifted({}, { cloudflare: fakeCf({ refuse: forbidden }) });

    assertRefusedAlone(result, 'hosting', /Authentication error/);
    assert.ok(firebase.callsTo('getWebAppConfig').length > 0, 'the last step ran');
  });

  for (const [step, drift] of Object.entries({
    firestore: {
      getFirestoreDatabase: null,
      createFirestoreDatabase: () => { throw googleError('Database already exists. Please use another database_id', 'ALREADY_EXISTS'); },
      enableFirestorePITR: {},
    },
    database: {
      listRealtimeDatabases: [],
      createRealtimeDatabase: () => { throw googleError('Requested entity already exists', 'ALREADY_EXISTS'); },
    },
  })) {
    test(`${step}: a thing Google says is there already counts as made, and the run ends well`, async () => {
      const { result } = await walkDrifted(drift);

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual([...new Set(ended(result, step))], ['made']);
    });
  }

  test('cloud: a brand on the free plan with no image store gets a warning that names the plan for each part Google refuses it for want of billing, and no failure', async () => {
    const { firebase, result } = await walkDrifted({
      getProjectBillingInfo: { billingEnabled: false },
      listEnabledServices: ALL_SERVICES.filter((name) => !PAID_SERVICES.includes(name)),
      enableServices: () => {
        throw googleError(
          `Billing account for project '${PROJECT_NUMBER}' is not found. Billing must be enabled for activation of service(s) '${PAID_SERVICES.join(',')}' to proceed.`,
          'FAILED_PRECONDITION',
          [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'UREQ_PROJECT_BILLING_NOT_FOUND', domain: 'serviceusage.googleapis.com' }],
        );
      },
      enableService: needsBilling,
      // Eventarc's API is one of them, so it has no account in the project
      getIamPolicy: policyWithout({ email: EVENTARC_SA }),
      generateServiceIdentity: () => serviceOff('eventarc.googleapis.com'),
      // And so is the store's own, so nothing about a store can be asked or made
      getImageStore: null,
      createImageStore: () => serviceOff('artifactregistry.googleapis.com'),
      getFirestoreDatabase: NO_RECOVERY,
      enableFirestorePITR: needsBilling,
      getIdentityConfig: null,
      initializeIdentityPlatform: needsBilling,
      getStorageBucket: null,
      createDefaultStorageBucket: needsBilling,
    }, { cloud: { billingAccount: false } });

    assert.strictEqual(result.failed, undefined);
    assert.strictEqual(result.status, 'warned', 'so the command ends with 0');
    assert.deepStrictEqual(firebase.callsTo('createImageStore'), [], 'the store waits for the plan too');
    assert.deepStrictEqual(operationsOf(result.warned), ['services', 'firestore', 'authentication', 'storage', 'functions']);
    const { reason: functionsNeed } = result.warned.pop();
    assert.deepStrictEqual(PAID_SERVICES.filter((name) => !functionsNeed.includes(name)), []);
    for (const { operation, reason } of result.warned) assert.match(reason, /Blaze/, operation);
    assert.deepStrictEqual(firebase.callsTo('updateIdentityConfig'), [], 'a setting builds on the sign-in setup');
  });

  test('storage: a refused bucket fails the step on a project whose id holds 409, the number Google answers for a thing there already', async () => {
    const projectId = 'fixture-409';
    const firebase = clientAsking(async (url, { method = 'GET' } = {}) => {
      if (!url.endsWith('/defaultBucket')) return {};
      if (method === 'GET') throw googleError('Requested entity was not found.', 'NOT_FOUND');
      throw googleError(`Permission 'firebasestorage.defaultBucket.create' denied on resource '//firebasestorage.googleapis.com/projects/${projectId}' (or it may not exist).`, 'PERMISSION_DENIED');
    });

    const result = await runOnly('storage', firebase, { config: brandConfig({ cloud: { config: { projectId } } }) });

    assertRefusedAlone(result, 'storage', /Permission 'firebasestorage\.defaultBucket\.create' denied/);
  });

  test('service-account: an organization that allows no keys is a warning that says so, and no failure', async () => {
    const { result } = await walkDrifted({
      createServiceAccountKey: () => {
        throw googleError('Key creation is not allowed on this service account.', 'FAILED_PRECONDITION', [{
          '@type': 'type.googleapis.com/google.rpc.PreconditionFailure',
          violations: [{ type: 'constraints/iam.disableServiceAccountKeyCreation', description: 'Key creation is not allowed on this service account.' }],
        }]);
      },
    }, { brandRoot: tmpRoot() });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['service-account']);
    assert.match(result.warned[0].reason, /organization/i);
  });
});
