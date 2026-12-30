/**
 * The `authentication` step: the project's sign-in settings, which a run writes, and the Google
 * sign-in and its fellows, which a person sets up in the console and a run asks for or names.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');

const opener = require('@omega.js/devkit/open');
const { operationsOf, ended, wordsOf, unsaid } = require('../../../lib/changes.js');
const {
  PROJECT, INTERNAL_BRAND, NO_EMAIL_SIGN_IN,
  tmpRoot, brandConfig, fakeFirebase, convergedResponses, handlerContext, runOnly, denied,
} = require('../../../lib/cloud-fixture.js');
const { readConfigSource } = require('../../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../../lib/interactive.js');
const { snapshot } = require('../../../lib/tree-snapshot.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, OMEGA_EDGE_KEY: undefined });

describe('cloud', () => {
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

  // Google names a switch only where somebody set it
  const SETTLED = convergedResponses().getIdentityConfig;
  const NEVER_SET = { ...SETTLED, client: undefined };
  const SWITCHED_ON = { ...SETTLED, client: { permissions: { disabledUserSignup: true, disabledUserDeletion: false } } };

  for (const [what, getIdentityConfig] of [['nobody ever set the switch', NEVER_SET], ['somebody switched it on', SWITCHED_ON]]) {
    test(`authentication: Google's own delete is on, since ${what}: one write turns that off alone, and says nothing of the sign-up`, async () => {
      const api = fakeFirebase({ ...convergedResponses(), getIdentityConfig, updateIdentityConfig: {} });

      await runOnly('authentication', api);

      assert.deepStrictEqual(api.mutations().map(({ method, args }) => [method, ...args]), [
        ['updateIdentityConfig', PROJECT, { client: { permissions: { disabledUserDeletion: true } } }, ['client.permissions.disabledUserDeletion']],
      ]);
    });
  }

  test('authentication: where Google\'s own delete is off nothing is written, and a dry run where it is on writes nothing and names the change', async (t) => {
    const lines = captureConsole(t);
    const settled = fakeFirebase(convergedResponses());
    const drifted = fakeFirebase({ ...convergedResponses(), getIdentityConfig: SWITCHED_ON });

    await runOnly('authentication', settled);
    const planned = await runOnly('authentication', drifted, { options: { dryRun: true } });

    assert.deepStrictEqual([settled.mutations(), drifted.mutations()], [[], []]);
    assert.deepStrictEqual(ended(planned), ['planned']);
    assert.match(wordsOf(planned, 'planned')[0], /delet/i);
    assert.deepStrictEqual(unsaid(planned, lines), [], 'and the run prints it');
  });

  test('authentication: wrong-project OAuth client is flagged', async () => {
    const api = fakeFirebase({
      ...convergedResponses(),
      getIdpConfig: { enabled: true, clientId: '999999-other.apps.googleusercontent.com', clientSecret: 's' },
    });

    const result = await runOnly('authentication', api);

    assert.strictEqual(result.status, 'warned');
  });

  test('authentication: a project number that cannot be read stops the step', async () => {
    const api = fakeFirebase({ ...convergedResponses(), getProjectNumber: denied });

    const result = await runOnly('authentication', api);

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(operationsOf(result.failed), ['authentication']);
    assert.match(result.failed[0].reason, /The caller does not have permission/);
    assert.ok(!result.goOn, 'a read that fails stops the run');
  });

  // The project's client for visitors holds a secret, and nothing omega runs reads it off this machine
  test('authentication: with Google sign-in on and set up, no file of the brand is written or changed', async () => {
    const api = fakeFirebase(convergedResponses());
    const brandRoot = tmpRoot();
    const before = snapshot(brandRoot);

    // The redirect addresses are confirmed already, an answer that would be saved in the config
    const result = await runOnly('authentication', api, { brandRoot, config: brandConfig({ cloud: { oauthRedirectsConfigured: true } }) });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(snapshot(brandRoot), before);
  });

  test('authentication: interactive redirect-URI confirm, asked even under --yes, records completion in config', async (t) => {
    const handler = require('../../../../src/services/cloud/ensure/authentication.js');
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
    test(`authentication: Google sign-in off, on ${named}: one line says so, and nothing is warned, opened, asked or changed`, async (t) => {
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
});
