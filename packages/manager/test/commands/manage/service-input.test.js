// Tests for src/lib/service-input.js, the ONE setup contract every service asks
// its inputs through: proceed when present, a LOUD skip with the missingEnv list
// when nobody can be asked, else the Provide / Skip / Disable gate.
//
// Plus the sweep: every credential the env schema gives a service is declared in
// the registry, every service with declared inputs routes through this helper,
// and the gate's wording has exactly one home.

const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ENV_SCHEMA, envFileGroups, generatedEnvKeys, envSchemaEntry, isMachineLocal } = require('@omega.js/config/env-schema');
const { FORMATS } = require('@omega.js/config');
const { REQUIRES, SERVICE_ORDER, OPERATIONS, serviceInputSpec } = require('../../../src/config.js');
const { requestServiceInput } = require('../../../src/lib/service-input.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

const VAR = 'OMEGA_TEST_FAKE_INPUT';
const VAR2 = 'OMEGA_TEST_FAKE_INPUT_TWO';

/** A spec with one required input, disabling into `fake.enabled`. */
function fakeSpec(inputs = [{ name: VAR, label: 'Fake token' }]) {
  return {
    service: 'fake',
    label: 'Fake service',
    disablePath: 'fake.enabled',
    inputs,
  };
}

// ─── what a real service asks for: the one function's answer ─────────────────

const REAL_BRAND = {
  brand: { id: 'b', name: 'B' },
  cloud: { provider: 'firebase', config: { projectId: 'b-live' } },
  targets: { web: { type: 'web' }, backend: { type: 'backend' } },
};
const ASKED_KEYS = ['RECAPTCHA_SECRET_KEY', 'CLOUDFLARE_TOKEN', 'NAMECHEAP_USERNAME', 'NAMECHEAP_API_KEY'];

/**
 * A headless ask of one real service, with the asked keys absent from the env.
 * @param {import('node:test').TestContext} t - The case whose console the ask's lines go to.
 * @param {string} service - The REQUIRES service.
 * @param {object} brandConfig - The brand config.
 * @returns {Promise<object|null>} The gate.
 */
function askHeadless(t, service, brandConfig) {
  captureConsole(t);
  return requestServiceInput({ brandRoot: '/nope', brandConfig, options: { env: ownEnv(ASKED_KEYS) } }, serviceInputSpec(service));
}

// ─── the mint lane (generated keys) ──────────────────────────────────────────

const GENERATED = 'OMEGA_WEBHOOK_KEY';

// ─── the sweep ───────────────────────────────────────────────────────────────

const SRC_DIR = path.join(__dirname, '..', '..', '..', 'src');

// Keys the manager reads but must NEVER open a setup gate for — each with the
// reason, so a new exemption is a deliberate line, not a silent gap.
const NOT_A_SETUP_GATE = {
  // One of THREE optional Mr. Logo tiers, and only for a brand with no
  // committed brandmark — the ordinary case is committed art, so an ask would
  // nag every fresh brand, and the only opt-out coarse enough to land
  // (`assets.enabled: false`) would kill the app and social icons with it.
  MRLOGO_SERVICE_ACCOUNT: 'an optional generation tier, not a gate on the assets service',
  MRLOGO_API_KEY: 'another of the three tiers',
  // A brand joins its company's directory by config, and one with no key file
  // named steps aside with the line that says what to set.
  DIRECTORY_SERVICE_ACCOUNT: 'an opt-in listing, whose skip names the key',
  // Without it macOS itself asks at the first build that signs.
  APPLE_KEYCHAIN_PASSWORD: 'saves one question of the Mac, and no step waits for it',
};

/** Every .js file under a src subtree, as [relative path, contents]. */
function sourceFiles(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => path.join(entry.parentPath || entry.path, entry.name))
    .map((file) => [path.relative(SRC_DIR, file), fs.readFileSync(file, 'utf8')]);
}

/**
 * Whether a source reads <name> off an env object, the run's own or `process.env`.
 * A whole word, not a substring: `env.APPLE_API_KEY_ID` must not read as a use of
 * APPLE_API_KEY (a derived signing PATH nobody pastes).
 */
const readsKey = (text, name) => new RegExp(`\\benv\\.${name}\\b`).test(text) || text.includes(`env[${JSON.stringify(name)}]`);

