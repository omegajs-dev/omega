/**
 * Test: `omega auth:delete` has the backend delete the account, so every check and every step of
 * a deletion is the backend's own, and the command prints its refusal and ends with it. As every
 * other `auth:` command does, it ends with 1 for somebody who does not exist.
 *
 * Each case is a real `omega` run in a target of its own. The backend is one of the case's own,
 * served on this machine over a project of its own on the run's emulators.
 */
const express = require('express');
const assert = require('node:assert/strict');
const { describe, test, start, freePort } = require('@omega.js/backend/test');
const { backendTarget, childEnv } = require('../../lib/_backend-target.js');
const { answerSessions } = require('../../lib/_deletion-lane.js');
const { ownBackend } = require('../../lib/_request-lines.js');
const { subscriberDocs } = require('../../lib/_webhook-harness.js');

const CLI_RUN = require.resolve('../../../dist/cli/run.js');
const EMAIL = 'ada@omegajs-test.dev';
const NOBODY = 'nobody@omegajs-test.dev';

// The key in the .env of every target backendTarget() makes
const ADMIN_KEY = 'runner-admin-key';

/** Ada's record, on the free plan unless the case says otherwise. */
const recordOf = (subscription = { product: { id: 'basic', name: 'Basic' }, status: 'active' }) => ({
  owner: 'ada', auth: { uid: 'ada', email: EMAIL }, flags: { signupProcessed: true }, subscription,
});

/** Serve a backend's API on a port of this machine until the case ends, and answer its address. */
async function served(t, { functions }) {
  const app = express();
  app.use(express.json());
  app.use((req, res) => functions.omega_api(req, res));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => server.close());

  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * A backend that runs, with Ada in its project, and a target on that project.
 * @param {object} t - The case
 * @param {object} [options]
 * @param {Object<string, object>} [options.docs] - More documents, by path, Ada's own record among them
 * @param {Object<string, string>} [options.files] - More files of the target, by path
 * @returns {Promise<object>} ownBackend's answer, `url`, `isThere()`, whether Ada has her sign-in, and
 *   `run(...args)`, one command line of the target, as its `status` and `output`
 */
async function running(t, { docs = {}, files = {} } = {}) {
  const backend = await ownBackend(t, { docs: { 'users/ada': recordOf(), ...docs }, env: { OMEGA_ADMIN_KEY: ADMIN_KEY } });
  const { errors } = await backend.admin.auth().importUsers([{ uid: 'ada', email: EMAIL }]);
  assert.deepStrictEqual(errors, []);
  answerSessions(t);
  const url = await served(t, backend.omega);

  const dir = backendTarget({
    'config/omega.json5': JSON.stringify({ brand: { id: 'auth-delete' }, cloud: { config: { projectId: backend.projectId } }, targets: { backend: { type: 'backend' } } }),
    ...files,
  });
  // The run's emulators, with the case's backend where the stack's own would answer
  const ports = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^OMEGA_[A-Z0-9]+_PORT$/.test(name)));
  const env = childEnv({ ...ports, OMEGA_HOSTING_PORT: new URL(url).port, NO_COLOR: '1' });
  delete env.OMEGA_ADMIN_KEY;

  return {
    ...backend,
    url,
    isThere: async () => (await backend.admin.auth().listUsers()).users.some(({ uid }) => uid === 'ada'),
    async run(...args) {
      const started = start(process.execPath, [CLI_RUN, ...args], { cwd: dir, env });
      const { status } = await started.done;

      return { status, output: started.output() };
    },
  };
}

