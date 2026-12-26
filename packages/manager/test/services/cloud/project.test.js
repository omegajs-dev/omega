/**
 * Firebase service tests: the 14 operations against a method-level recording
 * fake of the FirebaseAPI surface (plus a Cloudflare fake for hosting's DNS
 * writes). Proves skip/shared semantics, the converged-project zero-mutation
 * no-op, per-operation drift writes, what a write Google refuses does to the
 * run, warned manual flows (Google sign-in, VAPID), the omega.json5
 * cloud.config drift check, and the dry-run guarantee.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole, escapeRegex } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');

const opener = require('@omega.js/devkit/open');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { DOWN_ARROW, waitForOutput } = require('@omega.js/devkit/test/prompt-streams');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const {
  DOMAIN, PROJECT, PROJECT_NUMBER, SA_EMAIL, APPSPOT_SA, COMPUTE_SA, PUBSUB_SA, ACT_AS_ROLE, SIGN_ROLE,
  ALL_SERVICES, V2_SERVICES, V2_RIGHTS, EXPECTED_SDK,
  tmpRoot, stagedRoot, brandConfig, fakeFirebase, fakeCf, convergedCf, runService, convergedResponses,
  googleError, denied, unavailable, needsBilling,
} = require('../../lib/cloud-fixture.js');
const { OPERATIONS } = require('../../../src/config.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { apiError, forbidden } = require('../../lib/edge-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined });

const SCHEDULER_ROLE = 'roles/cloudscheduler.admin';
// What lets a deploy make a scheduled function's job, and the topic or the queue of a brand's own function
const MAKER_ROLES = [SCHEDULER_ROLE, 'roles/pubsub.editor', 'roles/cloudtasks.queueAdmin'];

// ─── Fixtures ────────────────────────────────────────────────────────────────

// Direct-handler context (bypasses setup — for focused per-operation tests)
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');

// Writeback target for the sdk-config drift tests.
const FIREBASE_WRITEBACK_CONFIG = `// Fixture Brand — hand-edited writeback target
{
  brand: { id: 'fixture-brand' },
}
`;

function handlerContext(config, firebase, extra = {}) {
  return {
    firebaseApi: firebase,
    cloudflareApi: null,
    brandId: 'fixture-brand',
    brandRoot: tmpRoot(),
    brandConfig: config,
    projectId: PROJECT,
    domain: DOMAIN,
    apexDomain: DOMAIN,
    isSubdomainProject: false,
    targets: [],
    serviceData: {},
    options: {},
    // The runner's list for the one step
    changes: [],
    ...extra,
  };
}

/** The service with one step alone, over the answers of `firebase`: what a run reads of that step. */
const runOnly = (step, firebase, { config = brandConfig(), ...run } = {}) => runService(config, {
  firebase, operations: OPERATIONS.cloud.filter(({ name }) => name === step), ...run,
});

/** The whole service over a project converged in every way but what `drift` answers. */
async function walkDrifted(drift, { cloud = {}, cloudflare = convergedCf(), brandRoot = stagedRoot() } = {}) {
  const config = brandConfig({ cloud, sdkConfig: { ...EXPECTED_SDK } });
  config.cloud.oauthRedirectsConfigured = true;
  config.cloud.messaging = { vapidKey: 'B'.repeat(87) };
  const firebase = fakeFirebase({ ...convergedResponses(), ...drift });

  const result = await runService(config, { firebase, cloudflare, brandRoot, options: { env: ownEnv({ VAPID_PRIVATE_KEY: 'p'.repeat(43) }) } });

  return { firebase, result };
}

/** The converged project's policy with no binding for `role`, or for any role of the member `email`. */
const policyWithout = ({ role, email }) => () => ({
  bindings: convergedResponses().getIamPolicy().bindings
    .filter((binding) => binding.role !== role && !binding.members.includes(`serviceAccount:${email}`)),
});