/**
 * The service INPUTS, derived — not hand-kept: an acquired credential the env
 * schema assigns to a manage service AND the manager's own source
 * actually reads. A key it never reads (a backend-runtime key whose `owner`
 * only names the provisioning domain, a build-time path) is nobody's prompt.
 */
function serviceInputKeys() {
  const fileGroups = new Set(envFileGroups().map((group) => group.id));
  const sources = sourceFiles(SRC_DIR);

  return ENV_SCHEMA.filter((entry) => entry.name
    && !entry.generated                       // OMEGA mints it — no one to ask
    && entry.group !== 'machine'              // a service writes it on its first real run
    && fileGroups.has(entry.group)            // schema-only groups never reach a .env
    && SERVICE_ORDER.includes(entry.owner)    // owned by a manage service, not the backend runtime
    && !NOT_A_SETUP_GATE[entry.name]
    && sources.some(([, text]) => readsKey(text, entry.name)));
}

/**
 * Every key the format table names: a ship credential, asked through the table.
 * @returns {Set<string>} The key names.
 */
function shipKeys() {
  const keys = new Set();
  for (const platforms of Object.values(FORMATS)) {
    for (const formats of Object.values(platforms)) {
      for (const spec of Object.values(formats)) {
        for (const key of spec.requires) keys.add(key);
      }
    }
  }

  return keys;
}

