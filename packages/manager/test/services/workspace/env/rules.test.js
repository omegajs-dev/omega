// The workspace env-rules op: the schema's presence rules (a GA4 Measurement ID
// needs its secret), said at MANAGE time, naming the key and the config path.
//
// Evaluated PER ENABLED TARGET on its own resolved config: the services write the
// rule-bearing values to targets.<t>, where a brand-ROOT evaluation sees nothing.
//
// It WARNS, never fails: a half-configured brand is a normal step on the way.

const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, captureConsole, PASTED_SECRETS, shownPieces } = require('@omega.js/devkit/test');
const { serializeEnv } = require('@omega.js/config');
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const envRulesOp = require('../../../../src/services/workspace/ensure/env-rules.js');
const { loadBrand } = require('../../../../src/lib/brand.js');
const { OPERATIONS } = require('../../../../src/config.js');

// A real brand root on disk — the op resolves each enabled target's config
// through @omega.js/config, so the brand's FILE is the honest input.
function writeBrand(config) {
  const root = mkTmp('manager-env-rules-');
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'omega.json5'), JSON.stringify(config, null, 2));
  return root;
}

// Run the op against a brand fixture, on an env of its own with the named keys
// forced absent (a null value) or present, capturing the lines it prints.
async function runOp(t, config, { env: vars = {}, stage } = {}) {
  const brandRoot = writeBrand(config);
  if (stage) stage(brandRoot);
  const env = ownEnv(Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, value ?? undefined])));

  const lines = captureConsole(t, ['log', 'warn', 'error']);
  const brand = loadBrand(brandRoot, { env });
  const result = await envRulesOp({ brandRoot: brand.root, brandConfig: brand.config, options: { env } });
  return { result, lines, keys: result.output.envRules.violations.map((violation) => violation.key) };
}

// The CANONICAL brand shape (brands/playground-omega): the GA4 stream id is
// PER TARGET and the shared slot is null — one stream per surface is what the
// analytics service provisions.
const CANONICAL = {
  brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
  captcha: { providers: { recaptcha: { siteKey: '6Lfixture' } } },
  analytics: { providers: { google: { id: null } } },
  targets: {
    web: { type: 'web', analytics: { providers: { google: { id: 'G-FIXTUREWEB' } } } },
    backend: { type: 'backend', analytics: { providers: { google: { id: 'G-FIXTUREBE' } } } },
  },
};

const GA_KEYS = {
  GOOGLE_ANALYTICS_SECRET_WEB: null,
  GOOGLE_ANALYTICS_SECRET_BACKEND: null,
  GOOGLE_ANALYTICS_SECRET_DESKTOP: null,
  GOOGLE_ANALYTICS_SECRET_EXTENSION: null,
  GOOGLE_ANALYTICS_SECRET: null,
};

// ─── The DERIVED signing keys ────────────────────────────────────────
// CSC_LINK and APPLE_API_KEY are derived from the brand's signing tree, never
// pasted, so this op must not call them missing. Real material only, because the
// password gate is the real container check.
const SIGNING_PASSWORD = 'fixture-password';
const SIGNING_KEY_ID = 'FIXKEY1234';

const SIGNING_FIXTURE = mkTmp('manager-env-rules-signing-');
execSync(
  `openssl req -x509 -nodes -newkey rsa:2048 -keyout "${SIGNING_FIXTURE}/private.key" -out "${SIGNING_FIXTURE}/cert.pem" -days 365 -subj "/CN=Fixture/C=US"`,
  { stdio: 'pipe' },
);
execSync(
  `openssl pkcs12 -export -legacy -inkey "${SIGNING_FIXTURE}/private.key" -in "${SIGNING_FIXTURE}/cert.pem" -out "${SIGNING_FIXTURE}/fixture.p12" -passout pass:${SIGNING_PASSWORD}`,
  { stdio: 'pipe' },
);

const APPLE_BRAND = {
  brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
  certificates: { providers: { apple: { bundleIdPrefix: 'com.fixture' } } },
  targets: { desktop: { type: 'desktop' } },
};