const NO_RECOVERY = { locationId: 'nam5', pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_DISABLED' };
const WITHOUT_FCM = ALL_SERVICES.filter((name) => name !== 'fcm.googleapis.com');
const NO_EMAIL_SIGN_IN = { ...convergedResponses().getIdentityConfig, signIn: { email: { enabled: false, passwordRequired: true } } };

/**
 * What Google may refuse: the step it fails, how the project differs, and the
 * call that builds on the refused one, which is never sent.
 */
const REFUSALS = {
  'the project\'s name': { step: 'project-settings', drift: { getGcpProject: { displayName: 'Old Name' }, updateProjectName: denied } },
  'an API': { step: 'services', drift: { listEnabledServices: WITHOUT_FCM, enableServices: denied, enableService: denied } },
  'a role of the compute account': { step: 'services', drift: { getIamPolicy: policyWithout({ email: COMPUTE_SA }), setIamPolicy: denied } },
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

/** The steps that build on a thing they make first: a word of each change a new project gets, in the order a run makes them. */
const BUILT_ON = {
  'service-account': ['create the service account', 'IAM roles', APPSPOT_SA, COMPUTE_SA, 'account key'],
  // Firebase names its own records once it holds the domain, so the alias is the one record known ahead
  hosting: ['hosting site', `domain api.${DOMAIN}`, `CNAME api.${DOMAIN}`],
  firestore: ['Firestore database', 'PITR'],
  authentication: ['Identity Platform', 'Email/password', 'Email privacy', 'auto-delete', 'Password policy', 'Authorized domains'],
};

// ─── Hosting: TLS coverage → proxy eligibility ────────────────

/** What a read may end on that says nothing about the zone. */
const NO_ANSWER = {
  429: apiError([{ code: 971, message: 'Please wait and consider throttling your request speed' }], 429),
  500: apiError([{ code: 10001, message: 'Internal server error' }], 500),
  nothing: new TypeError('fetch failed'),
};

/** Direct-handler context for a subdomain project (api.play.{DOMAIN}). */
function deepProjectContext(firebase, cloudflare) {
  return {
    firebaseApi: firebase,
    cloudflareApi: cloudflare,
    brandConfig: {},
    projectId: PROJECT,
    domain: `play.${DOMAIN}`,
    apexDomain: DOMAIN,
    isSubdomainProject: true,
    options: {},
    serviceData: {},
    changes: [],
  };
}

/** Firebase fake for a project whose api domain is already verified. */
function verifiedDomainFirebase() {
  return fakeFirebase({
    listHostingSites: [{ name: `projects/${PROJECT}/sites/${PROJECT}` }],
    checkDomainStatus: { exists: true, verified: true },
  });
}

// ─── The deploy grant: actAs on the two default runtime accounts ──────

/** The act-as binding as the live policy carries it. */
function actAsPolicy(members) {
  return { bindings: [{ role: ACT_AS_ROLE, members }] };
}

/** Each account's own policy: a runtime account's as `read` answers for it, the Admin account's own being right. */
const runtimePolicies = (read) => (projectId, email) => (
  email === SA_EMAIL ? convergedResponses().getServiceAccountIamPolicy(projectId, email) : read(email)
);

/** Whether a planned change is of the rights the Admin account gets on itself: it signs, or acts as no runtime account. */
const isOnItself = (what) => what.includes(SIGN_ROLE)
  || (what.includes(ACT_AS_ROLE) && ![APPSPOT_SA, COMPUTE_SA].some((account) => what.includes(account)));

// ─── OAuth consent: supportEmail must be OWNABLE by the caller ─────────

const ensureOAuthConsent = require('../../../src/services/cloud/ensure/oauth-consent.js');
const cloudService = require('../../../src/services/cloud/index.js');
const { FirebaseAPI } = require('../../../src/services/cloud/lib/firebase-api.js');
const { GOOGLE_SCOPES } = require('../../../src/lib/google-auth.js');

/** The real Google client, the one that reads Google's answers: only its requests stand in. */
const clientOver = (request) => Object.assign(new FirebaseAPI({ clientId: 'x', clientSecret: 'y' }), { request });

// ─── OAuth consent: an Internal audience is a manage-time STOPPER ─────

const INTERNAL_BRAND = { name: `projects/${PROJECT_NUMBER}/brands/b1`, applicationTitle: 'Fixture Brand', supportEmail: 'owner@example.com', orgInternalOnly: true };
const AUDIENCE_URL = `https://console.cloud.google.com/auth/audience?project=${PROJECT}`;

// Writeback target for the Disable outcome (the tri-state opt-out lands here)
const AUDIENCE_CONFIG = `// Fixture Brand — consent audience opt-out target
{
  brand: { id: 'fixture-brand' },
  cloud: { config: { projectId: "fixture-proj" } }, // consentAudience lands beside it
}
`;

// ─── OAuth consent: the branding page is a NAMED manual step ─────────

const BRANDING_URL = `https://console.cloud.google.com/auth/branding?project=${PROJECT}`;

// ─── Interactive project selection/creation (config-landing flow) ────────────

const { resolveFirebaseProject } = require('../../../src/services/cloud/lib/project-flow.js');

const PROJECT_FLOW_CONFIG = `{
  // Fixture Brand — firebase writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  cloud: { organizationId: "123456789" }, // projectId lands under cloud.config
}
`;

function projectFlowContext(brandRoot) {
  return {
    brandId: 'fixture-brand',
    brandRoot,
    options: {},
    brandConfig: {
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
      cloud: { organizationId: '123456789' },
    },
    // The runner's list for the setup
    changes: [],
  };
}

// The same brand with no word of an organization, and one its person belongs to
const NO_ORGANIZATION = PROJECT_FLOW_CONFIG.replace('organizationId: "123456789"', '');
const ORGANIZATION = { name: 'organizations/999888777', displayName: 'fixture-brand.test' };

/**
 * Google while a project is made, behind the real client's one seam, its `request`: it keeps
 * each project it was asked for, and which of them hold Firebase.
 * @param {object} [world]
 * @param {object[]} [world.organizations] - The ones the person belongs to
 * @param {function(string): void} [world.refuse] - Asked about each write by its address, and refuses it by throwing
 * @returns {{ api: FirebaseAPI, refuse: function, projects: object[], onFirebase: string[] }} `projects`: each as its request named it
 */
function projectGoogle({ organizations = [], refuse = () => {} } = {}) {
  const api = new FirebaseAPI({ clientId: 'x', clientSecret: 'y' });
  const google = { api, refuse, projects: [], onFirebase: [] };

  const wait = api.waitForOperation.bind(api);
  api.waitForOperation = (name, base, options) => wait(name, base, { ...options, delayMs: 0 });

  api.request = async (url, { method = 'GET', body } = {}) => {
    const { pathname } = new URL(url);
    const id = pathname.match(/\/projects\/([^/:]+)/)?.[1];
    if (pathname.endsWith('/organizations:search')) return { organizations };
    if (pathname.includes('/operations/')) return { done: true, response: {} };

    if (method === 'GET' && !id) return { results: google.onFirebase.map((projectId) => ({ projectId, displayName: projectId })) };
    // Google does not tell a project that is not there from one it does not show
    if (method === 'GET') return google.projects.find(({ projectId }) => projectId === id) ?? denied();

    google.refuse(pathname);
    if (pathname.endsWith(':addFirebase')) {
      google.onFirebase.push(id);
    } else {
      const project = JSON.parse(body);
      if (google.projects.some(({ projectId }) => projectId === project.projectId)) throw googleError('Requested entity already exists', 'ALREADY_EXISTS');
      google.projects.push(project);
    }
    return { name: 'operations/op.1' };
  };

  return google;
}

/** A person's answers on the way to a new project: the default id and name, then `organization`'s keys where it is asked for. */
async function answerNewProject(tty, organization) {
  await tty.answer('Set up now?', '\r');
  await tty.answer('Select Firebase project:', '\r'); // "+ Create new" is the only choice
  await tty.answer('Enter project ID', '\r');
  await tty.answer('Enter display name', '\r');
  if (organization) await tty.answer('Create the project inside a Google Cloud organization?', organization);
}

/** A person makes the brand's project in `google`: the id the flow answers, and the context it ran in. */
async function makeProject(google, brandRoot, { organization } = {}) {
  const context = projectFlowContext(brandRoot);
  if (organization) delete context.brandConfig.cloud.organizationId;

  const tty = openTtyPrompt();
  try {
    const run = resolveFirebaseProject(context, google.api);
    await answerNewProject(tty, organization);
    return { projectId: await run, context };
  } finally {
    tty.close();
  }
}

// ─── A project the sign-in in use has no role on ─────────────────────────────

/**
 * One step of the brand over a converged project that Google shuts to the account omega signed in
 * with, until a second account signed in to `gcloud`, a stand-in, gives it a role.
 * @param {{ refuses?: boolean, options?: object }} [run] - `refuses`: that account can give none
 * @returns {Promise<{ result: object, firebase: object, grants: Array<string[]> }>} `grants`: each role asked for, as gcloud's words
 */
async function runShutOut({ refuses = false, options = {} } = {}) {
  const { env, calls } = recordTools({
    gcloud: {
      auth: { stdout: JSON.stringify([{ account: 'second@example.com' }]) },
      projects: refuses ? { status: 1, stderr: 'ERROR: (gcloud.projects.add-iam-policy-binding) second@example.com cannot grant\n' } : {},
    },
  });
  const grants = () => calls().map(({ args }) => args).filter(([group]) => group === 'projects');
  const firebase = Object.assign(fakeFirebase(convergedResponses()), {
    probeProjectAccess: async () => { if (refuses || grants().length === 0) denied(); },
    auth: { getAccountEmail: async () => 'owner@example.com' },
  });

  const result = await runOnly('project-settings', firebase, { options: { env, ...options } });

  return { result, firebase, grants: grants() };
}

describe('cloud', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('cloud: skips without cloud.config.projectId', async () => {
    const config = brandConfig();
    config.cloud.config.projectId = null;

    const result = await runService(config, { firebase: fakeFirebase() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /cloud\.config\.projectId/);
  });

  test('cloud: derives projectId from cloud.config — the ONE home', async () => {
    const config = brandConfig();
    config.cloud.config.projectId = null;
    config.cloud = { provider: 'firebase', config: { projectId: PROJECT } };

    const result = await runService(config, { firebase: fakeFirebase() });
    assert.notStrictEqual(result.status, 'skipped', 'cloud.config.projectId names the project — no skip');
  });

  test('cloud: cloud.enabled = false skips the service', async () => {
    const config = brandConfig({ cloud: { enabled: false } });
    const result = await runService(config, { firebase: fakeFirebase() });
    assert.strictEqual(result.status, 'skipped');
  });

  test('cloud: demo-* project skips (emulator-only — no real cloud to reconcile)', async () => {
    const config = brandConfig({ cloud: { config: { projectId: 'demo-omega' } } });
    const result = await runService(config, { firebase: fakeFirebase() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /demo-\*/);
  });

  test('cloud: skips without GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /GOOGLE_CLIENT_ID/);
  });

  test('cloud: a default Pages brand.url is no domain, so setup skips with the one reason before any client call', async () => {
    const config = brandConfig();
    config.brand.url = 'https://dreamr-design.github.io/dreamr-web';
    const firebase = fakeFirebase();
    const cloudflare = fakeCf();

    const result = await runService(config, { firebase, cloudflare });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(firebase.calls, []);
    assert.deepStrictEqual(cloudflare.calls, []);
  });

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
    // No project-level reads happened — billing/identity/hosting stayed untouched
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
    assert.strictEqual(result.state.sdkConfig.authDomain, DOMAIN); // hostname only — no :8443, no /app
  });

  // ─── The flagship: converged project = zero-mutation no-op ───────────────────
  test('cloud: fully converged project is a zero-mutation no-op across all 14 operations', async () => {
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

  test('hosting: deep subdomain-project api domain comes back to DNS-only (Universal SSL limit)', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');

    // Universal SSL: apex + one label ride the proxy, deeper never does
    assert.strictEqual(handler.universalSslCovers(DOMAIN, DOMAIN), true);
    assert.strictEqual(handler.universalSslCovers(`api.${DOMAIN}`, DOMAIN), true);
    assert.strictEqual(handler.universalSslCovers(`api.play.${DOMAIN}`, DOMAIN), false);

    // Certificate-host matching: a TLS wildcard spans exactly ONE label
    assert.strictEqual(handler.certHostMatches(`api.play.${DOMAIN}`, `api.play.${DOMAIN}`), true);
    assert.strictEqual(handler.certHostMatches(`*.play.${DOMAIN}`, `api.play.${DOMAIN}`), true);
    assert.strictEqual(handler.certHostMatches(`*.${DOMAIN}`, `api.play.${DOMAIN}`), false);
    assert.strictEqual(handler.certHostMatches(DOMAIN, `api.${DOMAIN}`), false);

    // Live-found shape (api.playground.omegajs.dev on a free zone): verified
    // domain, CNAME proxied:true from the pre-fix run → must be PATCHed down
    // to DNS-only so Firebase can serve the certificate.
    const cf = fakeCf({
      records: [{ id: 'c9', type: 'CNAME', name: `api.play.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: true }],
    });

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), cf));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
    const patch = cf.mutations().find((c) => c.method === 'PATCH');
    assert.ok(patch, 'expected the proxied CNAME to be PATCHed');
    assert.strictEqual(patch.body.proxied, false);
  });

  test('hosting: deep api domain rides the proxy when the zone has Total TLS', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');

    // Converged DNS-only from a free-era run; the zone since gained Total TLS,
    // which mints a certificate for every proxied hostname → PATCH up.
    const cf = fakeCf({
      totalTls: { enabled: true, certificate_authority: 'lets_encrypt' },
      records: [{ id: 'c9', type: 'CNAME', name: `api.play.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: false }],
    });

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), cf));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
    const patch = cf.mutations().find((c) => c.method === 'PATCH');
    assert.ok(patch, 'expected the DNS-only CNAME to be PATCHed up to proxied');
    assert.strictEqual(patch.body.proxied, true);
  });

  test('hosting: deep api domain rides the proxy only once a covering cert pack is ACTIVE', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');
    const universalPack = { type: 'universal', status: 'active', hosts: [DOMAIN, `*.${DOMAIN}`] };
    const deepPack = (status) => ({ type: 'advanced', status, hosts: [`*.play.${DOMAIN}`] });

    // Pending validation → not covered yet → CNAME created DNS-only
    const pendingCf = fakeCf({ certPacks: [universalPack, deepPack('pending_validation')] });
    await handler(deepProjectContext(verifiedDomainFirebase(), pendingCf));
    const pendingPost = pendingCf.mutations().find((c) => c.method === 'POST');
    assert.strictEqual(pendingPost.body.proxied, false);

    // Active → covered → CNAME created proxied
    const activeCf = fakeCf({ certPacks: [universalPack, deepPack('active')] });
    await handler(deepProjectContext(verifiedDomainFirebase(), activeCf));
    const activePost = activeCf.mutations().find((c) => c.method === 'POST');
    assert.strictEqual(activePost.body.proxied, true);
  });

  test('hosting: a zone Cloudflare refuses both TLS-coverage reads for has none, and a deep api domain gets a DNS-only record', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');
    // `fakeCf` refuses Total TLS by itself, as a free zone does
    const cf = fakeCf({ certPacks: apiError([{ code: 9109, message: 'Unauthorized to access requested resource' }], 403) });

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), cf));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
    const post = cf.mutations().find((c) => c.method === 'POST');
    assert.strictEqual(post.body.proxied, false);
  });

  for (const [what, read] of Object.entries({ 'Total TLS': 'totalTls', 'the certificate packs': 'certPacks' })) {
    for (const [answer, error] of Object.entries(NO_ANSWER)) {
      test(`hosting: the read of ${what} answered with ${answer} stops the step, and the proxied record of a deep api domain stays as it is`, async () => {
        const handler = require('../../../src/services/cloud/ensure/hosting.js');
        const cf = fakeCf({
          [read]: error,
          records: [{ id: 'c9', type: 'CNAME', name: `api.play.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: true }],
        });

        await assert.rejects(handler(deepProjectContext(verifiedDomainFirebase(), cf)), { message: error.message });
        assert.deepStrictEqual(cf.mutations(), []);
      });
    }
  }

  test('hosting: no Cloudflare client — verified domain reports without DNS writes', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');

    const result = await handler(deepProjectContext(verifiedDomainFirebase(), null));

    assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
  });

  // ─── Billing (de-ITW'd) ──────────────────────────────────────────────────────
  test('billing: Spark plan with no cloud.billingAccount warns instead of linking', async () => {
    const handler = require('../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({ getProjectBillingInfo: { billingEnabled: false } });

    const result = await handler(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
    // the skip announces itself to the run-summary aggregate
    assert.ok(result.output.billing.needsInteractive.includes('billing account'));
  });

  test('billing: an unreadable billing API says "could not check", never announces Spark', async (t) => {
    const handler = require('../../../src/services/cloud/ensure/billing.js');
    // Null is a read Google refused, so the step knows nothing about the plan
    const api = fakeFirebase({ getProjectBillingInfo: null });
    const lines = captureConsole(t);

    const result = await handler(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
    assert.match(result.output.billing.error, /could not check/i);
    const printed = lines.join('\n');
    assert.match(printed, /Could not check the billing plan/);
    assert.ok(!printed.includes('Spark plan (free tier)'), 'never states a plan it did not read');
  });

  test('billing: cloud.billingAccount: false = the user chose Spark — clean success, no nagging, no link', async () => {
    const handler = require('../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({ getProjectBillingInfo: { billingEnabled: false } });
    const config = brandConfig({ cloud: { billingAccount: false } });

    const result = await handler(handlerContext(config, api));

    assert.strictEqual(result.status, undefined); // success — an opt-out is a clean state
    assert.strictEqual(api.mutations().length, 0);
    assert.ok(result.output.billing.note.includes('opted out'));
  });

  test('billing: interactive flow lists accounts, lands the pick in omega.json5, links it', async () => {
    const handler = require('../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({
      getProjectBillingInfo: { billingEnabled: false },
      listBillingAccounts: [
        { name: 'billingAccounts/OTHER-111', displayName: 'Other Org', open: true },
        { name: 'billingAccounts/FIXTURE-222', displayName: 'Fixture Brand', open: true },
      ],
      linkBillingAccount: {},
    });
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);
    const config = brandConfig();
    const tty = openTtyPrompt();

    try {
      const run = handler(handlerContext(config, api, { brandRoot }));
      await tty.answer('Set up now?', '\r'); // Yes
      // "+ Create new" lists first but the cursor lands on the brand match
      await tty.answer('Select Billing account:', '\r');
      const result = await run;

      assert.strictEqual(result.state.billing.enabled, true);
      assert.deepStrictEqual(api.callsTo('linkBillingAccount')[0].args, [PROJECT, 'billingAccounts/FIXTURE-222']);
      assert.strictEqual(config.cloud.billingAccount, 'billingAccounts/FIXTURE-222');
      assert.ok(readConfigSource(brandRoot).includes('billingAccount: "billingAccounts/FIXTURE-222"'));
    } finally {
      tty.close();
    }
  });

  test('billing: interactive opt-out lands cloud.billingAccount: false and stays on Spark', async () => {
    const handler = require('../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({
      getProjectBillingInfo: { billingEnabled: false },
      listBillingAccounts: [
        { name: 'billingAccounts/FIXTURE-222', displayName: 'Fixture Brand', open: true },
      ],
      // no linkBillingAccount response — any link attempt fails loudly
    });
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);
    const config = brandConfig();
    const tty = openTtyPrompt();

    try {
      const run = handler(handlerContext(config, api, { brandRoot }));
      await tty.answer('Set up now?', '\r'); // Yes
      // Choices: + Create new, Fixture Brand, Stay on the Spark plan — cursor on the brand match
      await tty.answer('Select Billing account:', `${DOWN_ARROW}\r`);
      const result = await run;

      assert.strictEqual(result.status, undefined); // success — an opt-out is a clean state
      assert.ok(result.output.billing.note.includes('opted out'));
      assert.strictEqual(config.cloud.billingAccount, false);
      assert.ok(readConfigSource(brandRoot).includes('billingAccount: false'));
      assert.strictEqual(api.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  test('billing: Spark plan with a configured account links it', async () => {
    const handler = require('../../../src/services/cloud/ensure/billing.js');
    const api = fakeFirebase({
      getProjectBillingInfo: { billingEnabled: false },
      linkBillingAccount: {},
    });
    const config = brandConfig({ cloud: { billingAccount: 'billingAccounts/MY-OWN' } });

    const result = await handler(handlerContext(config, api));

    assert.strictEqual(result.state.billing.enabled, true);
    assert.deepStrictEqual(api.callsTo('linkBillingAccount')[0].args, [PROJECT, 'billingAccounts/MY-OWN']);
  });

  // ─── Services (diff-first — omega-manager batch-enabled every run) ───────────
  test('services: only the missing APIs are enabled', async () => {
    const handler = require('../../../src/services/cloud/ensure/services.js');
    const converged = convergedResponses();
    const api = fakeFirebase({
      ...converged,
      listEnabledServices: ALL_SERVICES.filter((s) => s !== 'fcm.googleapis.com' && s !== 'iap.googleapis.com'),
      enableServices: {},
    });

    await handler(handlerContext(brandConfig(), api));

    const batch = api.callsTo('enableServices');
    assert.strictEqual(batch.length, 1);
    assert.deepStrictEqual(batch[0].args[1], ['iap.googleapis.com', 'fcm.googleapis.com']);
    assert.strictEqual(api.callsTo('setIamPolicy').length, 0); // compute roles already present
  });

  test('services: a project without the APIs and rights of v2 functions gets them, Pub/Sub\'s account made before its right, in one write of the policy', async () => {
    const handler = require('../../../src/services/cloud/ensure/services.js');
    const holds = ({ bindings }, { role, email }) => bindings.some((entry) => entry.role === role && entry.members.includes(`serviceAccount:${email}`));
    const converged = convergedResponses().getIamPolicy().bindings;
    const api = fakeFirebase({
      ...convergedResponses(),
      listEnabledServices: ALL_SERVICES.filter((name) => !V2_SERVICES.includes(name)),
      getIamPolicy: () => ({ bindings: converged.filter((entry) => !V2_RIGHTS.some((right) => holds({ bindings: [entry] }, right))) }),
      enableServices: {},
      generateServiceIdentity: { email: PUBSUB_SA },
      setIamPolicy: {},
    });

    const result = await handler(handlerContext(brandConfig(), api));

    assert.notStrictEqual(result?.status, 'warned');
    assert.deepStrictEqual(api.mutations().map(({ method }) => method), ['enableServices', 'generateServiceIdentity', 'setIamPolicy']);
    const [[, enabled], [, service], [, policy]] = api.mutations().map(({ args }) => args);
    assert.deepStrictEqual([...enabled].sort(), [...V2_SERVICES].sort());
    assert.strictEqual(service, 'pubsub.googleapis.com');
    assert.deepStrictEqual(V2_RIGHTS.filter((right) => !holds(policy, right)), [], 'every right is in the one write');
  });

  for (const [absent, other] of [[COMPUTE_SA, PUBSUB_SA], [PUBSUB_SA, COMPUTE_SA]]) {
    test(`services: deploy roles refused because ${absent} does not exist are a warning that names that account alone`, async () => {
      const api = fakeFirebase({
        ...convergedResponses(),
        getIamPolicy: { bindings: [] },
        generateServiceIdentity: {},
        setIamPolicy: () => { throw googleError(`Service account ${absent} does not exist.`, 'INVALID_ARGUMENT'); },
      });

      const result = await runOnly('services', api);

      assert.strictEqual(result.status, 'warned');
      assert.deepStrictEqual(operationsOf(result.warned), ['services']);
      const [{ reason }] = result.warned;
      assert.deepStrictEqual([absent, other].map((account) => reason.includes(account)), [true, false], reason);
    });
  }

  test('project-settings: drifted name is patched, matching web app untouched', async () => {
    const handler = require('../../../src/services/cloud/ensure/project-settings.js');
    const api = fakeFirebase({
      ...convergedResponses(),
      getGcpProject: { displayName: 'Old Name' },
      updateProjectName: {},
    });

    await handler(handlerContext(brandConfig(), api));

    assert.deepStrictEqual(api.callsTo('updateProjectName').map(({ args }) => args), [[PROJECT, 'Fixture Brand']]);
    assert.strictEqual(api.callsTo('updateWebAppDisplayName').length, 0);
  });

  // ─── Service account key lifecycle ───────────────────────────────────────────
  test('service-account: missing key is created and saved to .omega/secrets (the ONE home — the backend stage reads it from there)', async () => {
    const handler = require('../../../src/services/cloud/ensure/service-account.js');
    const api = fakeFirebase({
      ...convergedResponses(),
      createServiceAccountKey: { type: 'service_account', client_email: SA_EMAIL, private_key: 'FAKE' },
    });

    const brandRoot = tmpRoot(); // no key staged
    const backendPath = path.join(brandRoot, 'targets', 'backend');

    const result = await handler(handlerContext(brandConfig(), api, {
      brandRoot,
      targetDirs: [{ name: 'backend', dir: 'targets/backend', path: backendPath, target: 'backend' }],
    }));

    assert.strictEqual(result.state.serviceAccount.email, SA_EMAIL);
    assert.strictEqual(api.callsTo('createServiceAccountKey').length, 1);
    assert.strictEqual(api.callsTo('createServiceAccount').length, 0); // account existed
    assert.strictEqual(jetpack.read(path.join(brandRoot, '.omega', 'secrets', 'service-account.json'), 'json').client_email, SA_EMAIL);
    // No per-target copy: dist/ staging pulls from .omega/secrets at build time
    assert.strictEqual(jetpack.exists(path.join(backendPath, 'functions', 'service-account.json')), false);
    assert.strictEqual(jetpack.exists(path.join(backendPath, 'service-account.json')), false);
  });

  test('service-account: a list of accounts Google does not answer stops the step, and no account, role or key is made', async () => {
    const sent = [];
    const firebase = clientOver(async (url, { method = 'GET' } = {}) => {
      if (method !== 'GET') sent.push(url);
      return url.endsWith('/serviceAccounts') && method === 'GET' ? unavailable() : {};
    });
    const brandRoot = tmpRoot(); // no key staged

    const result = await runOnly('service-account', firebase, { brandRoot });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(operationsOf(result.failed), ['service-account']);
    assert.match(result.failed[0].reason, /The service is currently unavailable/);
    assert.ok(!result.goOn, 'a read that fails stops the run');
    assert.deepStrictEqual(sent, []);
    assert.strictEqual(jetpack.exists(path.join(brandRoot, '.omega', 'secrets', 'service-account.json')), false);
  });

  test('service-account: the missing rights to make a scheduler job, a Pub/Sub topic and a task queue are granted on the PROJECT policy, in one write', async () => {
    const handler = require('../../../src/services/cloud/ensure/service-account.js');
    const converged = convergedResponses();
    const api = fakeFirebase({
      ...converged,
      getIamPolicy: () => ({
        bindings: converged.getIamPolicy().bindings.filter((b) => !MAKER_ROLES.includes(b.role)),
      }),
      setIamPolicy: {},
    });

    const result = await handler(handlerContext(brandConfig(), api, { brandRoot: stagedRoot() }));

    const writes = api.callsTo('setIamPolicy');
    assert.strictEqual(writes.length, 1, 'every missing role is granted in a single policy write');
    const held = writes[0].args[1].bindings.filter(({ members }) => members.includes(`serviceAccount:${SA_EMAIL}`)).map(({ role }) => role);
    assert.deepStrictEqual(MAKER_ROLES.filter((role) => !held.includes(role)), [], 'the deploy account carries each');
    assert.notStrictEqual(result.status, 'warned');
  });

  test('service-account: a missing actAs binding is granted on BOTH default runtime accounts', async () => {
    const handler = require('../../../src/services/cloud/ensure/service-account.js');
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: runtimePolicies(() => ({ bindings: [] })),
      setServiceAccountIamPolicy: {},
    });

    const result = await handler(handlerContext(brandConfig(), api, { brandRoot: stagedRoot() }));

    const writes = api.callsTo('setServiceAccountIamPolicy');
    assert.deepStrictEqual(writes.map((call) => call.args[1]), [APPSPOT_SA, COMPUTE_SA], 'one write per runtime account, and no more');
    for (const write of writes) {
      const binding = write.args[2].bindings.find((b) => b.role === ACT_AS_ROLE);
      assert.ok(binding.members.includes(`serviceAccount:${SA_EMAIL}`), `${write.args[1]} carries the deploy account under ${ACT_AS_ROLE}`);
    }
    assert.notStrictEqual(result.status, 'warned');
    assert.strictEqual(result.state.serviceAccount.email, SA_EMAIL);
  });

  test('service-account: the Admin account gets both rights on itself, to deploy functions that run as it and to sign their tokens', async () => {
    const handler = require('../../../src/services/cloud/ensure/service-account.js');
    let own = { bindings: [] };
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: (projectId, email) => (email === SA_EMAIL ? structuredClone(own) : actAsPolicy([`serviceAccount:${SA_EMAIL}`])),
      setServiceAccountIamPolicy: (projectId, email, policy) => { own = structuredClone(policy); return {}; },
    });

    const result = await handler(handlerContext(brandConfig(), api, { brandRoot: stagedRoot() }));

    assert.deepStrictEqual([...new Set(api.callsTo('setServiceAccountIamPolicy').map(({ args }) => args[1]))], [SA_EMAIL], 'its own policy alone is written');
    const held = own.bindings.filter(({ members }) => members.includes(`serviceAccount:${SA_EMAIL}`)).map(({ role }) => role);
    assert.deepStrictEqual(held.sort(), [ACT_AS_ROLE, SIGN_ROLE].sort());
    assert.notStrictEqual(result.status, 'warned');
  });

  test('service-account: a project with no App Engine account gets the other rights, and nothing warns', async () => {
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: (projectId, email) => {
        if (email === APPSPOT_SA) throw googleError('Unknown service account', 'NOT_FOUND');
        return { bindings: [] };
      },
      setServiceAccountIamPolicy: {},
    });

    const result = await runOnly('service-account', api, { brandRoot: stagedRoot() });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.warned, undefined);
    assert.deepStrictEqual([...new Set(api.callsTo('setServiceAccountIamPolicy').map(({ args }) => args[1]))].sort(), [COMPUTE_SA, SA_EMAIL].sort());
  });

  test('service-account: an account that already carries actAs is not written again', async () => {
    const handler = require('../../../src/services/cloud/ensure/service-account.js');
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: runtimePolicies((email) => (
        email === APPSPOT_SA ? actAsPolicy([`serviceAccount:${SA_EMAIL}`]) : { bindings: [] }
      )),
      setServiceAccountIamPolicy: {},
    });

    const result = await handler(handlerContext(brandConfig(), api, { brandRoot: stagedRoot() }));

    const writes = api.callsTo('setServiceAccountIamPolicy');
    assert.strictEqual(writes.length, 1, 'only the account that was missing it is written');
    assert.strictEqual(writes[0].args[1], COMPUTE_SA);
    assert.notStrictEqual(result.status, 'warned');
  });

  test('service-account: a dry run PLANS the actAs grant and writes nothing', async (t) => {
    const handler = require('../../../src/services/cloud/ensure/service-account.js');
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: runtimePolicies(() => ({ bindings: [] })),
    });
    captureConsole(t);
    const context = handlerContext(brandConfig(), api, { brandRoot: stagedRoot(), options: { dryRun: true } });

    await handler(context);

    assert.deepStrictEqual(api.mutations(), [], 'a dry run grants nothing');
    assert.ok(context.changes.length > 0);
    for (const { status, what } of context.changes) {
      assert.strictEqual(status, 'planned');
      assert.ok(what.includes(ACT_AS_ROLE), what);
    }
  });

  test('service-account: a refused actAs grant fails the step, names the role and prints the by-hand command', async (t) => {
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: runtimePolicies(() => ({ bindings: [] })),
      setServiceAccountIamPolicy: denied,
    });
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const result = await runOnly('service-account', api, { brandRoot: stagedRoot() });

    assertRefusedAlone(result, 'service-account', /The caller does not have permission/);
    const refused = wordsOf(result, 'failed');
    assert.ok(refused.length > 0);
    for (const what of refused) assert.ok(what.includes(ACT_AS_ROLE), what);
    assert.strictEqual(result.state.serviceAccount.email, SA_EMAIL, 'the key the rest of the run needs still travels');
    assert.match(lines.join('\n'), new RegExp(escapeRegex(`gcloud iam service-accounts add-iam-policy-binding ${APPSPOT_SA} --project ${PROJECT} --member="serviceAccount:${SA_EMAIL}" --role="${ACT_AS_ROLE}"`)));
  });

  test('service-account: a failed project number lookup is blamed on the LOOKUP, not on an account', async (t) => {
    const api = fakeFirebase({
      ...convergedResponses(),
      getProjectNumber: () => { throw new Error('caller lacks resourcemanager.projects.get'); },
    });
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const result = await runOnly('service-account', api, { brandRoot: stagedRoot() });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(operationsOf(result.failed), ['service-account']);
    assert.ok(!result.goOn, 'a read that fails stops the run');
    assert.match(result.failed[0].reason, /resourcemanager\.projects\.get/);
    assert.doesNotMatch(result.failed[0].reason, new RegExp(escapeRegex(APPSPOT_SA)), 'no account is named for a failure that happened before any account was read');
    assert.strictEqual(api.callsTo('setServiceAccountIamPolicy').length, 0, 'nothing was granted');
    assert.doesNotMatch(lines.join('\n'), /add-iam-policy-binding/, 'no by-hand command, because there is no account to paste into one');
  });

  /** The step over a project whose policy on `account` is read as `read` answers, every other account's being right. */
  async function readingAccount(account, read) {
    const api = fakeFirebase({
      ...convergedResponses(),
      getServiceAccountIamPolicy: runtimePolicies((email) => (email === account ? read() : actAsPolicy([`serviceAccount:${SA_EMAIL}`]))),
    });
    return { api, result: await runOnly('service-account', api, { brandRoot: stagedRoot() }) };
  }

  for (const account of [APPSPOT_SA, COMPUTE_SA]) {
    test(`service-account: who may act as ${account} not readable stops the step, and nothing is granted`, async () => {
      const { api, result } = await readingAccount(account, denied);

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(operationsOf(result.failed), ['service-account']);
      assert.match(result.failed[0].reason, /The caller does not have permission/);
      assert.ok(!result.goOn, 'a read that fails stops the run');
      assert.deepStrictEqual(api.mutations(), []);
    });
  }

  test('service-account: the compute account not made by Google yet is a warning, and nothing is granted', async () => {
    const { api, result } = await readingAccount(COMPUTE_SA, () => { throw googleError('Unknown service account', 'NOT_FOUND'); });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['service-account']);
    assert.deepStrictEqual(api.mutations(), []);
  });

  // ─── Authentication (manual flows → warned, config diffs → PATCH) ────────────
  test('authentication: disabled email sign-in is enabled; missing Google sign-in warns', async () => {
    const api = fakeFirebase({
      ...convergedResponses(),
      getIdentityConfig: NO_EMAIL_SIGN_IN,
      getIdpConfig: null, // Google sign-in not set up
      updateIdentityConfig: {},
    });

    const result = await runOnly('authentication', api);

    assert.strictEqual(result.status, 'warned'); // Google sign-in needs the console
    const patches = api.callsTo('updateIdentityConfig');
    assert.strictEqual(patches.length, 1);
    assert.strictEqual(patches[0].args[1].signIn.email.enabled, true);
    assert.strictEqual(api.callsTo('initializeIdentityPlatform').length, 0); // config existed
  });

  test('authentication: wrong-project OAuth client is flagged, credentials not saved', async () => {
    const api = fakeFirebase({
      ...convergedResponses(),
      getIdpConfig: { enabled: true, clientId: '999999-other.apps.googleusercontent.com', clientSecret: 's' },
    });
    const brandRoot = tmpRoot();

    const result = await runOnly('authentication', api, { brandRoot });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(jetpack.exists(path.join(brandRoot, '.omega', 'secrets', 'google-oauth.json')), false);
  });

  test('authentication: a project number that cannot be read stops the step, and no credentials are saved', async () => {
    const api = fakeFirebase({ ...convergedResponses(), getProjectNumber: denied });
    const brandRoot = tmpRoot();

    const result = await runOnly('authentication', api, { brandRoot });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(operationsOf(result.failed), ['authentication']);
    assert.match(result.failed[0].reason, /The caller does not have permission/);
    assert.ok(!result.goOn, 'a read that fails stops the run');
    assert.strictEqual(jetpack.exists(path.join(brandRoot, '.omega', 'secrets', 'google-oauth.json')), false);
  });

  test('authentication: an unchanged google-oauth.json is NOT rewritten on the next run', async () => {
    const handler = require('../../../src/services/cloud/ensure/authentication.js');
    const api = fakeFirebase(convergedResponses());
    // Redirect URIs already confirmed, so the run reaches the secret write
    // without the interactive flow
    const context = handlerContext(brandConfig({ cloud: { oauthRedirectsConfigured: true } }), api);
    const secretsPath = path.join(context.brandRoot, '.omega', 'secrets', 'google-oauth.json');

    await handler(context);
    assert.strictEqual(jetpack.read(secretsPath, 'json').clientSecret, 'fixture-secret');

    // Backdate so a rewrite is unmistakable (same-ms writes hide behind mtime)
    const backdated = new Date(Date.now() - 60_000);
    fs.utimesSync(secretsPath, backdated, backdated);

    await handler(context);

    assert.ok(fs.statSync(secretsPath).mtimeMs < Date.now() - 30_000, 'a converged secret is read-compared, never re-written');
  });

  test('authentication: a DRIFTED google-oauth.json is rewritten', async () => {
    const handler = require('../../../src/services/cloud/ensure/authentication.js');
    const api = fakeFirebase(convergedResponses());
    const context = handlerContext(brandConfig({ cloud: { oauthRedirectsConfigured: true } }), api);
    const secretsPath = path.join(context.brandRoot, '.omega', 'secrets', 'google-oauth.json');

    jetpack.write(secretsPath, { clientId: `${PROJECT_NUMBER}-abc.apps.googleusercontent.com`, clientSecret: 'rotated-away' });

    await handler(context);

    assert.strictEqual(jetpack.read(secretsPath, 'json').clientSecret, 'fixture-secret', 'the console is the source of truth — a stale secret is replaced');
  });

  test('authentication: interactive redirect-URI confirm, asked even under --yes, records completion in config', async (t) => {
    const handler = require('../../../src/services/cloud/ensure/authentication.js');
    const api = fakeFirebase(convergedResponses());
    const tty = openTtyPrompt();

    // Stub the real browser launch behind the press-Enter-to-open step
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });

    try {
      const context = handlerContext(brandConfig(), api, { options: { env: ownEnv({ OMEGA_YES: '1' }) } });
      const run = handler(context);
      await tty.answer('Press Enter to open the OAuth client settings', '\r');
      await tty.answer('Origins + redirect URIs configured in the OAuth client?', 'y\r');
      const result = await run;

      assert.notStrictEqual(result?.status, 'warned');
      assert.match(readConfigSource(context.brandRoot), /oauthRedirectsConfigured: true/);
      assert.strictEqual(opened.length, 1, 'Enter opened the OAuth client settings');
    } finally {
      tty.close();
    }
  });

  // Each is asked about, or warned of, while the brand has Google sign-in on.
  for (const [named, google, inProject] of [
    ['a project that has none', false, null],
    ['a project another brand set it up in', { enabled: false }, convergedResponses().getIdpConfig],
  ]) {
    test(`authentication: Google sign-in off, on ${named}: one line says so, and nothing is warned, opened, asked, saved or changed`, async (t) => {
      const lines = captureConsole(t);
      const opened = [];
      t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
      const tty = openTtyPrompt();
      t.after(() => tty.close());
      const api = fakeFirebase({ ...convergedResponses(), getIdpConfig: inProject });
      const brandRoot = tmpRoot('{ cloud: { shared: false } }');
      // A prompt waits for good, so the first thing one draws ends the case
      const asked = new Promise((resolve) => { tty.streams.output.once('data', (drawn) => resolve(`asked: ${drawn}`)); });

      const run = runOnly('authentication', api, { brandRoot, config: { ...brandConfig(), auth: { providers: { google } } } });
      const { status } = await Promise.race([run, asked.then((prompt) => ({ status: prompt }))]);

      assert.strictEqual(status, 'success');
      const said = lines.map(stripVTControlCharacters).filter((line) => /google sign-in/i.test(line));
      assert.strictEqual(said.length, 1, said.join('\n'));
      assert.ok(said[0].includes('Google sign-in is off (auth.providers.google)'), said[0]);
      assert.deepStrictEqual(opened, []);
      assert.strictEqual(jetpack.exists(path.join(brandRoot, '.omega', 'secrets', 'google-oauth.json')), false);
      assert.deepStrictEqual(api.mutations(), []);
    });
  }

  // A brand's websites share its one project, and each can say otherwise than the brand.
  const GOOGLE = { on: { auth: { providers: { google: { enabled: true } } } }, off: { auth: { providers: { google: false } } } };
  for (const [named, brand, web, docs, status] of [
    ['one website of a brand that has it off turns it on, so its setup and its consent screen are asked for', GOOGLE.off, {}, GOOGLE.on, 'warned'],
    ['every website of a brand that has it on turns it off, so both are left alone', GOOGLE.on, GOOGLE.off, GOOGLE.off, 'success'],
  ]) {
    test(`Google sign-in: ${named}`, async (t) => {
      captureConsole(t);
      const config = { ...brandConfig(), ...brand, targets: { web: { type: 'web', ...web }, docs: { type: 'web', ...docs }, backend: { type: 'backend' } } };
      const firebase = fakeFirebase({ ...convergedResponses(), getIdpConfig: null, listBrands: [INTERNAL_BRAND] });

      assert.strictEqual((await runOnly('authentication', firebase, { config })).status, status);
      assert.strictEqual((await runOnly('oauth-consent', firebase, { config })).status, status);
    });
  }

  test('authentication: the other sign-in providers that are on are named in one line, with the console page each is set up on by hand', async (t) => {
    const lines = captureConsole(t);
    const providers = { google: false, github: { enabled: true }, twitter: { enabled: true } };

    const { status } = await runOnly('authentication', fakeFirebase(convergedResponses()), { config: { ...brandConfig(), auth: { providers } } });

    assert.strictEqual(status, 'success');
    const said = lines.map(stripVTControlCharacters).filter((line) => /by hand/.test(line));
    assert.strictEqual(said.length, 1, said.join('\n'));
    for (const words of ['GitHub (github.com)', 'X (twitter.com)', `https://console.firebase.google.com/project/${PROJECT}/authentication/providers`]) {
      assert.ok(said[0].includes(words), said[0]);
    }
    assert.doesNotMatch(said[0], /Facebook/, 'one that is off is not named');
  });

  // ─── Cloud messaging ─────────────────────────────────────────────────────────
  test('cloud-messaging: missing VAPID key pair warns with console guidance', async () => {
    const handler = require('../../../src/services/cloud/ensure/cloud-messaging.js');
    const api = fakeFirebase({ isServiceEnabled: () => true });

    const result = await handler(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.mutations().length, 0);
  });

  test('cloud-messaging: interactive paste-back validates lengths and splits the pair across its two homes', async (t) => {
    const handler = require('../../../src/services/cloud/ensure/cloud-messaging.js');
    const api = fakeFirebase({ isServiceEnabled: () => true });
    const tty = openTtyPrompt();

    t.mock.method(opener, 'openExternal', async () => true);

    try {
      const env = ownEnv(['VAPID_PRIVATE_KEY']);
      const context = { ...handlerContext(brandConfig(), api), options: { env } };
      const run = handler(context);
      await tty.answer('Press Enter to open the Cloud Messaging settings', '\r');
      await tty.answer('VAPID public key:', 'too-short\r');
      // \x15 (ctrl-U) clears the rejected line before retyping
      await tty.answer('must be exactly 87 characters', `\x15${'B'.repeat(87)}\r`);
      await tty.answer('VAPID private key:', `${'p'.repeat(43)}\r`);
      const result = await run;

      // Public half → omega.json5 (it ships to every browser); private half →
      // the gitignored brand .env
      assert.match(readConfigSource(context.brandRoot), new RegExp(`vapidKey: "${'B'.repeat(87)}"`));
      assert.match(jetpack.read(path.join(context.brandRoot, '.env')), new RegExp(`VAPID_PRIVATE_KEY="${'p'.repeat(43)}"`));
      assert.ok(env.VAPID_PRIVATE_KEY === 'p'.repeat(43), 'the run\'s env holds the private half');
      assert.ok(!readConfigSource(context.brandRoot).includes('p'.repeat(43)));
      assert.notStrictEqual(result.status, 'warned');
      assert.strictEqual(api.mutations().length, 0);
    } finally {
      tty.close();
    }
  });

  // ─── SDK config drift check ──────────────────────────────────────────────────
  test('sdk-config: the missing omega.json5 cloud.config keys are written back, comments intact', async () => {
    const handler = require('../../../src/services/cloud/ensure/sdk-config.js');
    const api = fakeFirebase(convergedResponses());
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);

    // The fixture's cloud.config carries only projectId (its ONE home) —
    // every other SDK key is missing and must land.
    const result = await handler(handlerContext(brandConfig(), api, { brandRoot }));

    assert.strictEqual(result.status, undefined); // drift healed — success, not warned
    assert.deepStrictEqual(result.state.sdkConfig, EXPECTED_SDK);
    assert.deepStrictEqual(result.output.sdkConfig.updated.slice().sort(), Object.keys(EXPECTED_SDK).filter((k) => EXPECTED_SDK[k] && k !== 'projectId').sort());
    assert.strictEqual(api.callsTo('createWebApp').length, 0);

    const written = readConfigSource(brandRoot);
    assert.ok(written.includes(`apiKey: "${EXPECTED_SDK.apiKey}"`));
    assert.ok(written.includes(`authDomain: "${DOMAIN}"`)); // brand host: the build self-hosts /__/auth/*
    assert.ok(written.includes('// Fixture Brand — hand-edited writeback target'));
  });

  test('sdk-config: dry run warns with the paste block and leaves omega.json5 untouched', async () => {
    const handler = require('../../../src/services/cloud/ensure/sdk-config.js');
    const api = fakeFirebase(convergedResponses());
    const brandRoot = makeBrandRoot(FIREBASE_WRITEBACK_CONFIG);
    const before = readConfigSource(brandRoot);

    const result = await handler(handlerContext(brandConfig(), api, { brandRoot, options: { dryRun: true } }));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.state.sdkConfig, EXPECTED_SDK);
    assert.strictEqual(readConfigSource(brandRoot), before);
  });

  // ─── Hosting (one-pass converge) ─────────────────────────────────────────────
  test('hosting: missing domain is created, ownership TXT + unproxied CNAME written, warned pending', async () => {
    let created = false;
    const api = fakeFirebase({
      ...convergedResponses(),
      checkDomainStatus: () => (created
        ? {
          exists: true,
          verified: false,
          ownershipState: 'OWNERSHIP_PENDING',
          hostState: 'HOST_UNHOSTED',
          requiredDnsUpdates: [{
            domainName: `api.${DOMAIN}`,
            desired: { records: [
              { type: 'TXT', rdata: `hosting-site=${PROJECT}` },
              { type: 'A', rdata: '199.36.158.100' }, // must be skipped
            ] },
          }],
        }
        : { verified: false, exists: false }),
      createCustomDomain: () => { created = true; return {}; },
    });
    const cf = fakeCf();

    const result = await runOnly('hosting', api, { cloudflare: cf });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.state.hosting.domains[0].status, 'pending');
    assert.strictEqual(api.callsTo('createCustomDomain').length, 1);

    const writes = cf.mutations();
    const txt = writes.find((w) => w.body?.type === 'TXT');
    const cname = writes.find((w) => w.body?.type === 'CNAME');
    assert.strictEqual(txt.body.content, `hosting-site=${PROJECT}`);
    assert.strictEqual(cname.body.content, `${PROJECT}.web.app`);
    assert.strictEqual(cname.body.proxied, false); // unproxied until verified
    assert.ok(!writes.some((w) => w.body?.type === 'A')); // A records skipped
  });

  // The web INSTANCE is the subdomain and every instance shares ONE backend, so
  // the default site ensures api.<domain> and nothing per instance.
  test('hosting: a multi-instance brand still ensures api.<domain> alone', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');
    const api = fakeFirebase(convergedResponses());
    const config = brandConfig();
    config.targets.web = [{ id: 'main' }, { id: 'admin' }, { id: 'cdn' }];

    const result = await handler(handlerContext(config, api));

    assert.deepStrictEqual(result.state.hosting.domains, [{ domain: `api.${DOMAIN}`, status: 'verified' }]);

    // A config still carrying `brand.subdomains` adds no domain: nothing reads it
    const stale = brandConfig();
    stale.brand.subdomains = ['admin', 'cdn'];
    const staleResult = await handler(handlerContext(stale, fakeFirebase(convergedResponses())));
    assert.deepStrictEqual(staleResult.state.hosting.domains, [{ domain: `api.${DOMAIN}`, status: 'verified' }]);
  });

  test('hosting: cloud.apiSubdomain = false skips without touching anything', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');
    const api = fakeFirebase({});
    const config = brandConfig({ cloud: { apiSubdomain: false } });

    await handler(handlerContext(config, api));

    assert.strictEqual(api.calls.length, 0);
  });

  // ─── What Google refuses ─────────────────────────────────────────────────────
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

  test('cloud: a brand on the free plan gets a warning that names the plan for each part Google refuses it for want of billing, and no failure', async () => {
    const { firebase, result } = await walkDrifted({
      getProjectBillingInfo: { billingEnabled: false },
      listEnabledServices: WITHOUT_FCM,
      enableServices: () => {
        throw googleError(
          `Billing account for project '${PROJECT_NUMBER}' is not found. Billing must be enabled for activation of service(s) 'fcm.googleapis.com' to proceed.`,
          'FAILED_PRECONDITION',
          [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'UREQ_PROJECT_BILLING_NOT_FOUND', domain: 'serviceusage.googleapis.com' }],
        );
      },
      enableService: needsBilling,
      getFirestoreDatabase: NO_RECOVERY,
      enableFirestorePITR: needsBilling,
      getIdentityConfig: null,
      initializeIdentityPlatform: needsBilling,
      getStorageBucket: null,
      createDefaultStorageBucket: needsBilling,
    }, { cloud: { billingAccount: false } });

    assert.strictEqual(result.status, 'warned', 'so the command ends with 0');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['services', 'firestore', 'authentication', 'storage']);
    for (const { operation, reason } of result.warned) assert.match(reason, /Blaze/, operation);
    assert.deepStrictEqual(firebase.callsTo('updateIdentityConfig'), [], 'a setting builds on the sign-in setup');
  });

  test('storage: a refused bucket fails the step on a project whose id holds 409, the number Google answers for a thing there already', async () => {
    const projectId = 'fixture-409';
    const firebase = clientOver(async (url, { method = 'GET' } = {}) => {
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

  test('oauth-consent: defaults supportEmail to the AUTHORIZING user, never support@domain', async () => {
    const api = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: (projectId, title, email) => ({ name: 'projects/123/brands/b9', applicationTitle: title, supportEmail: email }),
    });

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

    assert.deepStrictEqual(api.callsTo('createBrand')[0].args, [PROJECT, 'Fixture Brand', 'owner@example.com']);
    assert.strictEqual(result.state.oauthConsent.supportEmail, 'owner@example.com');
  });

  test('oauth-consent: config supportEmail (owned Google Group) wins; no email at all warns without mutating', async () => {
    const grp = fakeFirebase({
      listBrands: [],
      createBrand: (projectId, title, email) => ({ name: 'b', applicationTitle: title, supportEmail: email }),
    });
    await ensureOAuthConsent(handlerContext(brandConfig({ cloud: { supportEmail: 'team@groups.example.com' } }), grp));
    assert.deepStrictEqual(grp.callsTo('createBrand')[0].args, [PROJECT, 'Fixture Brand', 'team@groups.example.com']);
    assert.strictEqual(grp.callsTo('getAuthenticatedEmail').length, 0, 'config wins — no lookup');

    const none = fakeFirebase({ listBrands: [], getAuthenticatedEmail: null });
    const result = await ensureOAuthConsent(handlerContext(brandConfig(), none));
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(none.callsTo('createBrand').length, 0, 'never sends a doomed value');
  });

  test('oauth-consent: with no usable support email, the line names the full path of the sign-in in use', async (t) => {
    const lines = captureConsole(t);
    // Google answers every question with nothing: no screen yet, and no address for the signed-in account
    t.mock.method(global, 'fetch', async () => Response.json({}));
    const companyRoot = mkTmp('omega-cloud-company-');
    const signIn = path.join(companyRoot, '.omega', 'auth', 'google-tokens.json');
    jetpack.write(signIn, { access_token: 'company-token', refresh_token: 'r', expiry: Date.now() + 3_600_000, scopes: GOOGLE_SCOPES });
    const config = brandConfig();

    // The whole service, so its own Google client reads the file the line names
    await cloudService.run({
      brandId: 'fixture-brand', brandRoot: tmpRoot(), companyRoot, brandConfig: config,
      brand: { id: 'fixture-brand', config, targets: [] }, targets: [],
      operations: [{ name: 'oauth-consent', ensure: true }],
      options: { env: ownEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OMEGA_NON_INTERACTIVE: '1' }) },
      serviceData: {},
    });

    const printed = stripVTControlCharacters(lines.join('\n'));
    assert.ok(printed.includes(`Re-auth to grant the email scope (delete ${signIn} and rerun), or set cloud.supportEmail to a Google Group you own`), printed);
  });

  test('oauth-consent: an External audience is a ✓ — nothing asks, nothing polls', async () => {
    const api = fakeFirebase({ listBrands: [{ ...INTERNAL_BRAND, orgInternalOnly: false }] });
    const tty = openTtyPrompt(); // interactive: a gate or a poll here would hang

    try {
      const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

      assert.strictEqual(result.state.oauthConsent.audience, 'External');
      assert.strictEqual(result.status, undefined, 'already External — a clean run');
      assert.strictEqual(api.callsTo('listBrands').length, 1, 'one read, no poll');
      assert.deepStrictEqual(api.mutations(), []);
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: Internal + interactive STOPS: ENTER opens the console page and polls until it flips', async (t) => {
    // Google gives no API write for the audience: the human flips it in the
    // console and the ensure watches the brand read for it
    let reads = 0;
    const api = fakeFirebase({
      listBrands: () => (++reads === 1 ? [INTERNAL_BRAND] : [{ ...INTERNAL_BRAND, orgInternalOnly: false }]),
    });
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(brandConfig(), api));
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Press Enter to open the consent audience page', '\r');
      const result = await run;

      assert.deepStrictEqual(opened, [AUDIENCE_URL]);
      assert.strictEqual(result.state.oauthConsent.audience, 'External');
      assert.strictEqual(result.status, undefined, 'the flip landed — nothing to warn about');
      assert.strictEqual(reads, 2, 'the initial read plus the poll re-read');
      assert.deepStrictEqual(api.mutations(), [], 'no write exists to attempt');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: a look at the audience Google does not answer never ends the wait, and the next one sees the flip', async (t) => {
    let looks = 0;
    const firebase = clientOver(async () => {
      looks += 1;
      if (looks === 2) unavailable();
      return { brands: [{ ...INTERNAL_BRAND, orgInternalOnly: looks === 1 }] };
    });
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(brandConfig(), firebase));
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Press Enter to open the consent audience page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', '\r');
      const result = await run;

      assert.strictEqual(result.state.oauthConsent.audience, 'External');
      assert.strictEqual(looks, 3, 'the first read, the look that failed and the one after it');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: (s) at the audience poll = later, so Internal is warned with the reason', async (t) => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] }); // never flips
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(brandConfig(), api));
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Press Enter to open the consent audience page', '\r');
      await tty.answer('(enter)=check now, (s)=skip', 's');
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.match(result.reason, /consent audience is Internal/);
      assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: Disable lands cloud.consentAudience: false and the next run never asks', async () => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });
    const brandRoot = makeBrandRoot(AUDIENCE_CONFIG);
    const config = brandConfig();
    const tty = openTtyPrompt();

    try {
      const run = ensureOAuthConsent(handlerContext(config, api, { brandRoot }));
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(result.status, undefined, 'a deliberate opt-out is not a warning');
      assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes('consentAudience: false'), 'the opt-out lands in omega.json5');
      assert.ok(!written.includes('enabled: false'), 'the whole cloud service never dies with the audience step');
      assert.ok(written.includes('// consentAudience lands beside it'), 'the comment-preserving writeback');

      // The next run reads the recorded `false`: no gate, no poll — either
      // would hang on this still-open TTY
      const second = await ensureOAuthConsent(handlerContext(config, api, { brandRoot }));
      assert.strictEqual(second.status, undefined, 'a recorded opt-out is silent forever');
      assert.strictEqual(second.state.oauthConsent.audience, 'Internal');
    } finally {
      tty.close();
    }
  });

  test('oauth-consent: a non-interactive run warns with the console URL and never asks', async (t) => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });
    const lines = captureConsole(t);

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /consent audience is Internal/);
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
    assert.ok(lines.join('\n').includes(AUDIENCE_URL), 'the console URL is printed');
    assert.strictEqual(api.callsTo('listBrands').length, 1, 'no poll without a TTY');
  });

  test('oauth-consent: a brand that sends nobody to Google, to sign in or to connect an account, keeps an Internal audience, and nothing asks', async (t) => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });
    const lines = captureConsole(t);
    const tty = openTtyPrompt(); // interactive: a gate or a poll here would hang
    t.after(() => tty.close());

    const result = await ensureOAuthConsent(handlerContext({
      ...brandConfig(), auth: { providers: { google: false } }, connections: { google: { enabled: false } },
    }, api));

    assert.strictEqual(result.status, undefined);
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
    assert.ok(!lines.join('\n').includes(AUDIENCE_URL), 'and nobody is sent to the console');
    assert.strictEqual(api.callsTo('listBrands').length, 1);
  });

  test('oauth-consent: with Google sign-in off, one website that lets people connect a Google account is enough to need an External one', async (t) => {
    captureConsole(t);
    const config = { ...brandConfig(), auth: { providers: { google: false } } };
    config.targets.web.connections = { google: { enabled: true } };

    const result = await ensureOAuthConsent(handlerContext(config, fakeFirebase({ listBrands: [INTERNAL_BRAND] })));

    assert.strictEqual(result.status, 'warned');
  });

  test('oauth-consent: a dry run plans the stopper without asking or writing', async () => {
    const api = fakeFirebase({ listBrands: [INTERNAL_BRAND] });

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api, { options: { dryRun: true } }));

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.status, undefined, 'a dry run plans, it never warns');
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
  });

  test('oauth-consent: a CREATED screen is born Internal — the audience goes through the same stopper', async () => {
    // Google creates API-made brands Internal, always: the create path reads
    // the returned brand and stops on it like any other
    const api = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: (projectId, title, email) => ({ name: 'projects/123/brands/b9', applicationTitle: title, supportEmail: email, orgInternalOnly: true }),
    });

    const result = await ensureOAuthConsent(handlerContext(brandConfig(), api));

    assert.strictEqual(result.status, 'warned');
    assert.match(result.reason, /consent audience is Internal/);
    assert.strictEqual(result.state.oauthConsent.audience, 'Internal');
  });

  test("oauth-consent: an 'already exists' create re-reads the screen and reports it", async () => {
    // The list lagged (or a concurrent run won): the screen still gets its
    // audience read and reported, instead of a run that says nothing
    let listed = 0;
    const api = fakeFirebase({
      listBrands: () => (listed++ === 0 ? [] : [{ ...INTERNAL_BRAND, orgInternalOnly: false }]),
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: () => { throw googleError('Requested entity already exists', 'ALREADY_EXISTS'); },
    });
    const context = handlerContext(brandConfig(), api);

    const result = await ensureOAuthConsent(context);

    assert.deepStrictEqual(ended(context), ['made']);
    assert.strictEqual(result.state.oauthConsent.audience, 'External');
    assert.strictEqual(result.state.oauthConsent.supportEmail, INTERNAL_BRAND.supportEmail);
  });

  test('oauth-consent: an org-less project is a warning that names the cause, and no failure', async (t) => {
    // Brand creation is org-only: an org-less project answers 400 "Project
    // must belong to an organization"
    const api = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: () => { throw googleError('Project must belong to an organization.', 'INVALID_ARGUMENT'); },
    });
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const result = await runOnly('oauth-consent', api);

    const printed = lines.join('\n');
    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.match(result.warned[0].reason, /belongs to no organization/);
    assert.match(printed, /belongs to no organization/);
    assert.doesNotMatch(printed, /Could not create/, 'a known cause never reads as a failure');
  });

  test('oauth-consent: the walk NAMES the console branding page: Google gives no API for it', async (t) => {
    // The logo, the home/privacy/terms links and the authorized domains live on
    // a page with no API, so the run cannot reconcile them: it names the page
    // and says what is safe to change right now.
    const lines = captureConsole(t);

    const existing = fakeFirebase({ listBrands: [{ ...INTERNAL_BRAND, orgInternalOnly: false }] });
    const result = await ensureOAuthConsent(handlerContext(brandConfig(), existing));

    const printed = lines.splice(0).join('\n');
    assert.strictEqual(result.status, undefined, 'naming a manual step never warns or fails the run');
    assert.ok(printed.includes(BRANDING_URL), `the branding page URL is named, got:\n${printed}`);
    assert.match(printed, /safe anytime/, 'the one-line checklist says links + authorized domains are safe anytime');
    assert.match(printed, /verification review/i, 'and that a logo upload starts the verification review');
    assert.deepStrictEqual(existing.mutations(), [], 'naming a page mutates nothing');

    // The freshly CREATED screen gets the same naming — a new project is
    // exactly where the branding page has never been touched
    const created = fakeFirebase({
      listBrands: [],
      getAuthenticatedEmail: 'owner@example.com',
      createBrand: (projectId, title, email) => ({ name: 'projects/123/brands/b9', applicationTitle: title, supportEmail: email }),
    });
    await ensureOAuthConsent(handlerContext(brandConfig(), created));

    assert.ok(lines.join('\n').includes(BRANDING_URL), 'the created screen names the branding page too');
  });

  test('project-flow: selecting an existing project lands cloud.config.projectId in omega.json5', async () => {
    const api = {
      listProjects: async () => [
        { projectId: 'other-proj', displayName: 'Other' },
        { projectId: 'fixture-brand', displayName: 'Fixture Brand' },
      ],
    };
    const brandRoot = makeBrandRoot(PROJECT_FLOW_CONFIG);
    const context = projectFlowContext(brandRoot);
    const tty = openTtyPrompt();

    try {
      const run = resolveFirebaseProject(context, api);
      await tty.answer('Set up now?', '\r'); // Yes
      // Cursor lands on the brand match "Fixture Brand (fixture-brand)"
      await tty.answer('Select Firebase project:', '\r');
      const projectId = await run;

      assert.strictEqual(projectId, 'fixture-brand');
      assert.strictEqual(context.brandConfig.cloud.config.projectId, 'fixture-brand');
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes('projectId: "fixture-brand"'));
      assert.ok(written.includes('// projectId lands under cloud.config'));
    } finally {
      tty.close();
    }
  });

  test('project-flow: create-new prompts id + name and creates inside the configured organization', async () => {
    const google = projectGoogle();
    const brandRoot = makeBrandRoot(PROJECT_FLOW_CONFIG);

    const { projectId, context } = await makeProject(google, brandRoot);

    assert.strictEqual(projectId, 'fixture-brand');
    assert.deepStrictEqual(google.projects, [{ projectId: 'fixture-brand', name: 'Fixture Brand', parent: { type: 'organization', id: '123456789' } }]);
    assert.deepStrictEqual(google.onFirebase, ['fixture-brand']);
    assert.deepStrictEqual(ended(context), ['made', 'made'], 'the Google project, then Firebase on it');
    assert.ok(readConfigSource(brandRoot).includes('projectId: "fixture-brand"'));
  });

  test('project-flow: a project Google refuses to make fails the service under `setup`: nothing is saved, no step runs, and the run may go on', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    // `shared` is answered, so the project is the one thing asked for
    const source = `{ brand: { id: 'fixture-brand' }, cloud: { shared: false, organizationId: "123456789" } }\n`;
    const brandRoot = makeBrandRoot(source);
    const config = brandConfig({ cloud: { shared: false, organizationId: '123456789' } });
    config.cloud.config.projectId = null;
    const google = projectGoogle({ refuse: denied });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const run = runService(config, { firebase: google.api, brandRoot });
    await answerNewProject(tty);
    const result = await run;

    assertRefusedAlone(result, 'setup', /The caller does not have permission/);
    assert.strictEqual(readConfigSource(brandRoot), source);
    assert.deepStrictEqual(operationsOf(result.changes), ['setup'], 'no step ran');
    assert.deepStrictEqual(google.onFirebase, []);
  });

  test('project-flow: Firebase refused on a project Google just made is a failure that saves no id, and the next run adds Firebase to that same project', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const google = projectGoogle({ refuse: (address) => address.endsWith(':addFirebase') && denied() });
    const brandRoot = makeBrandRoot(PROJECT_FLOW_CONFIG);

    const first = await makeProject(google, brandRoot);

    assert.strictEqual(first.projectId, null);
    assert.deepStrictEqual(ended(first.context), ['made', 'failed']);
    assert.strictEqual(readConfigSource(brandRoot), PROJECT_FLOW_CONFIG);

    google.refuse = () => {};
    const second = await makeProject(google, brandRoot);

    assert.strictEqual(second.projectId, 'fixture-brand');
    assert.deepStrictEqual(ended(second.context), ['made'], 'Firebase alone');
    assert.strictEqual(google.projects.length, 1, 'no second project is asked for');
    assert.deepStrictEqual(google.onFirebase, ['fixture-brand']);
    assert.ok(readConfigSource(brandRoot).includes('projectId: "fixture-brand"'));
  });

  // ─── A role for the account omega signed in with ─────────────────────────────
  test('cloud: a project omega\'s account has no role on gets one from a second `gcloud` account, as one made change under `setup`, and the steps run', { skip: NO_RECORDED_TOOLS }, async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);

    const { result, firebase, grants } = await runShutOut();

    assert.strictEqual(result.status, 'success', result.error);
    assert.deepStrictEqual(ended(result, 'setup'), ['made']);
    assert.strictEqual(grants.length, 1);
    assert.ok(firebase.callsTo('getGcpProject').length > 0, 'the step ran');
  });

  test('cloud: a dry run on a project omega\'s account has no role on gives none: it plans the one change, and the service steps aside', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const { result, firebase, grants } = await runShutOut({ options: { dryRun: true } });

    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(grants, []);
    assert.deepStrictEqual(ended(result, 'setup'), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(firebase.calls, [], 'no step ran');
  });

  test('cloud: a project no `gcloud` account can give a role on fails the service with Google\'s refusal, no step runs, and the run may go on', { skip: NO_RECORDED_TOOLS }, async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);

    const { result, firebase, grants } = await runShutOut({ refuses: true });

    assertRefusedAlone(result, 'setup', /The caller does not have permission/);
    assert.ok(grants.length > 0);
    assert.deepStrictEqual(firebase.calls, [], 'no step ran');
  });

  test('project-flow: create-new with no org configured asks: the picked org is saved in omega.json5 and holds the project', async () => {
    const google = projectGoogle({ organizations: [ORGANIZATION] });
    const brandRoot = makeBrandRoot(NO_ORGANIZATION);

    // The cursor is on the only real org, so ENTER picks it
    const { projectId } = await makeProject(google, brandRoot, { organization: '\r' });

    assert.strictEqual(projectId, 'fixture-brand');
    assert.deepStrictEqual(google.projects.map(({ parent }) => parent), [{ type: 'organization', id: '999888777' }]);
    assert.ok(readConfigSource(brandRoot).includes('organizationId: "999888777"'));
  });

  test('project-flow: org opt-out creates the project standalone and lands cloud.organizationId: false', async () => {
    const google = projectGoogle({ organizations: [ORGANIZATION] });
    const brandRoot = makeBrandRoot(NO_ORGANIZATION);

    // DOWN past the org to "No organization: create it standalone"
    const { projectId, context } = await makeProject(google, brandRoot, { organization: `${DOWN_ARROW}\r` });

    assert.strictEqual(projectId, 'fixture-brand');
    // The config-flow suite pins that the landed false short-circuits every later ask
    assert.deepStrictEqual(google.projects.map(({ parent }) => parent), [undefined]);
    assert.ok(readConfigSource(brandRoot).includes('organizationId: false'));
    assert.strictEqual(context.brandConfig.cloud.organizationId, false);
  });

  test('project-flow: an org picked for a project Google then refuses is not saved, and the next run asks for it again', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const google = projectGoogle({ organizations: [ORGANIZATION], refuse: denied });
    const brandRoot = makeBrandRoot(NO_ORGANIZATION);

    const refused = await makeProject(google, brandRoot, { organization: '\r' });

    assert.strictEqual(refused.projectId, null);
    assert.strictEqual(readConfigSource(brandRoot), NO_ORGANIZATION);

    // Answered with the other choice, so what is saved is this run's own pick
    google.refuse = () => {};
    await makeProject(google, brandRoot, { organization: `${DOWN_ARROW}\r` });
    assert.ok(readConfigSource(brandRoot).includes('organizationId: false'));
  });

  // ─── Hosting: interactive verification poll ──────────────────────────────────
  test('hosting: a refused record ends the wait before it starts, since Firebase can never see what Cloudflare refused', async () => {
    const api = fakeFirebase({
      ...convergedResponses(),
      checkDomainStatus: {
        verified: false, exists: true, ownershipState: 'OWNERSHIP_PENDING', hostState: 'HOST_UNHOSTED',
        requiredDnsUpdates: [{ domainName: `api.${DOMAIN}`, desired: { records: [{ type: 'TXT', rdata: `hosting-site=${PROJECT}` }] } }],
      },
    });
    const tty = openTtyPrompt();

    try {
      const run = runOnly('hosting', api, { brandRoot: stagedRoot('{ cloud: { shared: false } }'), cloudflare: fakeCf({ refuse: forbidden }) });
      // A wait renders before the run could settle, so whichever comes first says whether it waited
      const waited = await Promise.race([run.then(() => false), waitForOutput(tty.streams, 'check now').then(() => true)]);
      if (waited) await tty.answer('check now', 's'); // release it, then fail

      assertRefusedAlone(await run, 'hosting', /Authentication error/);
      assert.strictEqual(waited, false);
    } finally {
      tty.close();
    }
  });

  test('hosting: interactive run polls until verified, writing the mid-poll ACME record and proxying the CNAME', async () => {
    const handler = require('../../../src/services/cloud/ensure/hosting.js');
    const OWNERSHIP = { type: 'TXT', rdata: `hosting-site=${PROJECT}` };
    const ACME = { type: 'TXT', rdata: 'acme-validation-token' };
    const updates = (records, domainName = `api.${DOMAIN}`) => [{ domainName, desired: { records } }];

    // missing → created-pending (1 required record) → still-pending with the
    // ACME challenge added (2 records — must be written mid-poll) → verified
    let checks = 0;
    const api = fakeFirebase({
      ...convergedResponses(),
      createCustomDomain: {},
      checkDomainStatus: () => {
        checks++;
        if (checks === 1) return { verified: false, exists: false };
        if (checks === 2) return { verified: false, exists: true, ownershipState: 'OWNERSHIP_PENDING', hostState: 'HOST_UNHOSTED', requiredDnsUpdates: updates([OWNERSHIP]) };
        if (checks === 3) return { verified: false, exists: true, ownershipState: 'OWNERSHIP_ACTIVE', hostState: 'HOST_UNHOSTED', requiredDnsUpdates: [...updates([OWNERSHIP]), ...updates([ACME], `_acme-challenge.api.${DOMAIN}`)] };
        return { verified: true };
      },
    });
    const cf = fakeCf();
    const tty = openTtyPrompt();

    try {
      const run = handler(handlerContext(brandConfig(), api, { cloudflareApi: cf }));
      // ENTER = "check now" — keep nudging so the poll never waits an interval
      await tty.answer('check now', '\r');
      const nudge = setInterval(() => { tty.answer('check now', '\r').catch(() => {}); }, 80);
      let result;
      try {
        result = await run;
      } finally {
        clearInterval(nudge);
      }

      assert.notStrictEqual(result.status, 'warned');
      assert.strictEqual(result.state.hosting.domains[0].status, 'verified');
      assert.ok(checks >= 4);

      const writes = cf.mutations();
      assert.ok(writes.some((w) => w.body?.content === ACME.rdata)); // ACME TXT written mid-poll
      assert.ok(writes.some((w) => w.body?.type === 'CNAME' && w.body?.proxied === true)); // proxied after verify
    } finally {
      tty.close();
    }
  });
});