describe('service-input', () => {
  // ─── the three outcomes ──────────────────────────────────────────────────────
  test('service-input: every input present → proceed, nothing asked', async () => {
    const gate = await requestServiceInput({ brandRoot: '/nope', brandConfig: {}, options: { env: ownEnv({ [VAR]: 'already-set' }) } }, fakeSpec());
    assert.strictEqual(gate, null);
  });

  test('service-input: missing + non-interactive → a LOUD skip line and the missingEnv list', async (t) => {
    const lines = captureConsole(t);
    const gate = await requestServiceInput(
      { brandRoot: '/nope', brandConfig: {}, options: { env: ownEnv([VAR, VAR2]) } },
      fakeSpec([{ name: VAR }, { name: VAR2 }]),
    );

    assert.strictEqual(gate.skip, true);
    assert.deepStrictEqual(gate.missingEnv, [VAR, VAR2]);
    assert.match(gate.reason, new RegExp(`${VAR}, ${VAR2}`));
    assert.match(gate.reason, /rerun interactively/);
    // Loud: the skip NAMES the keys on its own line, never a silent step-aside
    assert.match(lines.join('\n'), new RegExp(`${VAR}.*${VAR2}`));
  });

  test('service-input: dry run never prompts, even on a TTY', async () => {
    const tty = openTtyPrompt();
    try {
      const gate = await requestServiceInput(
        { brandRoot: '/nope', brandConfig: {}, options: { dryRun: true, env: ownEnv([VAR]) } },
        fakeSpec(),
      );
      assert.strictEqual(gate.skip, true);
      assert.deepStrictEqual(gate.missingEnv, [VAR]);
    } finally {
      tty.close();
    }
  });

  test('service-input: PROVIDE → pastes, saves to the brand .env, exports, proceeds', async () => {
    const env = ownEnv([VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    fs.writeFileSync(path.join(brandRoot, '.env'), 'EXISTING_KEY="keep-me"\n');

    const tty = openTtyPrompt();
    try {
      const run = requestServiceInput({ brandRoot, brandConfig: {}, brandId: 'b', options: { env } }, fakeSpec());
      await tty.answer('Set up now?', '\r');            // Provide
      await tty.answer(`Paste ${VAR}`, 'pasted-value\r');
      const gate = await run;

      assert.strictEqual(gate, null);
      assert.strictEqual(env[VAR], 'pasted-value');
      const written = fs.readFileSync(path.join(brandRoot, '.env'), 'utf8');
      assert.match(written, /EXISTING_KEY="keep-me"/);
      assert.match(written, new RegExp(`${VAR}="pasted-value"`));
      // Providing never disables anything
      assert.doesNotMatch(readConfigSource(brandRoot), /enabled/);
    } finally {
      tty.close();
    }
  });

  test('service-input: SKIP THIS RUN → skips without writing config or .env', async () => {
    const env = ownEnv([VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    const tty = openTtyPrompt();
    try {
      const run = requestServiceInput({ brandRoot, brandConfig: {}, brandId: 'b', options: { env } }, fakeSpec());
      await tty.answer('Set up now?', `${DOWN_ARROW}\r`);      // Skip for now
      const gate = await run;

      assert.strictEqual(gate.skip, true);
      assert.strictEqual(gate.disabled, undefined);
      assert.deepStrictEqual(gate.missingEnv, [VAR]);
      assert.strictEqual(env[VAR], undefined);
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
      assert.doesNotMatch(readConfigSource(brandRoot), /enabled/);
    } finally {
      tty.close();
    }
  });

  test('service-input: DISABLE PERMANENTLY → lands enabled: false in omega.json5 and stops asking', async () => {
    const env = ownEnv([VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n  // keep me\n  fake: {},\n}\n');
    const brandConfig = { brand: { id: 'b' }, fake: {} };

    const tty = openTtyPrompt();
    try {
      const run = requestServiceInput({ brandRoot, brandConfig, brandId: 'b', options: { env } }, fakeSpec());
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const gate = await run;

      assert.strictEqual(gate.skip, true);
      assert.strictEqual(gate.disabled, true);
      assert.match(gate.reason, /fake\.enabled/);
      // Permanent: written to config (comments preserved) and to the in-memory
      // config, so nothing later in the same run asks again
      const source = readConfigSource(brandRoot);
      assert.match(source, /enabled: false/);
      assert.match(source, /\/\/ keep me/);
      assert.strictEqual(brandConfig.fake.enabled, false);
      assert.strictEqual(env[VAR], undefined);
    } finally {
      tty.close();
    }
  });

  test('service-input: an already-disabled service never prompts again', async () => {
    const tty = openTtyPrompt();
    try {
      const gate = await requestServiceInput(
        { brandRoot: '/nope', brandConfig: { fake: { enabled: false } }, options: { env: ownEnv([VAR]) } },
        fakeSpec(),
      );
      assert.strictEqual(gate.skip, true);
      assert.match(gate.reason, /fake\.enabled/);
    } finally {
      tty.close();
    }
  });

  test('service-input: a url\'d input walks to the exact mint page before the paste', async () => {
    const env = ownEnv([VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    const tty = openTtyPrompt();
    const events = [];
    try {
      const run = requestServiceInput(
        { brandRoot, brandConfig: {}, brandId: 'b', options: { env } },
        fakeSpec([{ name: VAR, label: 'Fake token', url: 'https://example.com/mint', hint: 'Create one with scopes: fake:write' }]),
        { prompt: { pressEnterToOpen: async (url, label) => { events.push([url, label]); return true; } } },
      );
      await tty.answer('Set up now?', '\r');
      await tty.answer(`Paste ${VAR}`, 'v\r');
      const gate = await run;

      assert.strictEqual(gate, null);
      assert.deepStrictEqual(events, [['https://example.com/mint', 'the Fake token page']]);
      assert.strictEqual(env[VAR], 'v');
    } finally {
      tty.close();
    }
  });

  test('service-input: an empty paste skips this run (no writeback, no export)', async () => {
    const env = ownEnv([VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    const tty = openTtyPrompt();
    try {
      const run = requestServiceInput({ brandRoot, brandConfig: {}, brandId: 'b', options: { env } }, fakeSpec());
      await tty.answer('Set up now?', '\r');
      await tty.answer(`Paste ${VAR}`, '   \r');
      const gate = await run;

      assert.strictEqual(gate.skip, true);
      assert.deepStrictEqual(gate.missingEnv, [VAR]);
      assert.strictEqual(env[VAR], undefined);
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    } finally {
      tty.close();
    }
  });

  test('service-input: captcha asks for its secret while reCAPTCHA is on, and never once it is off', async (t) => {
    const gate = await askHeadless(t, 'captcha', REAL_BRAND);
    assert.strictEqual(gate.skip, true);
    assert.deepStrictEqual(gate.missingEnv, ['RECAPTCHA_SECRET_KEY']);

    const off = await askHeadless(t, 'captcha', { ...REAL_BRAND, captcha: { providers: { recaptcha: { enabled: false } } } });
    assert.strictEqual(off.skip, true);
    assert.match(off.reason, /captcha\.providers\.recaptcha\.enabled/);
  });

  test('service-input: the domain asks for the namecheap pair only when namecheap is the registrar', async (t) => {
    const namecheap = await askHeadless(t, 'domain', { ...REAL_BRAND, domain: { providers: { namecheap: {} } } });
    assert.deepStrictEqual([...namecheap.missingEnv].sort(), ['CLOUDFLARE_TOKEN', 'NAMECHEAP_API_KEY', 'NAMECHEAP_USERNAME']);

    const squarespace = await askHeadless(t, 'domain', { ...REAL_BRAND, domain: { providers: { squarespace: {} } } });
    assert.deepStrictEqual(squarespace.missingEnv, ['CLOUDFLARE_TOKEN']);
  });

  test('service-input: in a brand of a company the line on a missing key names the file it would be saved in', async (t) => {
    const lines = captureConsole(t);
    const { env, companyRoot } = companyMachine('{}', { base: ownEnv(['CLOUDFLARE_TOKEN', 'SENDGRID_API_KEY']) });
    const brandRoot = makeBrandRoot("{ brand: { id: 'b' }, company: { id: 'fixture-co' } }\n");
    const brandConfig = { ...REAL_BRAND, marketing: { campaigns: { providers: { sendgrid: {} } } } };
    const said = async (service) => {
      lines.length = 0;
      const gate = await requestServiceInput({ brandRoot, companyRoot, brandConfig, options: { env } }, serviceInputSpec(service));
      return [...lines, gate.reason].join('\n');
    };

    const shared = await said('edge');
    assert.ok(shared.includes(path.join(companyRoot, '.env')), shared);

    const own = await said('campaigns');
    assert.match(own, /SENDGRID_API_KEY/);
    assert.match(own, /brand \.env/);
    assert.ok(!own.includes(companyRoot), own);
  });

  test('service-input: a real service with its key present proceeds, nothing asked', async () => {
    const env = ownEnv({ RECAPTCHA_SECRET_KEY: 'already-set' });
    const gate = await requestServiceInput({ brandRoot: '/nope', brandConfig: REAL_BRAND, options: { env } }, serviceInputSpec('captcha'));
    assert.strictEqual(gate, null);
  });

  test('service-input: a GENERATED key is minted in place: no gate, no paste', async (t) => {
    const env = ownEnv([GENERATED]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    const tty = openTtyPrompt();
    try {
      const lines = captureConsole(t);
      // Nothing to answer: OMEGA mints this one for itself
      const gate = await requestServiceInput(
        { brandRoot, brandConfig: {}, brandId: 'b', options: { env } },
        { ...fakeSpec([{ name: GENERATED, label: 'Omega webhook key' }]), service: 'payment' },
      );

      assert.strictEqual(gate, null);
      assert.match(env[GENERATED], /^[A-Za-z0-9_-]{43}$/);
      const written = fs.readFileSync(path.join(brandRoot, '.env'), 'utf8');
      assert.match(written, new RegExp(`^${GENERATED}="[A-Za-z0-9_-]{43}"$`, 'm'));
      // Names only — the value is never printed
      const text = lines.join('\n');
      assert.match(text, new RegExp(`${GENERATED} minted into the brand .env`));
      assert.ok(!text.includes(env[GENERATED]), 'the minted value is never printed');
      // Nothing was disabled and no gate ran
      assert.doesNotMatch(readConfigSource(brandRoot), /enabled/);
    } finally {
      tty.close();
    }
  });

  test('service-input: a generated key is minted even on a headless run — nobody has to be asked', async () => {
    const env = ownEnv([GENERATED]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');
    const gate = await requestServiceInput(
      { brandRoot, brandConfig: {}, brandId: 'b', options: { env } },
      { ...fakeSpec([{ name: GENERATED }]), service: 'campaigns' },
    );

    assert.strictEqual(gate, null);
    assert.ok(env[GENERATED]);
  });

  test('service-input: a generated key beside a pasted one mints the first and still asks for the second', async () => {
    const env = ownEnv([GENERATED, VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    const tty = openTtyPrompt();
    try {
      const run = requestServiceInput(
        { brandRoot, brandConfig: {}, brandId: 'b', options: { env } },
        fakeSpec([{ name: GENERATED }, { name: VAR, label: 'Fake token' }]),
      );
      await tty.answer('Set up now?', '\r');
      await tty.answer(`Paste ${VAR}`, 'pasted-value\r');
      const gate = await run;

      assert.strictEqual(gate, null);
      assert.ok(env[GENERATED]);
      assert.strictEqual(env[VAR], 'pasted-value');
    } finally {
      tty.close();
    }
  });

  test('service-input: a dry run PLANS the mint, writes nothing, and never calls it a missing secret', async (t) => {
    const env = ownEnv([GENERATED]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n}\n');

    const lines = captureConsole(t);
    const gate = await requestServiceInput(
      { brandRoot, brandConfig: {}, brandId: 'b', options: { dryRun: true, env } },
      { ...fakeSpec([{ name: GENERATED }]), service: 'newsletter' },
    );

    assert.strictEqual(gate.skip, true);
    // The reason NAMES the key and says who produces it...
    assert.match(gate.reason, new RegExp(`${GENERATED} will be minted on a real run`));
    // ...but it is not a missing secret: the 🔑 section must never tell anyone
    // to paste a key only OMEGA can produce
    assert.deepStrictEqual(gate.missingEnv, []);
    assert.strictEqual(env[GENERATED], undefined);
    assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
    assert.match(lines.join('\n'), new RegExp(`would mint ${GENERATED}`));
  });

  test('service-input: DISABLE beside a generated key leaves NO minted secret behind', async () => {
    const env = ownEnv([GENERATED, VAR]);
    const brandRoot = makeBrandRoot('{\n  brand: { id: "b" },\n  fake: {},\n}\n');
    const brandConfig = { brand: { id: 'b' }, fake: {} };

    const tty = openTtyPrompt();
    try {
      const run = requestServiceInput(
        { brandRoot, brandConfig, brandId: 'b', options: { env } },
        fakeSpec([{ name: GENERATED }, { name: VAR, label: 'Fake token' }]),
      );
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`);          // Disable (stop prompting)
      const gate = await run;

      assert.strictEqual(gate.disabled, true);
      // The gate runs BEFORE the mint: a brand that just opted out never gains
      // a secret it did not ask for
      assert.strictEqual(env[GENERATED], undefined);
      assert.strictEqual(fs.existsSync(path.join(brandRoot, '.env')), false);
      // ...and the key nobody can paste is not reported as one to paste
      assert.deepStrictEqual(gate.missingEnv, [VAR]);
    } finally {
      tty.close();
    }
  });

  test('sweep: every credential a service actually reads says in the env schema when it is asked', () => {
    const keys = serviceInputKeys();
    // The derivation must not quietly collapse to nothing
    assert.ok(keys.length > 10, `expected the manager to read many credentials, found ${keys.length}`);

    // A ship credential is asked through the format table, its one home
    const ship = shipKeys();
    const unasked = keys
      .filter((entry) => typeof entry.askedWhen !== 'function' && !ship.has(entry.name))
      .map((entry) => `${entry.owner}: ${entry.name}`);

    assert.deepStrictEqual(unasked, [], 'give these an askedWhen in @omega.js/config env-schema.js so manage can ask for them');
  });

  test('sweep: every GENERATED key a service reads is minted by the workspace before that service runs', () => {
    // A generated key has nobody to paste it, so it must exist before a service
    // reads it. The workspace's env-keys op mints every missing one on each
    // manage, and the workspace walks first. Derived, not listed: the service
    // names come from the source tree, the key names from the env schema.
    assert.ok(OPERATIONS.workspace.some((operation) => operation.name === 'env-keys'), 'the workspace mints the generated keys');
    const workspaceAt = SERVICE_ORDER.indexOf('workspace');

    const servicesDir = path.join(SRC_DIR, 'services');
    const generated = Object.keys(generatedEnvKeys());

    const early = [];
    for (const service of fs.readdirSync(servicesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      if (service.name === 'workspace') continue;
      const sources = sourceFiles(path.join(servicesDir, service.name));

      for (const name of generated) {
        // A literal read is what binds the service to the key
        const reads = sources.some(([, text]) => readsKey(text, name));
        if (reads &&SERVICE_ORDER.indexOf(service.name) <= workspaceAt) {
          early.push(`${service.name}: ${name}`);
        }
      }
    }

    assert.deepStrictEqual(early, [], 'these services read a generated key before the workspace could mint it');
  });

  test('sweep: every pasted key says what it is and where to get it', () => {
    // The walk opens a gate with the label and walks to the url; a pasted key
    // with neither is a prompt that says "paste CHROME_REFRESH_TOKEN" and stops.
    // `url: null` is a legitimate answer (no page mints this value), and it owes
    // a hint that says where the value does come from.
    const prompted = ENV_SCHEMA.filter((entry) => entry.askedWhen && !entry.generated);

    assert.ok(prompted.length > 10, `expected many pasted keys, found ${prompted.length}`);

    const unlabelled = prompted.filter((entry) => !entry.label).map((entry) => entry.name);
    assert.deepStrictEqual(unlabelled, [], 'give each one a `label` in env-schema.js');

    const homeless = prompted.filter((entry) => !isMachineLocal(entry.name) && !entry.url && !('url' in entry && entry.hint))
      .map((entry) => entry.name);
    assert.deepStrictEqual(homeless, [], 'give each one a `url` (the page that mints it), or `url: null` plus a hint saying where it comes from');
  });

  test('sweep: every ship credential a format needs is askable', () => {
    // The format table names the keys a platform cannot ship without. Each one
    // needs its mint page in the schema, or the publish that refuses on it has
    // nowhere to send the developer.
    const unaskable = [...shipKeys()]
      .map((key) => envSchemaEntry(key))
      .filter((entry) => !entry.label || (!entry.url && !entry.hint))
      .map((entry) => entry.name);

    assert.deepStrictEqual(unaskable, [], 'give each ship credential a label plus a url or a hint in env-schema.js');
  });

  test('sweep: every REQUIRES entry can run the three-outcome gate', () => {
    for (const [service, declaration] of Object.entries(REQUIRES)) {
      assert.ok(declaration.label, `REQUIRES.${service} needs a label (the gate's human name)`);
      assert.ok(declaration.disablePath, `REQUIRES.${service} needs a disablePath (where "Disable permanently" lands false)`);

      const spec = serviceInputSpec(service);
      assert.strictEqual(spec.service, service);
      assert.strictEqual(spec.disablePath, declaration.disablePath);
    }
  });

  test('sweep: every service with declared inputs routes them through the shared helper', () => {
    const routed = (service) => sourceFiles(path.join(SRC_DIR, 'services', service))
      .some(([, text]) => text.includes('service-input.js'));

    const handRolled = Object.keys(REQUIRES).filter((service) => !routed(service));
    assert.deepStrictEqual(handRolled, [], 'these services declare inputs but never call requestServiceInput');
  });

  test('run-summary: skipped-for-secrets services aggregate into the 🔑 section', (t) => {
    const { RunSummary } = require('../../../src/lib/run-summary.js');

    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', { status: 'skipped', reason: 'missing CLOUDFLARE_TOKEN', missingEnv: ['CLOUDFLARE_TOKEN'] });
    summary.add('brand-a', 'Brand A', 'domain', { status: 'skipped', reason: 'missing NAMECHEAP…', missingEnv: ['NAMECHEAP_USERNAME', 'NAMECHEAP_API_KEY'] });
    summary.add('brand-a', 'Brand A', 'repo', { status: 'success' });

    const lines = captureConsole(t);
    summary.printSummary();

    const text = lines.join('\n');
    assert.match(text, /Missing secrets/);
    assert.match(text, /edge: CLOUDFLARE_TOKEN/);
    assert.match(text, /domain: NAMECHEAP_USERNAME, NAMECHEAP_API_KEY/);
    assert.match(text, /--service=edge/);
    assert.match(text, /--service=domain/);
  });

  test('sweep: the Provide / Skip / Disable wording has exactly ONE home', () => {
    const homes = sourceFiles(SRC_DIR)
      .filter(([, text]) => text.includes('Disable (stop prompting)'))
      .map(([file]) => file);

    assert.deepStrictEqual(homes, ['lib/config-flow.js'], 'the gate is confirmSetup — never a second copy');
  });
});
