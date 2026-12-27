// Build-layer cases for `runner install`, the command run whole through its options:
// the download, the org listing and the registration are handed in, so no case
// reaches GitHub or the network.

// The scratch redirect loads first: runner.js freezes its home when it is required.
const { SCRATCH_STARTUP_DIR, FILLED } = require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const os = require('os');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');
const { boxEnv } = require('../../../lib/_box-env.js');
const runner = require('../../../../dist/commands/runner.js');

/**
 * One box of its own: a fresh home, the options of a whole install against it, and what each
 * handed-in step saw. The registration leaves what the real one does, an org folder cloned from
 * the template and a Startup shortcut, which the case's end removes.
 */
function stageBox(t, { orgs = ['acme', 'zeta'], env = {}, ...overrides } = {}) {
  const home = mkTmp('omega-runner-install-');
  const seen = { downloads: 0, discovers: 0, registered: [], spawned: [] };
  const shortcutOf = (org) => path.join(SCRATCH_STARTUP_DIR, `omega-runner-${os.hostname().toLowerCase()}-${org}.cmd`);
  t.after(() => orgs.forEach((org) => jetpack.remove(shortcutOf(org))));

  const options = {
    _: ['runner', 'install'], _home: home, env: boxEnv({ ...FILLED, ...env }), _interactive: false, _prompt: {},
    _listeners:    () => [],
    _spawn:        (dir) => { seen.spawned.push(dir); return { ok: true, pid: 1000 + seen.spawned.length }; },
    _download:     async (templateDir) => { seen.downloads++; jetpack.write(path.join(templateDir, 'config.cmd'), '@echo off\r\n'); },
    _discoverOrgs: async () => { seen.discovers++; return orgs; },
    _registerOrg:  async ({ _: [, , org] }) => {
      seen.registered.push(org);
      jetpack.copy(path.join(home, '_template'), path.join(home, `actions-runner-${org}`));
      jetpack.write(shortcutOf(org), '@echo off\r\n');
    },
    ...overrides,
  };
  return { home, options, seen };
}

