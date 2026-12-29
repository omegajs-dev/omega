/**
 * The `service-account` step: the Admin account's key, the rights a deploy needs of the project
 * and of the accounts that functions run as, and what the step does when a read or a grant is
 * refused. With it, each policy a run writes a right in while somebody else changes it.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, applyEnv, captureConsole, escapeRegex } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');

const { operationsOf, ended, wordsOf, assertRefusedAlone } = require('../../../lib/changes.js');
const {
  PROJECT, SA_EMAIL, APPSPOT_SA, COMPUTE_SA, EVENTARC_SA, ACT_AS_ROLE, SIGN_ROLE, SCHEDULER_ROLE,
  tmpRoot, stagedRoot, brandConfig, fakeFirebase, convergedResponses, clientAsking,
  handlerContext, runOnly, walkDrifted, holds, policyWithout, actAsPolicy, runtimePolicies,
  googleError, denied, unavailable, throughWaits,
} = require('../../../lib/cloud-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

// What lets a deploy make a scheduled function's job, and the topic or the queue of a brand's own function
const MAKER_ROLES = [SCHEDULER_ROLE, 'roles/pubsub.editor', 'roles/cloudtasks.queueAdmin'];

// A right somebody else gives in the project while a run is at it
const THEIR_BINDING = { role: 'roles/viewer', members: ['user:somebody@example.com'] };

/**
 * A policy that somebody else changes once, between a run's read and its write: Google refuses
 * the write of a policy that is older than the one it holds.
 *
 * @param {object} start - The policy at the start
 * @returns {{ held: function(): object, write: Function }} The policy as it stands, and what
 *   Google answers a call that writes one, whose last argument it is
 */
function contestedPolicy(start) {
  let held = { ...start, etag: 'first' };

  return {
    held: () => structuredClone(held),
    write: (...args) => {
      const policy = args.at(-1);
      if (held.etag === 'first') held = { ...held, bindings: [...held.bindings, THEIR_BINDING], etag: 'second' };
      if (policy.etag !== held.etag) throw googleError('There were concurrent policy changes. Please retry the whole read-modify-write with exponential backoff.', 'ABORTED');
      held = policy;
      return policy;
    },
  };
}

/** Each policy a run writes a right in: the right, the policy without it, and the answers that hold it. */
const CONTESTED = {
  'services: the project\'s': {
    right: { role: 'roles/eventarc.serviceAgent', email: EVENTARC_SA },
    start: policyWithout({ role: 'roles/eventarc.serviceAgent' }),
    answers: ({ held, write }) => ({ getIamPolicy: held, setIamPolicy: write, generateServiceIdentity: {} }),
  },
  'service-account: the project\'s': {
    right: { role: SCHEDULER_ROLE, email: SA_EMAIL },
    start: policyWithout({ role: SCHEDULER_ROLE }),
    answers: ({ held, write }) => ({ getIamPolicy: held, setIamPolicy: write }),
  },
  'service-account: the compute account\'s own': {
    right: { role: ACT_AS_ROLE, email: SA_EMAIL },
    start: () => ({ bindings: [] }),
    answers: ({ held, write }) => ({
      getServiceAccountIamPolicy: runtimePolicies((email) => (email === COMPUTE_SA ? held() : actAsPolicy([`serviceAccount:${SA_EMAIL}`]))),
      setServiceAccountIamPolicy: write,
    }),
  },
};

describe('cloud', () => {
  test('service-account: missing key is created and saved to .omega/secrets (the ONE home: the backend stage reads it from there)', async () => {
    const handler = require('../../../../src/services/cloud/ensure/service-account.js');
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
    const firebase = clientAsking(async (url, { method = 'GET' } = {}) => {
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
    const handler = require('../../../../src/services/cloud/ensure/service-account.js');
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

  for (const [whose, { right, start, answers }] of Object.entries(CONTESTED)) {
    test(`${whose} policy, changed by somebody else meanwhile, is read again, and the missing right lands beside theirs`, async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const policy = contestedPolicy(start());

      const { result } = await throughWaits(t, () => walkDrifted(answers(policy)));

      assert.strictEqual(result.status, 'success', JSON.stringify(result.failed ?? result.warned));
      assert.deepStrictEqual(ended(result), ['made']);
      assert.ok(holds(policy.held(), right));
      assert.deepStrictEqual(policy.held().bindings.filter(({ role }) => role === THEIR_BINDING.role), [THEIR_BINDING]);
    });
  }

  test('service-account: a missing actAs binding is granted on BOTH default runtime accounts', async () => {
    const handler = require('../../../../src/services/cloud/ensure/service-account.js');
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
    const handler = require('../../../../src/services/cloud/ensure/service-account.js');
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
    const handler = require('../../../../src/services/cloud/ensure/service-account.js');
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
    const handler = require('../../../../src/services/cloud/ensure/service-account.js');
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

  for (const account of [APPSPOT_SA, COMPUTE_SA]) {
    test(`service-account: who may act as ${account} not readable stops the step, and nothing is granted`, async () => {
      const api = fakeFirebase({
        ...convergedResponses(),
        getServiceAccountIamPolicy: runtimePolicies((email) => (email === account ? denied() : actAsPolicy([`serviceAccount:${SA_EMAIL}`]))),
      });

      const result = await runOnly('service-account', api, { brandRoot: stagedRoot() });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(operationsOf(result.failed), ['service-account']);
      assert.match(result.failed[0].reason, /The caller does not have permission/);
      assert.ok(!result.goOn, 'a read that fails stops the run');
      assert.deepStrictEqual(api.mutations(), []);
    });
  }
});
