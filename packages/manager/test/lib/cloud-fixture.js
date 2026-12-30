/**
 * Cloud service fixtures shared by the cloud test files: real brand roots,
 * the brand config, a method-level recording fake of the FirebaseAPI surface,
 * a Cloudflare fake for hosting, the answers a fully converged project gives, and
 * the runs over them, of the service or of one step alone. `throughWaits`, the
 * clock of a case about a wait, serves every service's suite.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp, ownEnv } = require('@omega.js/devkit/test');

const { OPERATIONS, DEFAULTS } = require('../../src/config.js');
const service = require('../../src/services/cloud/index.js');
const { FirebaseAPI } = require('../../src/services/cloud/lib/firebase-api.js');
const { apiError } = require('./edge-fixture.js');

const DOMAIN = 'fixture-brand.test';
const PROJECT = 'fixture-proj';
const PROJECT_NUMBER = '123456789';
const SA_EMAIL = `firebase-adminsdk-x1@${PROJECT}.iam.gserviceaccount.com`;
const ZONE = { id: 'zone-1', name: DOMAIN, status: 'active' };
// The two default runtime accounts of a project, and the ones Pub/Sub and Eventarc work as
const APPSPOT_SA = `${PROJECT}@appspot.gserviceaccount.com`;
const COMPUTE_SA = `${PROJECT_NUMBER}-compute@developer.gserviceaccount.com`;
const PUBSUB_SA = `service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com`;
const EVENTARC_SA = `service-${PROJECT_NUMBER}@gcp-sa-eventarc.iam.gserviceaccount.com`;
// The role that lets the deploy account act as an account, and the one that lets a caller sign tokens as one
const ACT_AS_ROLE = 'roles/iam.serviceAccountUser';
const SIGN_ROLE = 'roles/iam.serviceAccountTokenCreator';
// What lets the deploy account make a scheduled function's job
const SCHEDULER_ROLE = 'roles/cloudscheduler.admin';

// The rights a functions deploy needs of Google's own accounts, on the project
const DEPLOY_RIGHTS = [
  { role: 'roles/eventarc.serviceAgent', email: EVENTARC_SA },
  { role: SIGN_ROLE, email: PUBSUB_SA },
  { role: 'roles/pubsub.serviceAgent', email: PUBSUB_SA },
  { role: 'roles/run.invoker', email: COMPUTE_SA },
  { role: 'roles/eventarc.eventReceiver', email: COMPUTE_SA },
  { role: 'roles/cloudbuild.builds.builder', email: COMPUTE_SA },
  { role: 'roles/artifactregistry.writer', email: COMPUTE_SA },
  { role: 'roles/storage.objectAdmin', email: COMPUTE_SA },
];

// The handler's REQUIRED_SERVICES list, pinned (drift here should fail loudly)
const ALL_SERVICES = [
  'serviceusage.googleapis.com', 'firebase.googleapis.com', 'firestore.googleapis.com',
  'firebasestorage.googleapis.com', 'firebasehosting.googleapis.com', 'firebasedatabase.googleapis.com',
  'identitytoolkit.googleapis.com', 'cloudfunctions.googleapis.com', 'cloudbuild.googleapis.com',
  'run.googleapis.com', 'artifactregistry.googleapis.com', 'iap.googleapis.com',
  'recaptchaenterprise.googleapis.com', 'fcm.googleapis.com',
  'eventarc.googleapis.com', 'pubsub.googleapis.com', 'cloudscheduler.googleapis.com', 'iamcredentials.googleapis.com',
  'compute.googleapis.com', 'cloudbilling.googleapis.com', 'firebaseextensions.googleapis.com',
];

// The rule Firebase's own deploy sets on the store of its images: one older than a day is deleted
const IMAGE_RULE = 'firebase-functions-cleanup';
const IMAGE_STORE = {
  name: `projects/${PROJECT}/locations/us-central1/repositories/gcf-artifacts`,
  format: 'DOCKER',
  cleanupPolicies: { [IMAGE_RULE]: { id: IMAGE_RULE, action: 'DELETE', condition: { tagState: 'ANY', olderThan: '86400s' } } },
};

const DEFAULT_ROOT_CONFIG = `{\n  brand: { id: 'fixture-brand' },\n}\n`;

// A brand's file a step writes back to, its comment there to be kept
const FIREBASE_WRITEBACK_CONFIG = `// Fixture Brand: hand-edited writeback target
{
  brand: { id: 'fixture-brand' },
}
`;

// The consent screen of a project whose audience is Internal
const INTERNAL_BRAND = { name: `projects/${PROJECT_NUMBER}/brands/b1`, applicationTitle: 'Fixture Brand', supportEmail: 'owner@example.com', orgInternalOnly: true };

// Every fixture root is a real brand root: the auth redirect confirm and the
// VAPID paste-back land in config/omega.json5
function tmpRoot(source = DEFAULT_ROOT_CONFIG) {
  const root = mkTmp('omega-manager-fb-');
  jetpack.write(path.join(root, 'config', 'omega.json5'), source);
  return root;
}

// ONE cloud home: the provisioning fields, the platform-level org + billing
// account, and the app config all live under `cloud`.
function brandConfig({ cloud = {}, sdkConfig } = {}) {
  const config = {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: `https://${DOMAIN}` },
    cloud: {
      ...structuredClone(DEFAULTS.cloud),
      ...cloud,
      config: { projectId: PROJECT, ...(sdkConfig || {}), ...(cloud.config || {}) },
    },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
  };
  if (sdkConfig) {
    config.cloud.provider = 'firebase';
  }
  return config;
}

const MUTATING_METHODS = new Set([
  'linkBillingAccount', 'enableService', 'enableServices', 'setIamPolicy',
  'updateProjectName', 'createWebApp', 'updateWebAppDisplayName', 'createBrand',
  'createServiceAccount', 'createServiceAccountKey', 'setServiceAccountIamPolicy', 'createHostingSite',
  'createCustomDomain', 'undeleteCustomDomain', 'createFirestoreDatabase',
  'enableFirestorePITR', 'createRealtimeDatabase', 'createDefaultStorageBucket',
  'initializeIdentityPlatform', 'updateIdentityConfig', 'moveProject', 'generateServiceIdentity',
  'createImageStore', 'setImageRule',
]);

const API_METHODS = [
  ...MUTATING_METHODS,
  'getProjectBillingInfo', 'listEnabledServices', 'getProjectNumber', 'getIamPolicy',
  'getGcpProject', 'listWebApps', 'getWebAppConfig', 'listBrands', 'listServiceAccounts',
  'listHostingSites', 'checkDomainStatus', 'getFirestoreDatabase', 'listRealtimeDatabases',
  'getIdentityConfig', 'getIdpConfig', 'getStorageBucket', 'isServiceEnabled', 'getServiceAccountIamPolicy',
  'getAuthenticatedEmail', 'listBillingAccounts', 'listOrganizations', 'getProjectOrganization',
  'getImageStore',
];

/**
 * Recording fake FirebaseAPI. `responses` maps method name to a value or a
 * function of the call args (functions may throw to simulate API errors).
 * Static values are cloned per call so handlers can't mutate shared fixtures;
 * missing keys throw, so any unexpected call fails loudly.
 */