// A backend that sends to one phone app, so it owes a push key
const SENDING_BRAND = {
  brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
  certificates: { providers: { apple: { apps: [{ bundleId: 'com.fixture.phone', push: ['sandbox'] }] } } },
  targets: { backend: { type: 'backend' } },
};

// The signing tree the certificates walk writes, in the brand tier.
function stageSigningTree(brandRoot) {
  const dir = path.join(brandRoot, '.omega', 'certificates', 'apple');
  fs.mkdirSync(path.join(dir, 'certificates'), { recursive: true });
  fs.copyFileSync(path.join(SIGNING_FIXTURE, 'fixture.p12'), path.join(dir, 'certificates', 'DEVELOPER_ID_APPLICATION_G2.p12'));
  fs.writeFileSync(path.join(dir, `AuthKey_${SIGNING_KEY_ID}.p8`), 'fixture-key');
}

const APPLE_ENV = {
  APPLE_API_ISSUER: 'issuer',
  APPLE_API_KEY_ID: SIGNING_KEY_ID,
  APPLE_TEAM_ID: 'TEAM123',
  CSC_KEY_PASSWORD: SIGNING_PASSWORD,
  CSC_LINK: null,
  APPLE_API_KEY: null,
  // A desktop target ships the Windows installer and the snap by default,
  // so their keys are served here and only the Apple pair is in question.
  WIN_EV_TOKEN_PATH: 'fixture-token-path',
  WIN_CSC_KEY_PASSWORD: 'fixture-pin',
  SNAPCRAFT_STORE_CREDENTIALS: 'fixture-credentials',
};

