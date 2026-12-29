/**
 * The setup of the cloud service, before its first step: when it skips, which project a run
 * works on, picked or made and then saved in omega.json5, and the role that the account omega
 * signed in with gets on it. The fakes stand in for Google and for `gcloud`.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

const { FirebaseAPI } = require('../../../../src/services/cloud/lib/firebase-api.js');
const { resolveFirebaseProject } = require('../../../../src/services/cloud/lib/project-flow.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../../lib/changes.js');
const {
  PROJECT, brandConfig, fakeFirebase, fakeCf, runService, convergedResponses, runOnly, googleError, denied,
} = require('../../../lib/cloud-fixture.js');
const { makeBrandRoot, readConfigSource } = require('../../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../../lib/interactive.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

// ─── Interactive project selection/creation (config-landing flow) ────────────

const PROJECT_FLOW_CONFIG = `{
  // Fixture Brand: firebase writeback target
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

  test('cloud: derives projectId from cloud.config, the ONE home', async () => {
    const config = brandConfig();
    config.cloud.config.projectId = null;
    config.cloud = { provider: 'firebase', config: { projectId: PROJECT } };

    const result = await runService(config, { firebase: fakeFirebase() });
    assert.notStrictEqual(result.status, 'skipped', 'cloud.config.projectId names the project: no skip');
  });

  test('cloud: cloud.enabled = false skips the service', async () => {
    const config = brandConfig({ cloud: { enabled: false } });
    const result = await runService(config, { firebase: fakeFirebase() });
    assert.strictEqual(result.status, 'skipped');
  });

  test('cloud: demo-* project skips (emulator-only, no real cloud to reconcile)', async () => {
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

  // ─── Which project a run works on ────────────────────────────────────────────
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
});