function fakeFirebase(responses = {}) {
  const api = { calls: [], responses };

  for (const name of API_METHODS) {
    api[name] = async (...args) => {
      api.calls.push({ method: name, args });
      const responder = api.responses[name];
      if (responder === undefined) {
        throw new Error(`fakeFirebase: no response for "${name}"`);
      }
      return typeof responder === 'function' ? responder(...args) : structuredClone(responder);
    };
  }

  api.mutations = () => api.calls.filter((c) => MUTATING_METHODS.has(c.method));
  api.callsTo = (name) => api.calls.filter((c) => c.method === name);
  return api;
}

/**
 * Cloudflare fake for hosting's DNS reads/writes + TLS-coverage lookups.
 * Defaults model a free zone: /acm/total_tls rejects (no ACM entitlement,
 * like the real API) and the only certificate pack is the Universal one.
 * Pass an Error as certPacks/totalTls to simulate a lookup failure. `refuse` is
 * asked about each write, and refuses it by throwing.
 */
function fakeCf({ zone = ZONE, records = [], certPacks, totalTls, refuse = () => {} } = {}) {
  const api = { calls: [], records };

  api.getZoneByName = async () => zone;
  api.makeRequest = async (endpoint, options = {}) => {
    const method = options.method || 'GET';
    api.calls.push({ method, endpoint, body: options.body ? JSON.parse(options.body) : undefined });

    if (method === 'GET') {
      if (endpoint.includes('/acm/total_tls')) {
        if (totalTls instanceof Error) throw totalTls;
        if (!totalTls) throw apiError([{ code: 1001, message: 'no ACM entitlement' }], 403);
        return { success: true, result: totalTls };
      }
      if (endpoint.includes('/ssl/certificate_packs')) {
        if (certPacks instanceof Error) throw certPacks;
        return {
          success: true,
          result: certPacks || [{ type: 'universal', status: 'active', hosts: [zone.name, `*.${zone.name}`] }],
        };
      }
      const url = new URL(`https://cf.test${endpoint}`);
      const type = url.searchParams.get('type');
      const name = url.searchParams.get('name');
      return { success: true, result: api.records.filter((r) => r.type === type && r.name === name) };
    }

    refuse(api.calls.at(-1));
    return { success: true, result: {} };
  };

  api.mutations = () => api.calls.filter((c) => c.method !== 'GET');
  return api;
}