describe('env-rules', () => {
  test('env-rules op: the canonical per-target GA id owes its target\'s secret, the website\'s none', async (t) => {
    const { lines, keys } = await runOp(t, CANONICAL, {
      env: { RECAPTCHA_SECRET_KEY: null, ...GA_KEYS },
    });

    // The flagship rule, on the shape brands actually carry: the id lives at
    // targets.<t>.analytics.providers.google.id, so a brand-ROOT evaluation
    // would find nothing to warn about.
    assert.deepStrictEqual(keys.sort(), ['GOOGLE_ANALYTICS_SECRET_BACKEND', 'RECAPTCHA_SECRET_KEY']);

    const said = lines.join('\n');
    // The BRAND-level key name, what a human sets in the brand .env, and the
    // path that requires it.
    assert.match(said, /GOOGLE_ANALYTICS_SECRET_BACKEND/);
    assert.match(said, /analytics\.providers\.google\.id/);
    assert.match(said, /RECAPTCHA_SECRET_KEY/);
    assert.match(said, /captcha\.providers\.recaptcha\.siteKey/);
  });

  test('env-rules op: a target the brand does not enable owes nothing', async (t) => {
    // The SHARED-id shape: one id for every surface. Only the enabled targets'
    // secrets are owed — the desktop/extension halves of a web+backend brand are
    // keys nobody could ever fill in for a target that does not exist.
    const { keys } = await runOp(t, {
      ...CANONICAL,
      analytics: { providers: { google: { id: 'G-SHARED' } } },
      targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    }, { env: { RECAPTCHA_SECRET_KEY: 'fixture-secret', ...GA_KEYS } });

    assert.deepStrictEqual(keys, ['GOOGLE_ANALYTICS_SECRET_BACKEND']);
  });

  test('env-rules op: each target\'s own secret is judged on its own', async (t) => {
    const { keys } = await runOp(t, {
      ...CANONICAL,
      targets: { ...CANONICAL.targets, extension: { type: 'extension', analytics: { providers: { google: { id: 'G-FIXTUREEXT' } } } } },
    }, {
      env: { RECAPTCHA_SECRET_KEY: 'fixture-secret', ...GA_KEYS, GOOGLE_ANALYTICS_SECRET_BACKEND: 'backend-secret' },
    });

    assert.deepStrictEqual(keys, ['GOOGLE_ANALYTICS_SECRET_EXTENSION']);
  });

  // The target is addressed by NAME and typed by its `type`: the schema's
  // rules are scoped by TYPE, so a renamed target still owes its type's key.
  test('env-rules op: an extension target NAMED companion still owes GOOGLE_ANALYTICS_SECRET_EXTENSION', async (t) => {
    const { keys, lines } = await runOp(t, {
      brand: { id: 'fixture', name: 'Fixture Brand', url: 'https://fixture.test' },
      analytics: { providers: { google: { id: null } } },
      targets: { companion: { type: 'extension', analytics: { providers: { google: { id: 'G-COMPANION' } } } } },
    }, { env: { RECAPTCHA_SECRET_KEY: 'fixture-secret', ...GA_KEYS } });

    assert.deepStrictEqual(keys, ['GOOGLE_ANALYTICS_SECRET_EXTENSION'], 'the key is the TYPE\'s, the target is found by it');
    assert.match(lines.join('\n'), /analytics\.providers\.google\.id/);
  });

  test('env-rules op: a target-less entry is judged against the brand config', async (t) => {
    // SENTRY_AUTH_TOKEN belongs to the monitoring SERVICE — no target reads it,
    // so no target's resolved config could ever raise it.
    const { keys } = await runOp(t, {
      brand: { id: 'fixture' },
      monitoring: { providers: { sentry: { dsn: 'https://abc@o1.ingest.sentry.io/2' } } },
      targets: { web: { type: 'web' } },
    }, { env: { SENTRY_AUTH_TOKEN: null, ...GA_KEYS } });

    assert.deepStrictEqual(keys, ['SENTRY_AUTH_TOKEN']);
  });

  test('env-rules op: a target-less entry sees the PER-TARGET value too', async (t) => {
    // The canonical Sentry shape: the monitoring service writes each DSN under its
    // target and leaves the shared slot null, so a brand-ROOT read alone would
    // never owe SENTRY_AUTH_TOKEN on the shape brands actually carry.
    const { keys } = await runOp(t, {
      brand: { id: 'fixture' },
      monitoring: { providers: { sentry: { dsn: null } } },
      targets: {
        web: { type: 'web', monitoring: { providers: { sentry: { dsn: 'https://abc@o1.ingest.sentry.io/2' } } } },
        backend: { type: 'backend' },
      },
    }, { env: { SENTRY_AUTH_TOKEN: null, ...GA_KEYS } });

    assert.deepStrictEqual(keys, ['SENTRY_AUTH_TOKEN']);
  });

  test('env-rules op: a backend with Anthropic\'s key and no OpenAI key is told once which key asks for it, and the walk goes on', async (t) => {
    const { lines, keys } = await runOp(t, { brand: { id: 'fixture' }, targets: { web: { type: 'web' }, backend: { type: 'backend' } } }, {
      env: { ANTHROPIC_API_KEY: 'fixture-key', OPENAI_API_KEY: null, ...GA_KEYS },
    });

    assert.strictEqual(lines.filter((line) => line.includes('OPENAI_API_KEY (required by ANTHROPIC_API_KEY) is missing from the .env cascade')).length, 1, lines.join('\n'));
    assert.deepStrictEqual(keys, ['OPENAI_API_KEY']);
  });

  test('env-rules op: a key the cascade already serves is not a violation', async (t) => {
    const { result } = await runOp(
      t,
      { brand: { id: 'fixture' }, captcha: { providers: { recaptcha: { siteKey: '6Lfixture' } } }, targets: { backend: { type: 'backend' } } },
      { env: { RECAPTCHA_SECRET_KEY: 'fixture-secret' } },
    );

    assert.deepStrictEqual(result.output.envRules.violations, []);
  });

  test('env-rules op: an unconfigured brand owes nothing — the rule is one-directional', async (t) => {
    const { result, lines } = await runOp(t, { brand: { id: 'fixture' }, targets: { web: { type: 'web' }, backend: { type: 'backend' } } }, {
      env: { RECAPTCHA_SECRET_KEY: null, ...GA_KEYS },
    });

    assert.deepStrictEqual(result.output.envRules.violations, []);
    assert.match(lines.join('\n'), /✓/, 'the clean state still says so');
  });

  test('env-rules op: a signing tree ANSWERS CSC_LINK and APPLE_API_KEY, so neither is owed', async (t) => {
    const { keys } = await runOp(t, APPLE_BRAND, { env: { ...GA_KEYS, ...APPLE_ENV }, stage: stageSigningTree });

    assert.deepStrictEqual(keys, [], `the derivation answers both: ${keys.join(', ')}`);
  });

  test('env-rules op: with no signing tree, both derived keys are still owed', async (t) => {
    const { keys, lines } = await runOp(t, APPLE_BRAND, { env: { ...GA_KEYS, ...APPLE_ENV } });

    assert.deepStrictEqual(keys.sort(), ['APPLE_API_KEY', 'CSC_LINK']);
    assert.match(lines.join('\n'), /certificates\.providers\.apple/);
  });

  // The tree answers APPLE_API_KEY, so a check cut short by the bad path would call it missing
  test('env-rules op: a signing path that climbs out with ../, or names no file, is named, and the op goes on', async (t) => {
    for (const [typed, named] of [['../outside.p12', '../outside.p12'], ['certs/gone.p12', path.join('certs', 'gone.p12')]]) {
      const { lines, keys } = await runOp(t, APPLE_BRAND, {
        env: { ...GA_KEYS, ...APPLE_ENV, CSC_LINK: typed, SNAPCRAFT_STORE_CREDENTIALS: null },
        stage: stageSigningTree,
      });

      assert.ok(lines.some((line) => line.includes('CSC_LINK') && line.includes(named)), lines.join('\n'));
      assert.ok(keys.includes('SNAPCRAFT_STORE_CREDENTIALS'), `a key that is missing is not among ${keys.join(', ')}`);
      assert.ok(!keys.includes('APPLE_API_KEY'), 'a key the signing tree answers is called missing');
    }
  });

  test('env-rules op: a backend that sends to an app is warned of its missing push key, and of nothing once the key\'s file is there', async (t) => {
    const ids = { APPLE_TEAM_ID: 'TEAM123', APPLE_PUSH_KEY_ID_SANDBOX: SIGNING_KEY_ID };
    const owedPushKeys = async (env, stage) => (await runOp(t, SENDING_BRAND, { env: { ...GA_KEYS, APPLE_PUSH_KEY_SANDBOX: null, ...env }, stage })).keys.filter((key) => key.startsWith('APPLE_PUSH_'));

    assert.deepStrictEqual(await owedPushKeys({ APPLE_PUSH_KEY_ID_SANDBOX: null }), ['APPLE_PUSH_KEY_SANDBOX']);
    assert.deepStrictEqual(await owedPushKeys(ids, (brandRoot) => {
      stageSigningTree(brandRoot);
      fs.writeFileSync(path.join(brandRoot, '.env'), Object.entries(ids).map(([name, value]) => `${name}="${value}"\n`).join(''));
    }), []);
  });

  test('env-rules op: text typed where a push key goes that is none is warned of by the key\'s name, and no line shows any part of it', async (t) => {
    for (const pasted of PASTED_SECRETS) {
      const { lines } = await runOp(t, SENDING_BRAND, {
        env: { ...GA_KEYS, APPLE_PUSH_KEY_ID_SANDBOX: null, APPLE_PUSH_KEY_SANDBOX: pasted },
        stage: (brandRoot) => fs.writeFileSync(path.join(brandRoot, '.env'), serializeEnv({ APPLE_PUSH_KEY_SANDBOX: pasted })),
      });

      assert.strictEqual(lines.filter((line) => line.includes('⚠') && line.includes('APPLE_PUSH_KEY_SANDBOX')).length, 1);
      assert.deepStrictEqual(shownPieces(lines.join('\n'), pasted), []);
    }
  });

  test('env-rules: the op runs in the workspace service', () => {
    assert.ok(OPERATIONS.workspace.some((operation) => operation.name === 'env-rules'), 'the workspace service walks it');
  });
});
