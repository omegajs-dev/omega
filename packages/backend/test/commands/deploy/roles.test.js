/**
 * Test: the deploy-roles precheck step, which predicts the ONE failure a
 * dispatched backend deploy hits that a laptop deploy never does. A runner
 * deploys as the Admin SDK service account, and a functions deploy also ACTS AS
 * the account the functions run as, that same one, and the two default runtime
 * accounts: `roles/iam.serviceAccountUser` counts only on each one's own policy.
 * The step reads all three, names a missing grant with the exact command, and is
 * SOFT everywhere else. Offline: a temp brand, and `powertools.execute` swapped
 * for a recorder that answers per command.
 *
 * Run (from packages/backend): npm test -- test/commands/deploy/roles.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const powertools = require('node-powertools');

const { verifyDeployRoles } = require('../../../dist/cli/utils/deploy-roles.js');
const { deployPrecheck } = require('../../../dist/cli/utils/deploy-precheck.js');
const { omegaOut } = require('../../../dist/vendor/devkit/test/omega-out.js');
const { recordTools, INSTALL_TOOLS, NO_RECORDED_TOOLS } = require('../../../dist/vendor/devkit/test/recorded-tools.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/backend/test');

const PROJECT = 'fixture-project';
const PROJECT_NUMBER = '987654321';
const CLIENT_EMAIL = `firebase-adminsdk-x1@${PROJECT}.iam.gserviceaccount.com`;
const APPSPOT_SA = `${PROJECT}@appspot.gserviceaccount.com`;
const COMPUTE_SA = `${PROJECT_NUMBER}-compute@developer.gserviceaccount.com`;
const ACT_AS_ROLE = 'roles/iam.serviceAccountUser';
// The other right the walk gives the Admin account on itself, to sign tokens with
const SIGN_ROLE = 'roles/iam.serviceAccountTokenCreator';
const GRANTED = [`serviceAccount:${CLIENT_EMAIL}`];

/**
 * A brand root naming the cloud project, with a backend target under it and
 * (unless `key: false`) the minted service-account key in its ONE home.
 *
 * @param {object} [options]
 * @param {boolean} [options.key] - Whether the key exists (default true).
 * @param {boolean} [options.projectId] - Whether the config names one (default true).
 * @returns {{ root: string, targetDir: string }}
 */
function seedBrand({ key = true, projectId = true } = {}) {
  const root = fs.realpathSync(mkTmp('omega-deploy-roles-'));
  const targetDir = path.join(root, 'targets', 'backend');

  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify({
    brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
    ...(projectId ? { cloud: { config: { projectId: PROJECT } } } : {}),
    targets: { backend: { type: 'backend' } },
  }));
  jetpack.dir(targetDir);
  if (key) {
    jetpack.write(path.join(root, '.omega', 'secrets', 'service-account.json'), JSON.stringify({
      type: 'service_account',
      project_id: PROJECT,
      client_email: CLIENT_EMAIL,
    }));
  }

  return { root, targetDir };
}

/** The policy JSON `gcloud ... get-iam-policy --format=json` prints. */
function policyJson(members) {
  return JSON.stringify({
    etag: 'BwXf',
    bindings: members.length ? [ACT_AS_ROLE, SIGN_ROLE].map((role) => ({ role, members })) : [],
  });
}

/**
 * A `powertools.execute` recorder answering PER command: the project-number
 * lookup, then each account's policy. `policies` maps a service-account email
 * to the members its policy carries, or to the error gcloud ends with for it.
 *
 * @param {Object<string, string[]|Error>} policies - email → members, or an error.
 * @param {Error} [failWith] - When given, every command throws it.
 * @returns {{ commands: string[], install: function }}
 */
function shellRecorder(policies, failWith) {
  const commands = [];

  return {
    commands,
    install() {
      const original = powertools.execute;
      powertools.execute = async (command) => {
        commands.push(command);
        if (failWith) throw failWith;
        if (command.includes('projects describe')) return `${PROJECT_NUMBER}\n`;
        const answer = policies[Object.keys(policies).find((email) => command.includes(email))] || [];
        if (answer instanceof Error) throw answer;
        return policyJson(answer);
      };
      return () => { powertools.execute = original; };
    },
  };
}

/** A logger that keeps what it was told. */
function recordingLogger() {
  const logged = [];
  const warned = [];
  return {
    logged,
    warned,
    log: (line) => logged.push(String(line)),
    warn: (line) => warned.push(String(line)),
    error: (line) => warned.push(String(line)),
  };
}