/** The zone of a brand whose api domain is already served, so hosting has nothing to write. */
const convergedCf = () => fakeCf({
  records: [{ id: 'c1', type: 'CNAME', name: `api.${DOMAIN}`, content: `${PROJECT}.web.app`, proxied: true }],
});

// The HTTP status Google answers each of its own words with
const HTTP_STATUS = {
  INVALID_ARGUMENT: 400, FAILED_PRECONDITION: 400, PERMISSION_DENIED: 403, NOT_FOUND: 404, ALREADY_EXISTS: 409, ABORTED: 409,
  RESOURCE_EXHAUSTED: 429, INTERNAL: 500, UNAVAILABLE: 503,
};

/** A failed answer as the real Google client throws it: Google's words, its details, and its `status`, a word or, without one, the number. */
const googleError = (message, status, details = null) => Object.assign(new Error(`Google API Error: ${message}`), { status, httpStatus: HTTP_STATUS[status] ?? status, details });

// Google at a time it cannot answer
function unavailable() {
  throw googleError('The service is currently unavailable.', 'UNAVAILABLE');
}

// An account with no role for the call: the client adds who asked, on lines of its own
function denied() {
  throw googleError('The caller does not have permission\n      → acting Google identity: owner@example.com', 'PERMISSION_DENIED');
}

// Google's answer on any API whose project has no billing
function needsBilling() {
  throw googleError(
    `This API method requires billing to be enabled. Please enable billing on project #${PROJECT_NUMBER} by visiting https://console.developers.google.com/billing/enable?project=${PROJECT_NUMBER} then retry.`,
    'PERMISSION_DENIED',
    [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'BILLING_DISABLED', domain: 'googleapis.com' }],
  );
}