describe('runner command: install', () => {
  test('given two admin orgs and a registration that fails for both, then install returns 1', async (t) => {
    const tried = [];
    const { options, seen } = stageBox(t, {
      _registerOrg: async ({ _: [, , org] }) => { tried.push(org); throw new Error('GitHub said no'); },
    });

    const code = await runner(options);

    assert.deepStrictEqual(tried, ['acme', 'zeta']);
    assert.strictEqual(code, 1);
    assert.deepStrictEqual(seen.spawned, []);
  });

  test('given two admin orgs that register, then install brings a listener up for each and returns no failure code', async (t) => {
    const { home, options, seen } = stageBox(t);

    const code = await runner(options);

    assert.deepStrictEqual(seen.spawned, [path.join(home, 'actions-runner-acme'), path.join(home, 'actions-runner-zeta')]);
    assert.strictEqual(code, undefined);
  });

  test("given a home holding an older install, then its template file is gone when the download runs and the box's .env outlives the install", async (t) => {
    const saved = 'GH_TOKEN="ghp_saved_on_the_box"\n';
    let older;
    const { home, options } = stageBox(t, {
      _download: async (templateDir) => {
        older = jetpack.exists(path.join(templateDir, 'older.txt'));
        jetpack.write(path.join(templateDir, 'config.cmd'), '@echo off\r\n');
      },
    });
    jetpack.write(path.join(home, '_template', 'older.txt'), 'older install');
    jetpack.write(path.join(home, ENV_FILE), saved);

    await runner(options);

    assert.strictEqual(older, false);
    assert.strictEqual(jetpack.read(path.join(home, ENV_FILE)), saved);
  });

  test('given OMEGA_RUNNER_ORGS naming one of two admin orgs, then install registers that one alone', async (t) => {
    const { options, seen } = stageBox(t, { env: { OMEGA_RUNNER_ORGS: 'Zeta' } });

    await runner(options);

    assert.deepStrictEqual(seen.registered, ['zeta']);
  });

  test('given a terminal where the orgs question lists the admin orgs, then install asks for that list once in the whole run', async (t) => {
    let offered;
    const { options, seen } = stageBox(t, {
      _interactive: true,
      _prompt: {
        input:    async ({ default: current }) => current || '',   // Enter
        password: async () => '',                                  // Enter
        checkbox: async ({ choices }) => { offered = choices.map(({ value }) => value); return offered; },
      },
    });

    await runner(options);

    assert.deepStrictEqual(offered, ['acme', 'zeta']);
    assert.deepStrictEqual(seen.registered, ['acme', 'zeta']);
    assert.strictEqual(seen.discovers, 1);
  });

  test('given a bare box, then start runs the whole install, each step once', async (t) => {
    const { home, options, seen } = stageBox(t, { _: ['runner', 'start'] });

    const code = await runner(options);

    assert.deepStrictEqual(seen, {
      downloads: 1,
      discovers: 1,
      registered: ['acme', 'zeta'],
      spawned: [path.join(home, 'actions-runner-acme'), path.join(home, 'actions-runner-zeta')],
    });
    assert.strictEqual(code, undefined);
  });

  test("given an org whose runner name passes GitHub's 64 characters, then register-org deletes this box's stale runner there and no other", async (t) => {
    const org = 'a'.repeat(60);
    const stale = `omega-runner-${os.hostname().toLowerCase()}-${org}`.slice(0, 64);
    const deleted = [];
    // GitHub is a cloud: it lists three runners, and refuses the registration token, which ends the command
    t.mock.method(globalThis, 'fetch', async (address, { method }) => {
      const { pathname } = new URL(address);
      if (method === 'GET') return Response.json({ runners: [{ id: 1, name: stale }, { id: 2, name: 'omega-runner-another-box' }, { id: 3, name: 'hand-made' }] });
      if (method === 'DELETE') { deleted.push(pathname.split('/').at(-1)); return new Response(null, { status: 204 }); }
      return Response.json({ message: 'Forbidden' }, { status: 403 });
    });

    await assert.rejects(
      () => runner({ _: ['runner', 'register-org', org], _home: mkTmp('omega-runner-register-'), env: boxEnv() }),
      /^Error: Could not register a runner on /,
    );

    assert.deepStrictEqual(deleted, ['1']);
  });

  test('given a GH_TOKEN GitHub refuses the registration to, then register-org says which permission it lacks, where to add it and what GitHub said', async (t) => {
    // GitHub is a cloud: this box has no runner there yet, and may register none
    t.mock.method(globalThis, 'fetch', async (address, { method }) => (method === 'GET'
      ? Response.json({ runners: [] })
      : Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 })));

    await assert.rejects(runner({ _: ['runner', 'register-org', 'acme'], _home: mkTmp('omega-runner-refused-'), env: boxEnv() }), ({ message }) => {
      assert.ok(message.startsWith('Could not register a runner on acme: GH_TOKEN is missing the permission "admin:org": '), message);
      assert.ok(message.includes('Add it at https://github.com/settings/tokens (GitHub said: Resource not accessible by personal access token'), message);
      return true;
    });
  });

  test('given a test run that does not hand in all three steps, then install, and start on a bare box, refuse naming them and write nothing', async (t) => {
    const steps = ['_download', '_discoverOrgs', '_registerOrg'];
    const none = Object.fromEntries(steps.map((name) => [name, undefined]));

    for (const sub of ['install', 'start']) {
      for (const missing of [none, ...steps.map((name) => ({ [name]: undefined }))]) {
        // An env with no box value stops a run the refusal let through at its missing keys, before any download.
        const { home, options } = stageBox(t, { ...missing, _: ['runner', sub] });
        options.env = boxEnv({});

        await assert.rejects(() => runner(options), (error) => {
          for (const name of steps) assert.ok(error.message.includes(name), `${sub} without ${Object.keys(missing)}: ${error.message}`);
          return true;
        });
        assert.strictEqual(jetpack.exists(path.join(home, ENV_FILE)), false);
        assert.strictEqual(jetpack.exists(path.join(home, '_template')), false);
      }
    }
  });
});