describe('deploy roles: the precheck names the actAs grant a runner deploy needs', () => {
  test('every account carries the grant: the step reads each policy and says so', async () => {
    const { root, targetDir } = seedBrand();
    const recorder = shellRecorder({ [APPSPOT_SA]: GRANTED, [COMPUTE_SA]: GRANTED, [CLIENT_EMAIL]: GRANTED });
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      await verifyDeployRoles({ targetDir, logger });

      assert.strictEqual(recorder.commands.length, 4, `the describe plus one policy read per account (ran: ${recorder.commands.join(' | ')})`);
      assert.ok(recorder.commands[0].includes(`gcloud projects describe ${PROJECT}`), 'the project number is what names the compute account');
      for (const account of [APPSPOT_SA, COMPUTE_SA, CLIENT_EMAIL]) {
        assert.ok(recorder.commands.some((command) => command.includes(`get-iam-policy ${account}`)), `${account} is read`);
      }
      assert.ok(logger.logged.join('\n').includes('Deploy roles verified'), `one verified line (got: ${logger.logged.join(' | ')})`);
      assert.deepStrictEqual(logger.warned, [], 'and nothing to warn about');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });

  test('a grant missing on the App Engine account THROWS with the exact gcloud command', async () => {
    const { root, targetDir } = seedBrand();
    const recorder = shellRecorder({ [APPSPOT_SA]: [], [COMPUTE_SA]: GRANTED, [CLIENT_EMAIL]: GRANTED });
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      let thrown = null;
      try {
        await verifyDeployRoles({ targetDir, logger });
      } catch (error) {
        thrown = error;
      }

      assert.ok(thrown, 'a missing grant is a finding, not a log line');
      assert.ok(thrown.message.includes(ACT_AS_ROLE), 'the message names the role');
      assert.ok(thrown.message.includes(APPSPOT_SA), 'and the account it is missing on');
      assert.ok(thrown.message.includes('omega manage'), 'and the walk that grants it');
      assert.ok(thrown.message.includes(`gcloud iam service-accounts add-iam-policy-binding ${APPSPOT_SA} --project ${PROJECT} --member="serviceAccount:${CLIENT_EMAIL}" --role="${ACT_AS_ROLE}"`), `the by-hand command is exact (got: ${thrown.message})`);
      assert.ok(!thrown.message.includes(`add-iam-policy-binding ${COMPUTE_SA}`), 'the account that already carries it is not named as a fix');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });

  test('the Admin account\'s missing right on itself is named, with the command that grants it', async (t) => {
    const { targetDir } = seedBrand();
    t.after(shellRecorder({ [APPSPOT_SA]: GRANTED, [COMPUTE_SA]: GRANTED, [CLIENT_EMAIL]: [] }).install());

    await assert.rejects(verifyDeployRoles({ targetDir, logger: recordingLogger() }), ({ message }) => {
      assert.ok(message.includes(`gcloud iam service-accounts add-iam-policy-binding ${CLIENT_EMAIL} --project ${PROJECT} --member="serviceAccount:${CLIENT_EMAIL}" --role="${ACT_AS_ROLE}"`), message);
      for (const account of [APPSPOT_SA, COMPUTE_SA]) assert.ok(!message.includes(`add-iam-policy-binding ${account}`), message);
      return true;
    });
  });

  test('a project with no App Engine account is verified by the other two, and one with no compute account is not', async (t) => {
    const { targetDir } = seedBrand();
    const absent = (account) => new Error(`ERROR: (gcloud.iam.service-accounts.get-iam-policy) NOT_FOUND: Unknown service account ${account}`);
    const verdict = async (policies) => {
      const logger = recordingLogger();
      const restore = shellRecorder(policies).install();
      t.after(restore);
      await verifyDeployRoles({ targetDir, logger });
      restore();

      return { verified: logger.logged.join('\n').includes('Deploy roles verified'), warned: logger.warned.length };
    };

    assert.deepStrictEqual(await verdict({ [APPSPOT_SA]: absent(APPSPOT_SA), [COMPUTE_SA]: GRANTED, [CLIENT_EMAIL]: GRANTED }), { verified: true, warned: 0 });
    assert.deepStrictEqual(await verdict({ [APPSPOT_SA]: GRANTED, [COMPUTE_SA]: absent(COMPUTE_SA), [CLIENT_EMAIL]: GRANTED }), { verified: false, warned: 1 });
  });

  test('a gcloud that cannot answer is an ordinary laptop, so it warns and returns', async () => {
    const { root, targetDir } = seedBrand();
    const recorder = shellRecorder({}, new Error('gcloud: command not found'));
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      await verifyDeployRoles({ targetDir, logger });

      assert.strictEqual(logger.warned.length, 1, `one warn line (got: ${logger.warned.join(' | ')})`);
      assert.ok(logger.warned[0].includes('Could not verify the deploy roles'), 'named as an unverified check, never as a finding');
      assert.ok(logger.warned[0].includes('gcloud: command not found'), 'carrying what gcloud said');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });

  test('no service-account key: the check skips out loud and shells out for nothing', async () => {
    const { root, targetDir } = seedBrand({ key: false });
    const recorder = shellRecorder({});
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      await verifyDeployRoles({ targetDir, logger });

      assert.deepStrictEqual(recorder.commands, [], 'there is no identity to check, so nothing is asked');
      assert.strictEqual(logger.logged.length, 1, `one skip line (got: ${logger.logged.join(' | ')})`);
      assert.ok(logger.logged[0].includes('service-account key'), 'which says what is missing');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });

  test('through the real precheck runner a missing grant is a WARNING, and the deploy proceeds', { skip: NO_RECORDED_TOOLS }, async (t) => {
    const { root, targetDir } = seedBrand();
    // Its omega is the newest one out, so the runner's own first step has nothing to say
    const { setting } = await omegaOut(t, targetDir, '@omega.js/backend', { installed: '1.0.0', latest: '1.0.0' });
    const recorder = shellRecorder({ [APPSPOT_SA]: [], [COMPUTE_SA]: [] });
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      // On a CI runner, whose repo holds the secrets already, so push-secrets sends nothing and stale-secrets asks nothing
      const env = ownEnv({ CI: 'true', ...setting, PATH: recordTools(INSTALL_TOOLS).env.PATH });
      const result = await deployPrecheck({ projectDir: targetDir, options: {}, logger, env });

      assert.deepStrictEqual(result.ran, ['omega-release', 'push-secrets', 'stale-secrets'], 'the step that threw did not finish, and the ones after it ran');
      assert.ok(logger.warned.join('\n').includes('verify-deploy-roles failed during the deploy precheck (non-fatal)'), 'the runner reports it softly');
      assert.ok(logger.warned.join('\n').includes(`add-iam-policy-binding ${APPSPOT_SA}`), 'and the fix reaches the operator');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });
});
