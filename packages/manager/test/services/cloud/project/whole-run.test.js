/**
 * A run of the whole cloud service over one project: which steps a shared project gets, the
 * domain every step works on, the converged project that a run changes nothing on, and the dry
 * run of one that lacks everything, which writes nothing and says each change it would make.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');

const { operationsOf, ended, unsaid } = require('../../../lib/changes.js');
const {
  DOMAIN, PROJECT_NUMBER, SA_EMAIL, APPSPOT_SA, COMPUTE_SA, ACT_AS_ROLE, SIGN_ROLE, EXPECTED_SDK,
  tmpRoot, stagedRoot, brandConfig, fakeFirebase, fakeCf, convergedCf, runService, convergedResponses, imageStore,
} = require('../../../lib/cloud-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

/** The steps that build on a thing they make first: a word of each change a new project gets, in the order a run makes them. */
const BUILT_ON = {
  'service-account': ['create the service account', 'IAM roles', APPSPOT_SA, COMPUTE_SA, 'account key'],
  // Firebase names its own records once it holds the domain, so the alias is the one record known ahead
  hosting: ['hosting site', `domain api.${DOMAIN}`, `CNAME api.${DOMAIN}`],
  firestore: ['Firestore database', 'PITR'],
  authentication: ['Identity Platform', 'Email/password', 'Email privacy', 'deletion', 'auto-delete', 'Password policy', 'Authorized domains'],
};

/** Whether a planned change is of the rights the Admin account gets on itself: it signs, or acts as no runtime account. */
const isOnItself = (what) => what.includes(SIGN_ROLE)
  || (what.includes(ACT_AS_ROLE) && ![APPSPOT_SA, COMPUTE_SA].some((account) => what.includes(account)));

describe('cloud', () => {
  test('cloud: shared project only runs service-account + sdk-config', async () => {
    const config = brandConfig({
      cloud: { shared: true },
      sdkConfig: { ...EXPECTED_SDK },
    });
    const api = fakeFirebase(convergedResponses());

    const result = await runService(config, {
      firebase: api,
      brandRoot: stagedRoot(),
    });

    assert.strictEqual(result.status, 'success');
    // No project-level reads happened: billing/identity/hosting stayed untouched
    assert.strictEqual(api.callsTo('getProjectBillingInfo').length, 0);
    assert.strictEqual(api.callsTo('getIdentityConfig').length, 0);
    assert.strictEqual(api.callsTo('listHostingSites').length, 0);
    assert.ok(api.callsTo('listWebApps').length > 0);
    assert.strictEqual(api.mutations().length, 0);
  });

  test('cloud: brand.url with a path/port derives a hostname-only domain, and authDomain never carries them', async () => {
    const config = brandConfig({
      cloud: { shared: true },
      sdkConfig: { ...EXPECTED_SDK },
    });
    config.brand.url = `https://${DOMAIN}:8443/app`; // schema allows any http(s) URL
    const api = fakeFirebase(convergedResponses());

    const result = await runService(config, {
      firebase: api,
      brandRoot: stagedRoot(),
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.state.sdkConfig.authDomain, DOMAIN); // hostname only: no :8443, no /app
  });

  // ─── The flagship: converged project = zero-mutation no-op ───────────────────
  test('cloud: fully converged project is a zero-mutation no-op across every operation', async () => {
    const config = brandConfig({ cloud: { organizationId: '123456789' }, sdkConfig: { ...EXPECTED_SDK } });
    const api = fakeFirebase({
      ...convergedResponses(),
      getProjectOrganization: '123456789',
      listOrganizations: [{ name: 'organizations/123456789', displayName: 'Fixture Co' }],
    });
    const cf = convergedCf();

    config.cloud.oauthRedirectsConfigured = true;
    config.cloud.messaging = { vapidKey: 'B'.repeat(87) };

    const result = await runService(config, {
      firebase: api,
      cloudflare: cf,
      brandRoot: stagedRoot(),
      options: { env: ownEnv({ VAPID_PRIVATE_KEY: 'p'.repeat(43) }) },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.deepStrictEqual(cf.mutations(), []);

    // Values the later operations in this run carry forward
    assert.strictEqual(result.state.serviceAccount.email, SA_EMAIL);
    assert.strictEqual(result.state.sdkConfig.authDomain, DOMAIN);
    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
  });

  // ─── Dry run: drifted everywhere, zero mutations ─────────────────────────────
  test('cloud: dry-run on a fully drifted project performs zero mutations, and each change is one "would" line and one planned entry', async (t) => {
    const lines = captureConsole(t);
    const config = brandConfig({ cloud: { billingAccount: 'billingAccounts/MY-OWN' } });
    // A read with no answer here is one of a thing still to make: asked for, it fails its step
    const api = fakeFirebase({
      getAuthenticatedEmail: 'owner@example.com',
      getProjectBillingInfo: { billingEnabled: false },
      listEnabledServices: [],
      getProjectNumber: PROJECT_NUMBER,
      getIamPolicy: () => ({ bindings: [] }),
      getGcpProject: { displayName: 'Old Name' },
      listWebApps: [],
      listBrands: [],
      listServiceAccounts: [],
      getServiceAccountIamPolicy: () => ({ bindings: [] }),
      listHostingSites: [],
      getFirestoreDatabase: null,
      listRealtimeDatabases: [],
      getIdentityConfig: null,
      getStorageBucket: null,
      isServiceEnabled: () => false,
      ...imageStore(null).responses,
    });
    const cf = fakeCf();
    const brandRoot = tmpRoot();

    const result = await runService(config, {
      firebase: api,
      cloudflare: cf,
      brandRoot,
      options: { dryRun: true },
    });

    assert.notStrictEqual(result.status, 'error');
    assert.deepStrictEqual(api.mutations(), []);
    assert.deepStrictEqual(cf.mutations(), []);
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    const planned = new Set(operationsOf(result.changes));
    for (const step of ['billing', 'services', 'project-settings', 'oauth-consent', 'service-account', 'hosting', 'firestore', 'database', 'authentication', 'storage', 'cloud-messaging']) {
      assert.ok(planned.has(step), `${step} plans a change`);
    }
    const plansOf = (step) => result.changes.filter(({ operation }) => operation === step).map(({ what }) => what);
    assert.ok(plansOf('service-account').some(isOnItself), 'the new account\'s rights on itself are planned too');
    for (const [step, words] of Object.entries(BUILT_ON)) {
      // Those rights have no place of their own in the order
      const plans = plansOf(step).filter((what) => !isOnItself(what));
      assert.strictEqual(plans.length, words.length, `${step}: ${plans.join('; ')}`);
      words.forEach((word, index) => assert.ok(plans[index].includes(word), `${step}: ${word} in ${plans[index]}`));
    }
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(['serviceAccount', 'hosting', 'firestore'].filter((key) => key in (result.state ?? {})), [], 'no later step is handed a thing that is not there');
    // No key file or secrets materialized either
    assert.strictEqual(jetpack.exists(path.join(brandRoot, '.omega', 'secrets')), false);
  });
});
