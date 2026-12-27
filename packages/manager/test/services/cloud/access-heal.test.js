/**
 * Access self-heal: the identity seam inside `npm start`, self-healing and
 * idempotent, so nobody runs a command by hand. Probe, then grant via a local
 * gcloud account as one change, then probe again. With nothing to try (no gcloud,
 * no other account, unknown identity, a box the sign-in was never given, genuine
 * faults) the original error of google-auth stands, and no change is listed.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, mkTmp, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');

const { googleScopes } = require('@omega.js/config');
const { ensureProjectAccess } = require('../../../src/services/cloud/lib/access-heal.js');
const { FirebaseAPI } = require('../../../src/services/cloud/lib/firebase-api.js');
const { ended, wordsOf, unsaid } = require('../../lib/changes.js');

const PROJECT = 'fixture-proj';
// The account omega signed in to Google with, and one that owns the project
const MANAGE = 'manage@example.com';
const OWNER = 'Owner@example.com';

function deniedError() {
  const error = new Error('Google API Error: The caller does not have permission');
  error.status = 'PERMISSION_DENIED';
  return error;
}

/**
 * Fake gcloud: records argv arrays. `grantFails` is an account list (every
 * grant by that account throws) or a predicate over the argv array (e.g.
 * reject only --role=roles/owner, modeling the no-org invitation rule).
 */
function fakeGcloud({ accounts = [], grantFails = [] } = {}) {
  const failFn = Array.isArray(grantFails)
    ? (args) => grantFails.some((account) => args.includes(`--account=${account}`))
    : grantFails;
  const calls = [];
  const exec = (args) => {
    calls.push(args);
    if (args[0] === 'auth') {
      if (accounts instanceof Error) throw accounts;
      return JSON.stringify(accounts.map((account) => ({ account })));
    }
    if (failFn(args)) {
      const error = new Error('gcloud grant failed');
      error.stderr = Buffer.from('ERROR: (gcloud.projects.add-iam-policy-binding) cannot grant');
      throw error;
    }
    return '';
  };
  exec.calls = calls;
  exec.grants = () => calls.filter((args) => args[0] === 'projects');
  exec.roles = () => exec.grants().map((args) => args.find((arg) => arg.startsWith('--role=')).replace('--role=', ''));
  return exec;
}

/** Fake api whose probe denies `denyCount` times, then succeeds. */
function fakeApi({ denyCount = 0, email = MANAGE, probeError } = {}) {
  let denies = denyCount;
  return {
    probes: 0,
    async probeProjectAccess() {
      this.probes += 1;
      if (probeError) throw probeError;
      if (denies > 0) {
        denies -= 1;
        throw deniedError();
      }
      return {};
    },
    auth: { async getAccountEmail() { return email; } },
  };
}

/** One heal of the project, on a run with `options`: the list of changes it was handed, and what it printed. */
async function heal(t, firebaseApi, exec, options = {}) {
  const lines = captureConsole(t, ['log', 'warn', 'error']);
  const context = { options, changes: [] };
  await ensureProjectAccess(context, { firebaseApi, projectId: PROJECT, exec, log: () => {}, delayMs: 0 });
  return { changes: context.changes, lines };
}

/** A heal with nothing it can try: it throws `message`, and lists no change. */
async function assertUntried(t, firebaseApi, exec, message) {
  captureConsole(t, ['log', 'warn', 'error']);
  const context = { options: {}, changes: [] };
  await assert.rejects(ensureProjectAccess(context, { firebaseApi, projectId: PROJECT, exec, log: () => {}, delayMs: 0 }), { message });
  assert.deepStrictEqual(context.changes, []);
  assert.deepStrictEqual(exec.grants(), []);
}