// Google's answer on an API that is off, and for a while on one just turned on: it names the API it means
function serviceOff(service) {
  throw googleError(
    `${service} has not been used in project ${PROJECT_NUMBER} before or it is disabled. If you enabled this API recently, wait a few minutes for the action to propagate to our systems and retry.`,
    'PERMISSION_DENIED',
    [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', domain: 'googleapis.com', metadata: { service, consumer: `projects/${PROJECT_NUMBER}` } }],
  );
}

/** An answer Google gives from the third look on: `refuse` throws its refusal of the first two. */
function atThirdLook(refuse, answer = () => ({})) {
  let looks = 0;
  return (...args) => {
    looks += 1;
    if (looks < 3) refuse(...args);
    return answer(...args);
  };
}

/**
 * The store of a project's images, as Artifact Registry keeps it in us-central1.
 *
 * @param {object|null} repository - What the project holds at the start, null for none
 * @returns {{ answer: Function, held: function(): object|null }} `answer(url, options)`, what Google
 *   answers a request, and the store as it stands
 */
function imageRegistry(repository) {
  const [, list] = IMAGE_STORE.name.match(/^(.*)\/[^/]+$/);
  let store = structuredClone(repository);

  const answer = (url, { method = 'GET', body } = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes('/operations/')) return { done: true, response: {} };

    const named = pathname.endsWith(`/${IMAGE_STORE.name}`) || (pathname.endsWith(`/${list}`) && searchParams.get('repositoryId') === 'gcf-artifacts');
    if (!named || (!store && method !== 'POST')) throw googleError('Requested entity was not found.', 'NOT_FOUND');
    if (method === 'GET') return structuredClone(store);

    if (store && method === 'POST') throw googleError('the repository already exists', 'ALREADY_EXISTS');
    store = { ...store, name: IMAGE_STORE.name, ...JSON.parse(body) };
    return method === 'POST' ? { name: `${list.replace('/repositories', '')}/operations/op-1` } : structuredClone(store);
  };

  return { answer, held: () => structuredClone(store) };
}

/** The real client over `makeRequest`, the one place it asks Google: what it does with an answer is its own. */
const clientAsking = (makeRequest) => Object.assign(new FirebaseAPI({ clientId: 'x', clientSecret: 'y' }), { auth: { makeRequest: async (url, options) => makeRequest(url, options) } });

/**
 * The image store of a project behind the real client's three calls on it.
 *
 * @param {object|null} repository - What the project holds at the start, null for none
 * @returns {{ responses: object, held: function(): object|null }} `fakeFirebase`'s answers, and the store as it stands
 */
function imageStore(repository) {
  const { answer, held } = imageRegistry(repository);
  const client = clientAsking(answer);

  return {
    held,
    responses: Object.fromEntries(['getImageStore', 'createImageStore', 'setImageRule'].map((name) => [name, (...args) => client[name](...args)])),
  };
}

// The shortest time between two looks of a wait. Shorter timers are the ones `fetch` keeps its connections by
const LOOK_MS = 2000;

// Past every limit of a wait, so a run still going then waits for good
const NO_END_MS = 2 * 60 * 60 * 1000;

/**
 * A run on a clock of the case's own: each wait between two looks ends at once and moves the
 * clock on by its length, so ten minutes take no time, and a wait with no end fails.
 *
 * @param {import('node:test').TestContext} t - The case
 * @param {function(): Promise<*>} start - Starts the run, once the clock is the case's
 * @param {number[]} [waits] - Takes the length of each wait, for a case about how long a run waited
 * @returns {Promise<*>} What the run gave
 */
async function throughWaits(t, start, waits = []) {
  const { setTimeout: realTimeout } = globalThis;
  const started = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: started });
  const { mock } = t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (!(ms >= LOOK_MS)) return realTimeout(fn, ms, ...args);
    if (Date.now() - started > NO_END_MS) throw new Error('the run still waits after two hours');
    t.mock.timers.setTime(Date.now() + ms);
    waits.push(ms);
    return realTimeout(fn, 0, ...args);
  });
  try {
    return await start();
  } finally {
    mock.restore();
    t.mock.timers.reset();
  }
}

function runService(config, { firebase, cloudflare, options = {}, serviceData = {}, brandRoot, companyRoot = null, companyConfig = null, targetDirs = [], operations = OPERATIONS.cloud } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || tmpRoot(),
    companyRoot,
    companyConfig,
    brandConfig: config,
    brand: { id: 'fixture-brand', config, targets: Object.keys(config.targets || {}), targetDirs },
    targetDirs,
    operations,
    options,
    serviceData,
    firebaseApi: firebase,
    cloudflareApi: cloudflare,
  });
}