describe('omega auth:delete', () => {
  // A key counts at any level of the .env files, the one of the local stack too
  for (const [where, files] of [
    ['its .env', {}],
    ['its .env.development', { '.env': 'OMEGA_WEBHOOK_KEY="runner-webhook-key"\n', '.env.development': `OMEGA_ADMIN_KEY="${ADMIN_KEY}"\n` }],
  ]) {
    test(`by an address, with the admin key of ${where}, the local backend deletes the account, and the job that takes the rest of it is stored`, async (t) => {
      const { run, isThere, read } = await running(t, { files });

      const { status, output } = await run('auth:delete', EMAIL);

      assert.strictEqual(status, 0, output);
      assert.strictEqual(await isThere(), false, output);
      assert.strictEqual((await read('users-deletions/ada'))?.owner, 'ada', output);
    });
  }

  test('a person whose plan runs stays: the command prints the reason and ends with 1', async (t) => {
    const { 'users/ada': { subscription }, ...order } = subscriberDocs({ uid: 'ada', orderId: 'order-1', resourceId: 'sub_1', provider: 'test' });
    const { run, isThere, url } = await running(t, { docs: { 'users/ada': recordOf(subscription), ...order } });

    const { status, output } = await run('auth:delete', EMAIL, '--url', url);

    assert.strictEqual(status, 1, output);
    assert.ok(output.includes('Test still charges this account for Premium (sub_1). Cancel that plan first'), output);
    assert.strictEqual(await isThere(), true);
  });

  // `localhost` stands for two addresses, and what Node says of both together has a code and no words
  for (const host of ['127.0.0.1', 'localhost']) {
    test(`where nothing answers at ${host}, the line names the address, the one below it why, and the command ends with 1`, async (t) => {
      const { run, isThere } = await running(t);
      const address = `http://${host}:${await freePort()}`;

      const { status, output } = await run('auth:delete', EMAIL, '--url', address);

      assert.strictEqual(status, 1, output);
      assert.ok(output.includes(`The backend at ${address} does not answer. Start it with "npx omega dev", or name another with --url.`), output);
      assert.match(output, /does not answer\..*\n.* ECONNREFUSED/);
      assert.strictEqual(await isThere(), true);
    });
  }

  // The answer of the second is as long as a key that omega makes, of which a JSON error quotes the start alone
  for (const [what, addressOf, reason] of [
    ['has no http:// in front', () => '127.0.0.1:5002', 'Invalid URL'],
    ['answers no JSON, but the key it was sent', (t) => served(t, { functions: { omega_api: (req, res) => res.send(req.get('omega-admin-key').repeat(3)) } }), 'Response is not JSON'],
  ]) {
    test(`a --url that ${what}: the line below says so, and no part of the key is on it`, async (t) => {
      const { run } = await running(t);

      const { status, output } = await run('auth:delete', EMAIL, '--url', await addressOf(t));

      assert.strictEqual(status, 1, output);
      assert.match(output, new RegExp(`does not answer\\..*\\n.* ${reason}`));
      assert.strictEqual(output.includes(ADMIN_KEY.slice(0, 5)), false, output);
    });
  }

  // fetch quotes a header that it cannot send, as with a line break inside the key
  test('a key that no header can hold: the line below says so, and hides the key', async (t) => {
    const { run, url } = await running(t, { files: { '.env': 'OMEGA_ADMIN_KEY="first-line\\nsecond-line"\n' } });

    const { status, output } = await run('auth:delete', EMAIL, '--url', url);

    assert.strictEqual(status, 1, output);
    assert.match(output, /does not answer\..*\n.*"\*\*\*" is an invalid header value/);
  });
});

describe('an auth: command about somebody', () => {
  test('ends with 1 and names them where they do not exist, and with 0 where they do', async (t) => {
    const { run } = await running(t);

    for (const [verb, ...rest] of [['auth:get'], ['auth:delete'], ['auth:set-claims', '{"admin":true}']]) {
      const { status, output } = await run(verb, NOBODY, ...rest);

      assert.strictEqual(status, 1, `${verb}: ${output}`);
      assert.ok(output.includes(`User not found: ${NOBODY}`), `${verb}: ${output}`);
    }

    const found = await run('auth:get', EMAIL);
    assert.strictEqual(found.status, 0, found.output);
  });
});