describe('access-heal', () => {
  test('access-heal: accessible project probes once and heals nothing', async (t) => {
    const api = fakeApi();
    const exec = fakeGcloud();

    const result = await heal(t, api, exec);

    assert.deepStrictEqual(result.changes, []);
    assert.strictEqual(api.probes, 1);
    assert.strictEqual(exec.calls.length, 0, 'gcloud never consulted');
  });

  test('access-heal: denied → grant via the able local account is one made change, that names who gets the role and the project', async (t) => {
    const api = fakeApi({ denyCount: 1 });
    const exec = fakeGcloud({ accounts: [OWNER, MANAGE] });

    const result = await heal(t, api, exec);

    assert.deepStrictEqual(ended(result), ['made']);
    const [what] = wordsOf(result, 'made');
    assert.ok(what.includes(MANAGE) && what.includes(PROJECT), what);
    assert.deepStrictEqual(exec.roles(), ['roles/owner'], 'owner lands first when the API allows it');
    const grant = exec.grants()[0];
    assert.ok(grant.includes('add-iam-policy-binding') && grant.includes(PROJECT), 'grants on the project');
    assert.ok(grant.includes(`--member=user:${MANAGE}`), 'grants the MANAGE identity');
    assert.ok(grant.includes(`--account=${OWNER}`), 'acts as the OTHER local account');
  });

  test('access-heal: a dry run gives no role, and plans the one change', async (t) => {
    const exec = fakeGcloud({ accounts: [OWNER, MANAGE] });

    const result = await heal(t, fakeApi({ denyCount: 99 }), exec, { dryRun: true });

    assert.deepStrictEqual(exec.grants(), []);
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.deepStrictEqual(unsaid(result, result.lines), []);
  });

  test('access-heal: owner rejected (no-org invitation rule) → editor + firebase.admin land', async (t) => {
    const exec = fakeGcloud({ accounts: [OWNER, MANAGE], grantFails: (args) => args.includes('--role=roles/owner') });

    const result = await heal(t, fakeApi({ denyCount: 1 }), exec);

    assert.deepStrictEqual(ended(result), ['made']);
    assert.deepStrictEqual(exec.roles(), ['roles/owner', 'roles/editor', 'roles/firebase.admin'], 'owner attempted first, pair follows');
  });

  test('access-heal: the manage identity itself is never a grantor candidate', async (t) => {
    await assertUntried(t, fakeApi({ denyCount: 1 }), fakeGcloud({ accounts: [MANAGE] }), /does not have permission/);
  });

  test('access-heal: a failing grantor falls through to the next, and is no failure of its own', async (t) => {
    const exec = fakeGcloud({ accounts: ['first@example.com', 'second@example.com', MANAGE], grantFails: ['first@example.com'] });

    const result = await heal(t, fakeApi({ denyCount: 1 }), exec);

    assert.deepStrictEqual(ended(result), ['made']);
    assert.strictEqual(exec.grants().length, 3, 'first tried owner + fallback, second landed owner');
    assert.ok(exec.grants().at(-1).includes('--account=second@example.com'));
  });

  test('access-heal: propagation lag: the probe retries until the grant lands', async (t) => {
    const api = fakeApi({ denyCount: 3 }); // initial + 2 post-grant denials

    const result = await heal(t, api, fakeGcloud({ accounts: [OWNER] }));

    assert.deepStrictEqual(ended(result), ['made']);
    assert.strictEqual(api.probes, 4, 'initial + retries through propagation');
  });

  test('access-heal: every account refused is one failed change, for Google\'s own refusal of the project', async (t) => {
    const accounts = ['cant@example.com', 'neither@example.com'];
    const exec = fakeGcloud({ accounts, grantFails: accounts });

    const result = await heal(t, fakeApi({ denyCount: 99 }), exec);

    assert.deepStrictEqual(ended(result), ['failed']);
    assert.match(result.changes[0].reason, /The caller does not have permission/);
    assert.deepStrictEqual(accounts.filter((account) => !exec.grants().some((args) => args.includes(`--account=${account}`))), [], 'each was tried');
  });

  test('access-heal: no local gcloud → the original diagnostic error stands', async (t) => {
    await assertUntried(t, fakeApi({ denyCount: 1 }), fakeGcloud({ accounts: new Error('gcloud: command not found') }), /does not have permission/);
  });

  test('access-heal: unknowable manage identity → original error, gcloud untouched', async (t) => {
    const exec = fakeGcloud({ accounts: [OWNER] });

    await assertUntried(t, fakeApi({ denyCount: 1, email: null }), exec, /does not have permission/);
    assert.strictEqual(exec.calls.length, 0);
  });

  test('access-heal: a sign-in that was never given the Google Cloud box is named by its line, and no role is given for it', async (t) => {
    const tokenStorePath = path.join(mkTmp('omega-access-heal-'), 'google-tokens.json');
    jetpack.write(tokenStorePath, { access_token: 'made-up', refresh_token: 'r', expiry: Date.now() + 3_600_000, scopes: googleScopes(), account_email: MANAGE });
    const refusal = {
      code: 403, status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.',
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', domain: 'googleapis.com' }],
    };
    // The client calls the global fetch, which has no seam
    t.mock.method(globalThis, 'fetch', async () => Response.json({ error: refusal }, { status: 403 }));
    const api = new FirebaseAPI({ env: ownEnv({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', OMEGA_NON_INTERACTIVE: '1' }), tokenStorePath });

    await assertUntried(t, api, fakeGcloud({ accounts: [OWNER, MANAGE] }), /^The Google sign-in is missing the permission "See, edit, configure, and delete your Google Cloud data"/);
  });

  test('access-heal: a probe fault that is no refusal of permission rethrows untouched', async (t) => {
    const fault = new Error('Google API Error: backend timeout');
    fault.status = 500;
    const exec = fakeGcloud({ accounts: [OWNER] });

    await assertUntried(t, fakeApi({ probeError: fault }), exec, /backend timeout/);
    assert.strictEqual(exec.calls.length, 0);
  });

  test('access-heal: fakes without the probe surface skip the heal', async (t) => {
    const exec = fakeGcloud();

    const result = await heal(t, {}, exec);

    assert.deepStrictEqual(result.changes, []);
    assert.strictEqual(exec.calls.length, 0);
  });
});