/** The SDK config the converged fixture serves (authDomain pre-swap). */
const RAW_SDK = {
  apiKey: 'AIzaFAKE12345',
  authDomain: `${PROJECT}.firebaseapp.com`,
  projectId: PROJECT,
  storageBucket: `${PROJECT}.firebasestorage.app`,
  messagingSenderId: PROJECT_NUMBER,
  appId: `1:${PROJECT_NUMBER}:web:abc123`,
  measurementId: 'G-FAKE1',
};

/** What sdk-config derives from RAW_SDK: authDomain becomes the BRAND host
 * (first-party redirect under storage partitioning; the build self-hosts
 * /__/auth/*) + default RTDB URL. */
const EXPECTED_SDK = {
  ...RAW_SDK,
  authDomain: DOMAIN,
  databaseURL: `https://${PROJECT}-default-rtdb.firebaseio.com`,
};

/** A right as a policy carries it. */
const binding = ({ role, email }) => ({ role, members: [`serviceAccount:${email}`] });

/** Every read a fully-converged project answers. */
function convergedResponses() {
  return {
    getProjectBillingInfo: { billingEnabled: true, billingAccountName: 'billingAccounts/FIXTURE' },
    listEnabledServices: [...ALL_SERVICES],
    getProjectNumber: PROJECT_NUMBER,
    getIamPolicy: () => ({
      bindings: [
        ...DEPLOY_RIGHTS.map(binding),
        ...[
          'roles/firebase.admin', 'roles/firebaseauth.admin', 'roles/datastore.owner', 'roles/serviceusage.serviceUsageAdmin',
          SCHEDULER_ROLE, 'roles/pubsub.editor', 'roles/cloudtasks.queueAdmin',
        ].map((role) => binding({ role, email: SA_EMAIL })),
      ],
    }),
    getGcpProject: { displayName: 'Fixture Brand' },
    listWebApps: [{ appId: 'app-1', displayName: 'Web App' }],
    getWebAppConfig: { ...RAW_SDK },
    listBrands: [{ name: `projects/${PROJECT_NUMBER}/brands/b1`, applicationTitle: 'Fixture Brand', supportEmail: `support@${DOMAIN}`, orgInternalOnly: false }],
    listServiceAccounts: [{ email: SA_EMAIL }],
    // The deploy grant lives on each account's OWN policy, and the account the functions run as signs tokens too
    getServiceAccountIamPolicy: (projectId, email) => ({
      bindings: [ACT_AS_ROLE, ...(email === SA_EMAIL ? [SIGN_ROLE] : [])].map((role) => binding({ role, email: SA_EMAIL })),
    }),
    listHostingSites: [{ name: `projects/${PROJECT}/sites/${PROJECT}` }],
    checkDomainStatus: { exists: true, verified: true, ownershipState: 'OWNERSHIP_ACTIVE', hostState: 'HOST_ACTIVE', requiredDnsUpdates: [] },
    getFirestoreDatabase: { locationId: 'nam5', pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED' },
    listRealtimeDatabases: [{ name: `projects/${PROJECT}/locations/us-central1/instances/${PROJECT}-default-rtdb`, databaseUrl: `https://${PROJECT}-default-rtdb.firebaseio.com` }],
    getIdentityConfig: {
      signIn: { email: { enabled: true, passwordRequired: true } },
      emailPrivacyConfig: { enableImprovedEmailPrivacy: true },
      autodeleteAnonymousUsers: true,
      passwordPolicyConfig: {
        passwordPolicyEnforcementState: 'ENFORCE',
        forceUpgradeOnSignin: false,
        passwordPolicyVersions: [{ customStrengthOptions: { minPasswordLength: 8, maxPasswordLength: 128 } }],
      },
      authorizedDomains: [DOMAIN, `${PROJECT}.firebaseapp.com`, `${PROJECT}.web.app`, 'localhost'],
      // Nobody deletes their own sign-in at Google, and anybody may sign up
      client: { permissions: { disabledUserDeletion: true } },
    },
    getIdpConfig: { enabled: true, clientId: `${PROJECT_NUMBER}-abc.apps.googleusercontent.com`, clientSecret: 'fixture-secret' },
    getStorageBucket: { name: `${PROJECT}.firebasestorage.app` },
    isServiceEnabled: () => true,
    ...imageStore(IMAGE_STORE).responses,
  };
}

/** The converged project's sign-in settings with email and password turned off. */
const NO_EMAIL_SIGN_IN = { ...convergedResponses().getIdentityConfig, signIn: { email: { enabled: false, passwordRequired: true } } };

/** Brand root pre-staged with the downloaded service-account key. */
function stagedRoot(source) {
  const root = tmpRoot(source);
  jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), { client_email: SA_EMAIL });
  return root;
}

