/**
 * Captcha service tests — shared-key validation against a recording fake
 * of the siteverify endpoint. Proves skip semantics, the valid-secret probe
 * (exactly one read, never a mutation — the service has none), the
 * invalid-secret failure, the de-ITW'd console URL, and dry-run parity.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');

const { OPERATIONS, DEFAULTS } = require('../../src/config.js');
const service = require('../../src/services/captcha/index.js');
const { makeBrandRoot, readConfigSource } = require('../lib/config-fixture.js');

// Tests must never see real credentials from the shell environment; non-skip
// tests set fixture values explicitly. The SITE key is config now, so
// only the secret half is ever read from the environment.
applyEnv({ RECAPTCHA_SITE_KEY: undefined, RECAPTCHA_SECRET_KEY: undefined });

const DOMAIN = 'fixture-brand.test';
const SITE_KEY = '6LfixtureFixtureFixtureFixture';

// ─── Fixtures ────────────────────────────────────────────────────────────────

// A fully-keyed brand by default: the public half in config (what the client
// renders), the secret half in the env runService passes. `siteKey: null` is
// the unkeyed brand — the sanctioned green state.
function brandConfig({ url = `https://${DOMAIN}`, siteKey = SITE_KEY } = {}) {
  const recaptcha = structuredClone(DEFAULTS.captcha.providers.recaptcha);
  if (siteKey) recaptcha.siteKey = siteKey;

  return {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url },
    captcha: { providers: { recaptcha } },
    // The secret half is the backend's: a brand with no backend is never asked for it
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
  };
}

// The domain confirm writes into omega.json5, so confirm-path runs get
// a real brand root; a stamped fixture carries the confirmed list on disk too
function fixtureConfigSource({ domainsConfirmed } = {}) {
  const stamp = domainsConfirmed ? `, domainsConfirmed: ${JSON.stringify(domainsConfirmed)}` : '';
  return `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://${DOMAIN}' },
  captcha: { providers: { recaptcha: { enabled: true${stamp} } } },
}
`;
}

/** Recording fake RecaptchaAPI — siteverify answers with the given error codes. */
function fakeRecaptcha({ errorCodes = ['invalid-input-response'] } = {}) {
  const api = { calls: [] };

  api.verify = async (response) => {
    api.calls.push({ method: 'verify', response });
    return { success: false, 'error-codes': [...errorCodes] };
  };

  return api;
}

// Each run has an env of its own: the secret unless `secret` is false, and the case's other `vars`.
function runService(config, { recaptcha, options = {}, secret = true, vars = {}, brandRoot } = {}) {
  const env = ownEnv({ RECAPTCHA_SECRET_KEY: secret ? 'fixture-secret-key' : undefined, ...vars });

  return service.run({
    brandId: 'fixture-brand',
    // Only the confirm path writes to disk; other tests never touch the root
    brandRoot: brandRoot || '/tmp/omega-manager-recaptcha-unused',
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.captcha,
    options: { env, ...options },
    serviceData: {},
    recaptchaApi: recaptcha,
  });
}

// ─── Interactive add-domain confirm (manual-only poll + state stamp) ─────────

const opener = require('@omega.js/devkit/open');
const { openTtyPrompt } = require('../lib/interactive.js');

// ─── The ask is the ONLY path to a key ──────────────────

const fs = require('node:fs');
const path = require('node:path');
const { REQUIRES, serviceInputs, serviceInputSpec } = require('../../src/config.js');

