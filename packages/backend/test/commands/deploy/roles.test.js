/**
 * Test: the deploy-roles precheck step, which predicts the ONE failure a
 * dispatched backend deploy hits that a laptop deploy never does. A runner
 * deploys as the Admin SDK service account, and a functions deploy also ACTS AS
 * the two default runtime accounts, where `roles/iam.serviceAccountUser` counts
 * only on each account's own policy. The step reads both policies, names a
 * missing grant with the exact `add-iam-policy-binding` command, and is SOFT
 * everywhere else. Offline: a temp brand, and `powertools.execute` swapped for a
 * recorder that answers per command.
 *
 * Run (from packages/backend): npm test -- test/commands/deploy/roles.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');

const powertools = require('node-powertools');

const { verifyDeployRoles } = require('../../../dist/cli/utils/deploy-roles.js');
const { deployPrecheck, STEPS } = require('../../../dist/cli/utils/deploy-precheck.js');
require('../../../dist/vendor/devkit/test/temp-home.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const PROJECT = 'fixture-project';
const PROJECT_NUMBER = '987654321';
const CLIENT_EMAIL = `firebase-adminsdk-x1@${PROJECT}.iam.gserviceaccount.com`;
const APPSPOT_SA = `${PROJECT}@appspot.gserviceaccount.com`;
const COMPUTE_SA = `${PROJECT_NUMBER}-compute@developer.gserviceaccount.com`;
const ACT_AS_ROLE = 'roles/iam.serviceAccountUser';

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
    bindings: members.length ? [{ role: ACT_AS_ROLE, members }] : [],
  });
}

/**
 * A `powertools.execute` recorder answering PER command: the project-number
 * lookup, then each account's policy. `policies` maps a service-account email
 * to the members its policy carries.
 *
 * @param {Object<string, string[]>} policies - email → members.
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
        const account = Object.keys(policies).find((email) => command.includes(email));
        return policyJson(policies[account] || []);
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
  test('both runtime accounts carry the grant: the step reads both policies and says so', async () => {
    const { root, targetDir } = seedBrand();
    const recorder = shellRecorder({
      [APPSPOT_SA]: [`serviceAccount:${CLIENT_EMAIL}`],
      [COMPUTE_SA]: [`serviceAccount:${CLIENT_EMAIL}`],
    });
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      await verifyDeployRoles({ targetDir, logger });

      assert.strictEqual(recorder.commands.length, 3, `the describe plus one policy read per account (ran: ${recorder.commands.join(' | ')})`);
      assert.ok(recorder.commands[0].includes(`gcloud projects describe ${PROJECT}`), 'the project number is what names the compute account');
      assert.ok(recorder.commands.some((command) => command.includes(`get-iam-policy ${APPSPOT_SA}`)), 'the App Engine account is read');
      assert.ok(recorder.commands.some((command) => command.includes(`get-iam-policy ${COMPUTE_SA}`)), 'the compute account is read');
      assert.ok(logger.logged.join('\n').includes('Deploy roles verified'), `one verified line (got: ${logger.logged.join(' | ')})`);
      assert.deepStrictEqual(logger.warned, [], 'and nothing to warn about');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });

  test('a grant missing on the App Engine account THROWS with the exact gcloud command', async () => {
    const { root, targetDir } = seedBrand();
    const recorder = shellRecorder({
      [APPSPOT_SA]: [],
      [COMPUTE_SA]: [`serviceAccount:${CLIENT_EMAIL}`],
    });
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

  test('through the real precheck runner a missing grant is a WARNING, and the deploy proceeds', async () => {
    const { root, targetDir } = seedBrand();
    const recorder = shellRecorder({ [APPSPOT_SA]: [], [COMPUTE_SA]: [] });
    const restore = recorder.install();
    const logger = recordingLogger();

    try {
      // Only this step: push-secrets calls `gh`, which a unit run never does.
      const steps = STEPS.filter((step) => step.name === 'verify-deploy-roles');
      assert.strictEqual(steps.length, 1, 'the step is in the real list');

      const result = await deployPrecheck({ projectDir: targetDir, options: {}, logger, steps });

      assert.deepStrictEqual(result.ran, [], 'a step that threw did not finish');
      assert.ok(logger.warned.join('\n').includes('verify-deploy-roles failed during the deploy precheck (non-fatal)'), 'the runner reports it softly');
      assert.ok(logger.warned.join('\n').includes(`add-iam-policy-binding ${APPSPOT_SA}`), 'and the fix reaches the operator');
      assert.deepStrictEqual(STEPS.map((step) => step.name), ['verify-deploy-roles', 'push-secrets'], 'the cheap read runs before the publish');
    } finally {
      restore();
      jetpack.remove(root);
    }
  });
});