/** The service with one step alone, over the answers of `firebase`: what a run reads of that step. */
const runOnly = (step, firebase, { config = brandConfig(), ...run } = {}) => runService(config, {
  firebase, operations: OPERATIONS.cloud.filter(({ name }) => name === step), ...run,
});

/** What one step is handed when a case calls its handler itself, past the service's setup. */
function handlerContext(config, firebase, extra = {}) {
  return {
    firebaseApi: firebase,
    cloudflareApi: null,
    brandId: 'fixture-brand',
    brandRoot: tmpRoot(),
    brandConfig: config,
    // The run's, which holds the zone it has looked up
    brand: {},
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

/** The whole service over a project converged in every way but what `drift` answers. */
async function walkDrifted(drift, { cloud = {}, cloudflare = convergedCf(), brandRoot = stagedRoot() } = {}) {
  const config = brandConfig({ cloud, sdkConfig: { ...EXPECTED_SDK } });
  config.cloud.oauthRedirectsConfigured = true;
  config.cloud.messaging = { vapidKey: 'B'.repeat(87) };
  const firebase = fakeFirebase({ ...convergedResponses(), ...drift });

  const result = await runService(config, { firebase, cloudflare, brandRoot, options: { env: ownEnv({ VAPID_PRIVATE_KEY: 'p'.repeat(43) }) } });

  return { firebase, result };
}

/** Whether a policy gives an account a role. */
const holds = ({ bindings }, { role, email }) => bindings.some((entry) => entry.role === role && entry.members.includes(`serviceAccount:${email}`));

/** The converged project's policy with no binding for `role`, or for any role of the member `email`. */
const policyWithout = ({ role, email }) => () => ({
  bindings: convergedResponses().getIamPolicy().bindings
    .filter((entry) => entry.role !== role && !entry.members.includes(`serviceAccount:${email}`)),
});

/** The act-as binding as the live policy carries it. */
function actAsPolicy(members) {
  return { bindings: [{ role: ACT_AS_ROLE, members }] };
}

/** Each account's own policy: a runtime account's as `read` answers for it, the Admin account's own being right. */
const runtimePolicies = (read) => (projectId, email) => (
  email === SA_EMAIL ? convergedResponses().getServiceAccountIamPolicy(projectId, email) : read(email)
);

module.exports = {
  DOMAIN, PROJECT, PROJECT_NUMBER, SA_EMAIL, APPSPOT_SA, COMPUTE_SA, PUBSUB_SA, EVENTARC_SA, ACT_AS_ROLE, SIGN_ROLE, SCHEDULER_ROLE,
  ALL_SERVICES, DEPLOY_RIGHTS, IMAGE_STORE, EXPECTED_SDK, INTERNAL_BRAND, NO_EMAIL_SIGN_IN, FIREBASE_WRITEBACK_CONFIG,
  tmpRoot, stagedRoot, brandConfig, fakeFirebase, fakeCf, convergedCf, runService, convergedResponses, imageRegistry, imageStore, clientAsking,
  handlerContext, runOnly, walkDrifted, holds, policyWithout, actAsPolicy, runtimePolicies,
  googleError, denied, unavailable, needsBilling, serviceOff, atThirdLook, throughWaits,
};