describe('captcha', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('captcha: skips without the secret key in .env', async () => {
    const result = await runService(brandConfig({ siteKey: null }), { secret: false });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /RECAPTCHA_SECRET_KEY/);
    // The skip is machine-readable (the 🔑 summary aggregates it). The
    // site key is never in that list: it is config, not a credential
    assert.deepStrictEqual(result.missingEnv, ['RECAPTCHA_SECRET_KEY']);
  });

  test('captcha: skip reason names only the missing key', async () => {
    const result = await service.run({
      brandId: 'fixture-brand',
      brandRoot: '/tmp/omega-manager-recaptcha-unused',
      brandConfig: brandConfig({ siteKey: null }),
      targets: [],
      operations: OPERATIONS.captcha,
      options: {},
      serviceData: {},
    });

    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /missing RECAPTCHA_SECRET_KEY/);
    assert.doesNotMatch(result.reason, /RECAPTCHA_SITE_KEY/);
    assert.deepStrictEqual(result.missingEnv, ['RECAPTCHA_SECRET_KEY']);
  });

  test('captcha: captcha.providers.recaptcha.enabled = false skips the service', async () => {
    const config = brandConfig();
    config.captcha.providers.recaptcha.enabled = false;

    const result = await runService(config, { recaptcha: fakeRecaptcha() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /captcha\.providers\.recaptcha\.enabled/);
  });

  test('captcha: skips without brand.url', async () => {
    const result = await runService(brandConfig({ url: '' }), { recaptcha: fakeRecaptcha() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /brand\.url/);
  });

  test('captcha: a default Pages brand.url is no domain, so setup skips with the one reason before any client call', async () => {
    const recaptcha = fakeRecaptcha();

    const result = await runService(brandConfig({ url: 'https://dreamr-design.github.io/dreamr-web' }), { recaptcha });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(recaptcha.calls, []);
  });

  // ─── Half-keyed brand ─────────────────────────────────────────────────
  // A setup-time throw is how a service fails the walk: manage.js's runService
  // catches it into { status: 'error', error } for the run summary
  test('captcha: the secret without the config site key WARNS: the orphan half nothing else sees', async (t) => {
    // The backend enforces token verification while the client has no key to mint
    // a token with. The reverse direction is the env schema's rule; THIS one is
    // said by the service, the one place that sees both halves.
    const lines = captureConsole(t);

    const result = await runService(brandConfig({ siteKey: null }), { recaptcha: fakeRecaptcha() });

    const said = lines.join('\n');
    assert.match(said, /RECAPTCHA_SECRET_KEY is set but captcha\.providers\.recaptcha\.siteKey is missing/);
    assert.match(said, /https:\/\/www\.google\.com\/recaptcha\/admin/);
    // A warning, not a failure: the service still proves the secret it has.
    assert.strictEqual(result.status, 'success');
  });

  test('captcha: the config site key without the secret is the SHARED rule\'s to warn of, so this service skips', async () => {
    // The secret-required-when-siteKey direction is the env schema's
    // `requiredWhen` rule, warned brand-wide by the workspace env-rules op. This
    // service just has no secret to prove, so it skips with the missing key named
    // — one rule, one home, one message.
    const config = brandConfig();
    config.cloud = { provider: 'firebase', config: { projectId: 'fixture-brand-cloud' } };

    const result = await service.run({
      brandId: 'fixture-brand',
      brandRoot: '/tmp/omega-manager-recaptcha-unused',
      brandConfig: config,
      targets: [],
      operations: OPERATIONS.captcha,
      options: {},
      serviceData: {},
      recaptchaApi: fakeRecaptcha(),
    });

    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(result.missingEnv, ['RECAPTCHA_SECRET_KEY']);
  });

  test('captcha: neither half is the sanctioned unkeyed brand — it skips, never fails', async () => {
    const result = await runService(brandConfig({ siteKey: null }), { secret: false });

    assert.strictEqual(result.status, 'skipped');
  });

  // ─── Secret validation ───────────────────────────────────────────────────────
  test('captcha: valid secret is a success with exactly one read probe', async () => {
    const api = fakeRecaptcha(); // invalid-input-response = the probe token was rejected, the secret was not

    const result = await runService(brandConfig(), { recaptcha: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.siteKey.secretValid, true);
    // the bare domain only — the www twin is never recommended
    assert.deepStrictEqual(result.output.siteKey.domains, [DOMAIN]);
    assert.strictEqual(api.calls.length, 1);
    assert.strictEqual(api.calls[0].method, 'verify');
  });

  test('captcha: a brand.url with a slash at its end names the bare domain for the key\'s list', async () => {
    const result = await runService(brandConfig({ url: `https://${DOMAIN}/` }), { recaptcha: fakeRecaptcha() });

    assert.deepStrictEqual(result.output.siteKey.domains, [DOMAIN]);
  });

  test('captcha: invalid secret fails the service with .env guidance', async () => {
    const api = fakeRecaptcha({ errorCodes: ['invalid-input-secret'] });

    const result = await runService(brandConfig(), { recaptcha: api });

    assert.strictEqual(result.status, 'error');
    assert.match(result.error, /RECAPTCHA_SECRET_KEY is invalid/);
  });

  // ─── The site key is CONFIG ───────────────────────────────────────────
  test('captcha: the site key comes from config, and a stale env var is not read', async () => {
    // A brand that still exports the env name gets the config value anyway,
    // because there is no dual-read anywhere in OMEGA.
    // The deep link is built FROM the site key, so the console URL is where the
    // value the service resolved is visible
    const config = brandConfig();
    config.cloud = { provider: 'firebase', config: { projectId: 'fixture-brand-cloud' } };

    const result = await runService(config, { recaptcha: fakeRecaptcha(), vars: { RECAPTCHA_SITE_KEY: 'stale-env-value' } });

    assert.strictEqual(result.status, 'success');
    assert.match(result.output.siteKey.consoleUrl, new RegExp(SITE_KEY));
    assert.doesNotMatch(result.output.siteKey.consoleUrl, /stale-env-value/);
  });

  // ─── Console URL (de-ITW'd) ──────────────────────────────────────────────────
  test('captcha: no project at any layer → generic classic admin console URL', async () => {
    const result = await runService(brandConfig(), { recaptcha: fakeRecaptcha() });

    // omega-manager hardcoded ?project=itw-creative-works — the default must
    // carry no company value at all
    assert.strictEqual(result.output.siteKey.consoleUrl, 'https://www.google.com/recaptcha/admin');
  });

  test('captcha: captcha.providers.recaptcha.project deep-links the cloud console key page', async () => {
    const config = brandConfig();
    config.captcha.providers.recaptcha.project = 'my-shared-project';

    const result = await runService(config, { recaptcha: fakeRecaptcha() });

    assert.strictEqual(result.output.siteKey.consoleUrl, `https://console.cloud.google.com/security/recaptcha/${SITE_KEY}/overview?from=keysList&project=my-shared-project`);
  });

  test('captcha: cloud.config.projectId deep-links by default, with no captcha project set', async () => {
    // the key lives in the brand's own cloud project — the deep link must
    // build without anyone setting a second copy of the project id
    const config = brandConfig();
    config.cloud = { provider: 'firebase', config: { projectId: 'fixture-brand-cloud' } };

    const result = await runService(config, { recaptcha: fakeRecaptcha() });

    assert.strictEqual(config.captcha.providers.recaptcha.project, null);
    assert.strictEqual(result.output.siteKey.consoleUrl, `https://console.cloud.google.com/security/recaptcha/${SITE_KEY}/overview?from=keysList&project=fixture-brand-cloud`);
  });

  test('captcha: captcha.providers.recaptcha.project wins over cloud.config.projectId', async () => {
    // The per-provider key exists for a key minted OUTSIDE the brand's project
    const config = brandConfig();
    config.cloud = { provider: 'firebase', config: { projectId: 'fixture-brand-cloud' } };
    config.captcha.providers.recaptcha.project = 'my-shared-project';

    const result = await runService(config, { recaptcha: fakeRecaptcha() });

    assert.match(result.output.siteKey.consoleUrl, /project=my-shared-project$/);
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('captcha: dry-run behaves identically — the probe is a pure read', async () => {
    const api = fakeRecaptcha();

    const result = await runService(brandConfig(), { recaptcha: api, options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.siteKey.secretValid, true);
    assert.strictEqual(api.calls.length, 1);
  });

  test('site-key: an interactive run ASKS for the site key and lands it in omega.json5', async (t) => {
    // "nothing like this should be left for the consumer to remember":
    // the value has a config home, so the service asks for it there and writes
    // it, rather than printing a key name and skipping.
    const api = fakeRecaptcha();
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(fixtureConfigSource({ domainsConfirmed: [DOMAIN] }));

    try {
      // The domain list is already confirmed, so the ONLY prompt this run opens
      // is the site-key ask
      const config = brandConfig({ siteKey: null });
      config.captcha.providers.recaptcha.domainsConfirmed = [DOMAIN];
      const run = runService(config, { recaptcha: api, brandRoot });

      await tty.answer('Set up now?', '\r');
      await tty.answer('reCAPTCHA site key (the public half):', `${SITE_KEY}\r`);

      const result = await run;

      assert.strictEqual(result.status, 'success');
      assert.match(readConfigSource(brandRoot), new RegExp(`siteKey:\\s*['"]${SITE_KEY}['"]`));
      // The ask opens the console the key is minted at, and nothing else does
      assert.deepStrictEqual(opened, ['https://www.google.com/recaptcha/admin']);
    } finally {
      tty.close();
    }
  });

  test('site-key: interactive run opens the console and stamps the confirmed domain list', async (t) => {
    const api = fakeRecaptcha(); // invalid-input-response = valid secret
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt();
    const brandRoot = makeBrandRoot(fixtureConfigSource());

    try {
      const run = runService(brandConfig(), { recaptcha: api, brandRoot });
      await tty.answer('Press Enter to open the reCAPTCHA console', '\r');
      // ENTER = "domains saved" — nudge until the manual-only poll picks it up
      await tty.answer('(enter)=done', '\r');
      const nudge = setInterval(() => { tty.answer('(enter)=done', '\r').catch(() => {}); }, 80);
      let result;
      try {
        result = await run;
      } finally {
        clearInterval(nudge);
      }

      assert.strictEqual(result.status, 'success');
      // The confirm's ONE home is omega.json5
      assert.match(readConfigSource(brandRoot), new RegExp(`domainsConfirmed:\\s*\\[\\s*['"]${DOMAIN}['"],?\\s*\\]`));
      assert.deepStrictEqual(opened, ['https://www.google.com/recaptcha/admin']);
    } finally {
      tty.close();
    }
  });

  test("requires: RECAPTCHA_* walkthrough mints at the GCP reCAPTCHA console (the brand's own project)", () => {
    const env = serviceInputs('captcha');
    // The SITE key is config, asked for through the config flow, so the only credential here is the secret half
    assert.deepStrictEqual(env.map((e) => e.name), ['RECAPTCHA_SECRET_KEY']);
    for (const entry of env) {
      assert.strictEqual(entry.prompted, true);
    }

    // The mint page is the env SCHEMA's, its one home: the registry keeps
    // the manager's own fields and the spec is where the two halves meet
    for (const input of serviceInputSpec('captcha').inputs) {
      assert.strictEqual(input.url, 'https://console.cloud.google.com/security/recaptcha');
    }
  });

  test('requires/defaults: no ITW or hardcoded key value anywhere in the recaptcha registry', () => {
    // The paste flow must be the only path to a key — no default value exists
    assert.strictEqual(DEFAULTS.captcha.providers.recaptcha.project, null);
    const serialized = JSON.stringify({ defaults: DEFAULTS.captcha.providers.recaptcha, requires: { why: REQUIRES.captcha.why, env: serviceInputs('captcha') } });
    assert.doesNotMatch(serialized, /itw/i);
    assert.doesNotMatch(serialized, /6L[0-9A-Za-z_-]{38}/); // a real site-key literal
  });

  test('recaptcha service source carries no hardcoded key or company value', () => {
    const serviceDir = path.join(__dirname, '../../src/services/captcha');
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(serviceDir);

    assert.ok(files.length >= 3); // index + ensure + lib
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(source, /6L[0-9A-Za-z_-]{38}/, `${file} carries a site-key literal`);
      assert.doesNotMatch(source, /itw-creative-works/i, `${file} carries the company project`);
    }
  });

  test('site-key: a stamped domain list never re-prompts, even interactively', async (t) => {
    const api = fakeRecaptcha();
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt(); // interactive — without the stamp the flow WOULD prompt

    try {
      const config = brandConfig();
      config.captcha.providers.recaptcha.domainsConfirmed = [DOMAIN];
      const result = await runService(config, { recaptcha: api });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(opened, []); // no browser, no prompt — the run resolved unattended
    } finally {
      tty.close();
    }
  });

  test('site-key: a stamp carrying the old www twin confirms without churn and narrows to bare', async (t) => {
    // dropping the www recommendation must not re-prompt every brand that
    // already confirmed [domain, www.domain] — the bare domain is already listed
    const api = fakeRecaptcha();
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const tty = openTtyPrompt(); // interactive — a stale stamp WOULD prompt

    try {
      const stamped = [DOMAIN, `www.${DOMAIN}`];
      const config = brandConfig();
      config.captcha.providers.recaptcha.domainsConfirmed = stamped;
      const brandRoot = makeBrandRoot(fixtureConfigSource({ domainsConfirmed: stamped }));
      const result = await runService(config, { recaptcha: api, brandRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(opened, []);
      // The on-disk stamp narrowed to the bare domain
      const source = readConfigSource(brandRoot);
      assert.match(source, new RegExp(`domainsConfirmed:\\s*\\[\\s*['"]${DOMAIN}['"],?\\s*\\]`));
      assert.doesNotMatch(source, /www\./);
    } finally {
      tty.close();
    }
  });

  test('site-key: (s) at the wait for the domains = later, so nothing is stamped and the step warns with the command', async (t) => {
    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    const brandRoot = makeBrandRoot(fixtureConfigSource());

    const run = runService(brandConfig(), { recaptcha: fakeRecaptcha(), brandRoot });
    await tty.answer('Press Enter to open the reCAPTCHA console', '\r');
    await tty.answer('(enter)=done, (s)=skip', 's');
    const result = await run;

    assert.strictEqual(result.status, 'warned');
    assert.match(result.warned[0].reason, /finish it with npx omega manage --service=captcha$/);
    assert.doesNotMatch(readConfigSource(brandRoot), /domainsConfirmed/);
  });

  test('site-key: a stamp for a different domain still re-prompts', async (t) => {
    // The narrowing must not swallow a genuinely changed brand.url
    const api = fakeRecaptcha();
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });

    // No tty here — the unconfirmed path falls through to the printed guidance
    const config = brandConfig();
    config.captcha.providers.recaptcha.domainsConfirmed = ['old-brand.test'];
    const brandRoot = makeBrandRoot(fixtureConfigSource({ domainsConfirmed: ['old-brand.test'] }));
    const result = await runService(config, { recaptcha: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    // The stale stamp is left exactly as it was — nothing was confirmed, so
    // nothing narrowed to the new bare domain
    assert.match(readConfigSource(brandRoot), /domainsConfirmed:\s*\[\s*['"]old-brand\.test['"],?\s*\]/);
    assert.deepStrictEqual(opened, []);
  });
});
