/**
 * The shared `.env` → Actions secrets publisher, web's and the extension's ONE
 * copy of derive → collect → guard → publish.
 *
 * Offline by construction: the brand and target are temp dirs, the `gh`
 * boundary is injected in every test, and a checkout is a real `git init` with
 * a real `origin` in that temp dir (the origin gate reads it the way a deploy
 * does), so no test touches a remote or the network. What it pins is the orchestration each framework binds: the SCHEMA
 * decides the key set, the COMPOSED env supplies the values, the brand's
 * DECLARED repo gates the send, and every skip is loud.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { describe, test, mkTmp, ownEnv, runOk, withOrigin, writeTree, PASTED_SECRETS, shownPieces } = require('@omega.js/devkit/test');
const { recordBrand, serializeEnv } = require('@omega.js/config');
const assert = require('node:assert/strict');

const { CI_FLAGS } = require('../../../../src/ci.js');
const { collectTargetSecrets, publishTargetSecrets } = require('../../../../src/target-secrets.js');
const { unpackPushKey } = require('../../../../src/push-keys.js');
const { mintPushKey } = require('../../../../src/test/apns-server.js');

const quiet = { log() {}, warn() {}, error() {} };
const noExec = () => { throw new Error('the boundary must not run'); };

const base64 = (text) => Buffer.from(text).toString('base64');

/**
 * A brand root with one target under targets/<target>, the brand .env holding
 * `brandEnv`, and the brand's repo OWNER declared when `owner` is given (the SOURCE
 * repo derives from it as `my-brand-omega`). `parent` places it inside
 * another directory (a nested brand's enclosing checkout); default the tmpdir.
 * `company` is the id of the company its config names.
 */
function tmpBrand({ target, brandEnv, owner, parent, company }) {
  const brand = parent ? path.join(parent, 'devkit-target-secrets') : mkTmp('devkit-target-secrets-');
  fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), [
    '{',
    "  brand: { id: 'my-brand', name: 'My Brand', url: 'https://my.brand' },",
    ...(owner ? [`  repo: { owner: '${owner}' },`] : []),
    ...(company ? [`  company: { id: '${company}' },`] : []),
    `  targets: { ${target}: {} },`,
    '}',
  ].join('\n'));
  if (brandEnv !== undefined) fs.writeFileSync(path.join(brand, '.env'), brandEnv);

  const targetDir = path.join(brand, 'targets', target);
  fs.mkdirSync(targetDir, { recursive: true });
  // The manifests a brand really has: what makes the walk find this root as the
  // brand root, which is what the lane reasons from.
  fs.writeFileSync(path.join(brand, 'package.json'), JSON.stringify({ name: 'my-brand', private: true, workspaces: ['targets/*'] }));
  fs.writeFileSync(path.join(targetDir, 'package.json'), JSON.stringify({ name: `my-brand-${target}`, private: true }));

  return { brand, targetDir };
}

/**
 * A desktop brand whose checkout is its declared repo, and the company it names: the
 * company's `.env` holds `companyEnv`, and `env` is a run on a machine whose own list
 * says where that company is.
 */
function tmpDesktopBrand({ brandEnv, companyEnv = '' }) {
  const { brand, targetDir } = tmpBrand({ target: 'desktop', brandEnv, owner: 'acme', company: 'acme-co' });
  withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');

  const parent = writeTree({
    'config/omega.json5': "{ brand: { id: 'acme-co' }, company: { id: 'self' } }",
    'company/.env': companyEnv,
  }, 'devkit-target-secrets-company-');
  const env = { ...ownEnv(CI_FLAGS), OMEGA_HOME: mkTmp('devkit-target-secrets-home-') };
  recordBrand({ id: 'acme-co', root: parent, name: 'Acme Co', url: 'https://acme.test' }, { env });

  return { brand, targetDir, companyDir: path.join(parent, 'company'), env };
}

/** What a desktop target's send hands `gh`: each secret's value, by its name. */
function sentDesktopSecrets({ targetDir, env }) {
  const sent = {};
  publishTargetSecrets({
    targetDir,
    target: 'desktop',
    logger: quiet,
    env,
    execFn: (file, args, options) => {
      if (args[0] === 'secret') sent[args[2]] = options.input;
      return '';
    },
  });
  return sent;
}

/** The three targets with an Analytics secret of their own, and the name each has in the brand's `.env`. */
const STREAM_KEYS = {
  backend: 'GOOGLE_ANALYTICS_SECRET_BACKEND',
  desktop: 'GOOGLE_ANALYTICS_SECRET_DESKTOP',
  extension: 'GOOGLE_ANALYTICS_SECRET_EXTENSION',
};

/** Every other key a deploy of those three refuses to go without, made up. */
const OWED = {
  GH_TOKEN: 'brand-token',
  OMEGA_ADMIN_KEY: 'admin',
  OMEGA_WEBHOOK_KEY: 'hook',
  OMEGA_NAMESPACE: 'ns',
  UNSUBSCRIBE_HMAC_KEY: 'hmac',
  WIN_EV_TOKEN_PATH: 'a'.repeat(40),
  WIN_CSC_KEY_PASSWORD: 'win-pin',
  SNAPCRAFT_STORE_CREDENTIALS: 'snap-login',
};

/**
 * A brand with an Analytics id, those three targets and a checkout of its declared repo.
 * `brandEnv` is its `.env`, as an object; `files` land beside it, by path.
 */
function tmpStreamBrand(brandEnv, files = {}) {
  const brand = writeTree({
    'config/omega.json5': `{
      brand: { id: 'my-brand', name: 'My Brand' },
      repo: { owner: 'acme' },
      analytics: { providers: { google: { id: 'G-ACME123' } } },
      targets: { backend: { type: 'backend' }, desktop: { type: 'desktop' }, extension: { type: 'extension' } },
    }`,
    '.env': serializeEnv(brandEnv),
    'package.json': JSON.stringify({ name: 'my-brand', private: true, workspaces: ['targets/*'] }),
    ...Object.fromEntries(Object.keys(STREAM_KEYS).map((target) => [`targets/${target}/package.json`, JSON.stringify({ name: `my-brand-${target}`, private: true })])),
    ...files,
  }, 'devkit-target-secrets-streams-');
  withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');

  return brand;
}

const PUSH_KEY_ID = 'ABC123DEFG';
const PUSH_KEY_FILE = path.join('.omega', 'certificates', 'apple', `AuthKey_${PUSH_KEY_ID}.p8`);

/** The push key's names among `names`, in order. */
const pushNames = (names) => names.filter((name) => name.startsWith('APPLE_PUSH_')).sort();

/**
 * A brand of a company with a target of each type and these phone apps, its checkout its declared
 * repo. `brandEnv` and `companyEnv` are the two `.env` files, as objects; `brandFiles` and
 * `companyFiles` land in the two folders, by path. `env` is a run on the machine that holds both.
 */
function tmpPushBrand(apps, { brandEnv = {}, companyEnv = {}, brandFiles = {}, companyFiles = {} } = {}) {
  const types = ['backend', 'desktop', 'extension', 'web'];
  const under = (folder, files) => Object.fromEntries(Object.entries(files).map(([file, text]) => [path.join(folder, file), text]));
  const root = writeTree({
    ...under('brand', {
      'config/omega.json5': JSON.stringify({
        brand: { id: 'my-brand', name: 'My Brand' },
        company: { id: 'acme-co' },
        repo: { owner: 'acme' },
        certificates: { providers: { apple: { apps } } },
        targets: Object.fromEntries(types.map((type) => [type, { type }])),
      }),
      '.env': serializeEnv({ ...OWED, ...brandEnv }),
      'package.json': JSON.stringify({ name: 'my-brand', private: true, workspaces: ['targets/*'] }),
      ...Object.fromEntries(types.map((type) => [`targets/${type}/package.json`, JSON.stringify({ name: `my-brand-${type}`, private: true })])),
      ...brandFiles,
    }),
    ...under('parent', { 'config/omega.json5': "{ brand: { id: 'acme-co' }, company: { id: 'self' } }" }),
    ...under('parent/company', { '.env': serializeEnv({ APPLE_TEAM_ID: 'TEAMTEST12', ...companyEnv }), ...companyFiles }),
  }, 'devkit-target-secrets-push-');
  const brand = path.join(root, 'brand');
  withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');

  const env = { ...ownEnv(CI_FLAGS), OMEGA_HOME: mkTmp('devkit-target-secrets-home-') };
  recordBrand({ id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' }, { env });

  return { brand, companyDir: path.join(root, 'parent', 'company'), env, targetDirOf: (type) => path.join(brand, 'targets', type) };
}

describe('target-secrets', () => {
  // the `.env.<environment>` overlay reaches this lane too. What a runner
  // builds is a RELEASE, so the publish composes PRODUCTION: a developer machine's
  // `.env.development` values must never become the repo's Actions secrets, and
  // the composed set must not depend on which shell ran the publish.
  test('collect: the publish composes PRODUCTION, never this shell\'s environment', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'extension',
      brandEnv: 'CHROME_CLIENT_ID=live-id\n',
    });
    fs.writeFileSync(path.join(brand, '.env.development'), 'CHROME_CLIENT_ID=dev-id\n');
    fs.writeFileSync(path.join(brand, '.env.production'), 'CHROME_CLIENT_ID=prod-id\n');

    for (const environment of ['development', 'testing', 'production']) {
      assert.deepStrictEqual(collectTargetSecrets({ targetDir, target: 'extension', env: ownEnv({ OMEGA_ENVIRONMENT: environment }) }), {
        CHROME_CLIENT_ID: 'prod-id',
      }, `a publish run under ${environment} still publishes the production value`);
    }
  });

  test('collect: the SCHEMA names the keys, the composed env supplies the values', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'extension',
      brandEnv: 'CHROME_CLIENT_ID=chrome-id\nGOOGLE_ANALYTICS_SECRET_EXTENSION=mp-secret\nMY_CUSTOM_THING=custom\n',
    });

    // GOOGLE_ANALYTICS_SECRET_EXTENSION travels under its `.env` name, though
    // the composed env holds it under the short one; the key the schema does
    // not know is the consumer's own and travels too, because their workflow
    // step is the only thing that reads it.
    assert.deepStrictEqual(collectTargetSecrets({ targetDir, target: 'extension' }), {
      CHROME_CLIENT_ID: 'chrome-id',
      GOOGLE_ANALYTICS_SECRET_EXTENSION: 'mp-secret',
      MY_CUSTOM_THING: 'custom',
    });

    // The same cascade read for a different target answers THAT target's set:
    // the target string is the only thing a framework binds. None of the
    // DECLARED keys is web's; the consumer's own key has no target of its own,
    // so it reaches every one.
    assert.deepStrictEqual(collectTargetSecrets({ targetDir, target: 'web' }), {
      MY_CUSTOM_THING: 'custom',
    });
  });

  // One repo holds the secrets of every target of a brand, so a target that sent
  // these two as its own keys would write over what the desktop app sent.
  test('collect: the installer certificate and its password are the desktop target\'s alone', () => {
    const installer = { CSC_INSTALLER_LINK: 'https://certs.example.com/installer.p12', CSC_INSTALLER_KEY_PASSWORD: 'installer-pin' };
    const brand = writeTree({
      'config/omega.json5': "{ brand: { id: 'acme' }, targets: { desktop: { type: 'desktop' }, extension: { type: 'extension' }, website: { type: 'web' } } }",
      '.env': serializeEnv(installer),
      'targets/desktop/package.json': '{}',
      'targets/extension/package.json': '{}',
      'targets/website/package.json': '{}',
    }, 'devkit-target-secrets-installer-');
    const collect = (name, target) => collectTargetSecrets({ targetDir: path.join(brand, 'targets', name), target });

    assert.deepStrictEqual(collect('desktop', 'desktop'), installer);
    assert.deepStrictEqual(collect('extension', 'extension'), {});
    assert.deepStrictEqual(collect('website', 'web'), {});
  });

  // the backend's whole delivered set in one read, the OAuth family
  // the schema knows only as a PATTERN (so only the composed env can name the
  // providers this brand configured), a key of the consumer's own, and the two
  // that must stay home.
  test('collect: backend publishes the CONNECTIONS family and the custom key, never a machine-local one', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'backend',
      brandEnv: [
        'CONNECTIONS_GITHUB_CLIENT_ID=gh-client-id',
        'CONNECTIONS_GITHUB_CLIENT_SECRET=gh-client-secret',
        'ACME_WEBHOOK_KEY=acme-webhook',
        'OMEGA_ADMIN_KEY=admin',
        'OMEGA_FONTAWESOME_ROOT=/Users/someone/fa',
        '',
      ].join('\n'),
    });

    const keys = Object.keys(collectTargetSecrets({ targetDir, target: 'backend' })).sort();

    assert.deepStrictEqual(keys, [
      'ACME_WEBHOOK_KEY',
      'CONNECTIONS_GITHUB_CLIENT_ID',
      'CONNECTIONS_GITHUB_CLIENT_SECRET',
      'OMEGA_ADMIN_KEY',
    ]);
  });

  test('publish: the collected keys go to the declared repo, values on stdin', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'web',
      brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\nCLOUDFLARE_TOKEN=cf-token\n',
      owner: 'acme',
    });
    const gh = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    const result = publishTargetSecrets({
      targetDir,
      target: 'web',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      execFn: (file, args, options) => { gh.push({ file, args, input: (options || {}).input }); return ''; },
    });

    assert.deepStrictEqual(result.published, ['CLOUDFLARE_TOKEN', 'OMEGA_LICENSE_KEY']);
    assert.deepStrictEqual(gh.map((call) => call.args.join(' ')), [
      '--version', 'api user',
      'secret set CLOUDFLARE_TOKEN --repo acme/my-brand-omega',
      'secret set OMEGA_LICENSE_KEY --repo acme/my-brand-omega',
    ]);
    // Values travel on stdin, never in argv.
    assert.deepStrictEqual(gh.slice(2).map((call) => call.input), ['cf-token', 'omg_live_fixture']);
    assert.ok(gh.every((call) => !call.args.join(' ').includes('omg_live_fixture')));
  });

  test('publish: a website with a stream id is not refused for its Analytics secret, and a filled one is never sent', () => {
    for (const line of ['', 'GOOGLE_ANALYTICS_SECRET_WEB="mp-secret"\n']) {
      const brand = writeTree({
        'config/omega.json5': "{ brand: { id: 'my-brand', name: 'My Brand' }, repo: { owner: 'acme' }, analytics: { providers: { google: { id: 'G-ACME123' } } }, targets: { web: { type: 'web' } } }",
        '.env': `OMEGA_LICENSE_KEY="omg_live_fixture"\n${line}`,
        'package.json': JSON.stringify({ name: 'my-brand', private: true, workspaces: ['targets/*'] }),
        'targets/web/package.json': JSON.stringify({ name: 'my-brand-web', private: true }),
      }, 'devkit-target-secrets-analytics-');
      withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');

      const { published } = publishTargetSecrets({ targetDir: path.join(brand, 'targets', 'web'), target: 'web', logger: quiet, env: ownEnv(CI_FLAGS), execFn: () => '' });

      assert.deepStrictEqual(published, ['OMEGA_LICENSE_KEY'], line || 'no secret in the .env');
    }
  });

  // One repo holds all three, so a shared name leaves each run with whichever was sent last
  test('publish: the backend, the desktop app and the extension each send their own Analytics secret, under a name of its own', () => {
    const brand = tmpStreamBrand({
      ...OWED,
      GOOGLE_ANALYTICS_SECRET_BACKEND: 'backend-stream',
      GOOGLE_ANALYTICS_SECRET_DESKTOP: 'desktop-stream',
      GOOGLE_ANALYTICS_SECRET_EXTENSION: 'extension-stream',
    });
    const sent = [];

    for (const target of Object.keys(STREAM_KEYS)) {
      publishTargetSecrets({
        targetDir: path.join(brand, 'targets', target),
        target,
        logger: quiet,
        env: ownEnv(CI_FLAGS),
        execFn: (file, args, options) => {
          if (args[0] === 'secret' && args[2].includes('ANALYTICS')) sent.push([args[2], options.input]);
          return '';
        },
      });
    }

    assert.deepStrictEqual(sent, [
      ['GOOGLE_ANALYTICS_SECRET_BACKEND', 'backend-stream'],
      ['GOOGLE_ANALYTICS_SECRET_DESKTOP', 'desktop-stream'],
      ['GOOGLE_ANALYTICS_SECRET_EXTENSION', 'extension-stream'],
    ]);
  });

  test('collect: a plain GOOGLE_ANALYTICS_SECRET in a target\'s own .env is sent under that target\'s name, over the brand\'s value', () => {
    for (const [target, key] of Object.entries(STREAM_KEYS)) {
      const brand = tmpStreamBrand({ [key]: 'brand-stream' }, { [`targets/${target}/.env`]: 'GOOGLE_ANALYTICS_SECRET="own-stream"\n' });

      assert.deepStrictEqual(collectTargetSecrets({ targetDir: path.join(brand, 'targets', target), target }), { [key]: 'own-stream' });
    }
  });

  test('publish: a target with an Analytics id and no secret is refused by its own key, though the other targets have theirs', () => {
    for (const [target, key] of Object.entries(STREAM_KEYS)) {
      const others = Object.values(STREAM_KEYS).filter((other) => other !== key);
      const brand = tmpStreamBrand({ ...OWED, ...Object.fromEntries(others.map((other) => [other, 'other-stream'])) });

      assert.throws(() => publishTargetSecrets({ targetDir: path.join(brand, 'targets', target), target, logger: quiet, env: ownEnv(CI_FLAGS), execFn: noExec }), (error) => {
        assert.deepStrictEqual(error.message.match(/GOOGLE_ANALYTICS_SECRET\w*/g), [key], error.message);
        assert.deepStrictEqual(error.missing.map((owed) => owed.key), [key], 'and as a list, for who acts on it');
        return true;
      });
    }
  });

  // desktop's signing secrets are named by PATH in the cascade
  // (CSC_LINK=config/certs/dev-id.p12) and CI needs the FILE, so the one shape
  // difference between the three binds is a resolver applied before the send.
  test('publish: a resolveValue seam transforms each value, and a falsy return drops the key', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'web',
      brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\nCLOUDFLARE_TOKEN=cf-token\n',
      owner: 'acme',
    });
    const gh = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    // The seam sees the composed value and its key.
    assert.deepStrictEqual(collectTargetSecrets({ targetDir, target: 'web', resolveValue: (value, key) => `${key}:${value}` }), { CLOUDFLARE_TOKEN: 'CLOUDFLARE_TOKEN:cf-token', OMEGA_LICENSE_KEY: 'OMEGA_LICENSE_KEY:omg_live_fixture' });

    const result = publishTargetSecrets({
      targetDir,
      target: 'web',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      resolveValue: (value, key) => (key === 'OMEGA_LICENSE_KEY' ? base64(value) : null),
      execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
    });

    // The dropped key never reaches gh; the kept one travels transformed.
    assert.deepStrictEqual(result.published, ['OMEGA_LICENSE_KEY']);
    assert.deepStrictEqual(gh.map((call) => call.args.join(' ')), [
      '--version', 'api user',
      'secret set OMEGA_LICENSE_KEY --repo acme/my-brand-omega',
    ]);
    assert.deepStrictEqual(gh.slice(2).map((call) => call.input), [base64('omg_live_fixture')]);
  });

  test('publish: the four skips are loud, and none of them touches gh', () => {
    const said = [];
    const loud = { log: (m) => said.push(m), warn: (m) => said.push(m), error: (m) => said.push(m) };

    // A key the schema DECLARES for another target: nothing composes for web.
    // (A key the schema does not know at all would compose here.)
    const empty = tmpBrand({ target: 'web', brandEnv: 'CHROME_CLIENT_ID=chrome-id\n', owner: 'acme' });
    const keyed = tmpBrand({ target: 'web', brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\n', owner: 'acme' });
    const undeclared = tmpBrand({ target: 'web', brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\n' });

    // 1. CI already has the repo secrets, and the runner token can't write them.
    assert.deepStrictEqual(publishTargetSecrets({ targetDir: keyed.targetDir, target: 'web', logger: loud, env: ownEnv({ CI: 'true' }), execFn: noExec }), { skipped: 'ci' });

    // 2. Nothing composed for this target.
    assert.deepStrictEqual(publishTargetSecrets({ targetDir: empty.targetDir, target: 'web', logger: loud, env: ownEnv(CI_FLAGS), execFn: noExec }), { skipped: 'no-secrets' });

    // 3. No GitHub remote to publish to: a checkout nobody has pushed yet.
    runOk('git', ['-C', keyed.brand, 'init', '-q']);
    assert.deepStrictEqual(publishTargetSecrets({
        targetDir: keyed.targetDir, target: 'web', logger: loud, env: ownEnv(CI_FLAGS), execFn: noExec,
      }), { skipped: 'no-remote' });

    // 4. The brand names no repo: an inferred remote is never proof.
    assert.deepStrictEqual(publishTargetSecrets({
        targetDir: undeclared.targetDir, target: 'web', logger: loud, env: ownEnv(CI_FLAGS), execFn: noExec,
      }), { skipped: 'no-declared-repo' });

    const heard = said.join('\n');
    assert.match(heard, /CI already has the repo secrets/);
    assert.match(heard, /no keys composed for this target/);
    assert.match(heard, /no GitHub remote/);
    assert.match(heard, /names no GitHub repo in config/);
    assert.ok(heard.includes('Set repo.owner and brand.id in config/omega.json5: the source repo is <brand.id>-omega under that owner.'));
  });

  // the checkout's origin is not the source repo the config derives. The
  // brand root IS that checkout's toplevel, so this is a brand that could have
  // been its own and is not: publishing would arm a repo that is not the
  // derived one, which is the harm, so it REFUSES on the one drift line.
  test('publish: an origin that is not the derived source repo REFUSES with the one drift line, and publishes nothing', () => {
    const keyed = tmpBrand({ target: 'web', brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\n', owner: 'acme' });
    const gh = [];
    withOrigin(keyed.brand, 'git@github.com:omegajs-dev/omega.git');

    assert.throws(() => publishTargetSecrets({
        targetDir: keyed.targetDir, target: 'web', logger: quiet, env: ownEnv(CI_FLAGS),
        execFn: (file, args) => { gh.push(args.join(' ')); return ''; },
      }), (error) => {
        assert.strictEqual(error.message, 'origin is omegajs-dev/omega but config derives acme/my-brand-omega: fix repo.owner in config/omega.json5 or move the repo');
        return true;
      });
    assert.deepStrictEqual(gh, [], 'not one gh call: no auth check, no secret set');
  });

  // A NESTED brand (a folder of a bigger repo, as this monorepo's playground is) has a
  // remote that answers the ENCLOSING repo. The origin gate reads only a `.git` AT the
  // brand root, so it has nothing to compare there; the secrets have to be on the
  // DECLARED repo, where the workflow runs.
  test('publish: a NESTED brand publishes to its DECLARED repo, remote mismatch and all', () => {
    // The brand folder sits inside a bigger checkout, whose remote is the
    // monorepo's: exactly the shape a walk-up read would take for a stranger's.
    const outer = mkTmp('devkit-target-secrets-outer-');
    withOrigin(outer, 'git@github.com:omegajs-dev/omega.git');
    const { targetDir } = tmpBrand({
      target: 'web',
      brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\n',
      owner: 'omegajs-dev',
      parent: outer,
    });
    const gh = [];

    const result = publishTargetSecrets({
      targetDir,
      target: 'web',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
    });

    assert.deepStrictEqual(result.published, ['OMEGA_LICENSE_KEY']);
    assert.deepStrictEqual(gh.map((call) => call.args.join(' ')), [
      '--version', 'api user',
      'secret set OMEGA_LICENSE_KEY --repo omegajs-dev/my-brand-omega',
    ]);
  });

  // a key with no `.env` home rides the publish too, since backend's deploy
  // credential is a FILE the firebase service mints (never an env value), and the
  // runner needs it as a repo secret like everything else. The seam is separate
  // from `resolveValue` on purpose: an extra arrives already valued.
  test('publish: extraSecrets ride the publish, over the composed values and past the resolveValue seam', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'web',
      brandEnv: 'OMEGA_LICENSE_KEY=omg_live_fixture\nCLOUDFLARE_TOKEN=cf-token\n',
      owner: 'acme',
    });
    const gh = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    const result = publishTargetSecrets({
      targetDir,
      target: 'web',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      extraSecrets: {
        // No schema key, no composed value: it exists only here
        OMEGA_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}',
        // A composed key an extra OVERRIDES, and one an empty extra never claims
        OMEGA_LICENSE_KEY: 'omg_live_from_the_caller',
        CLOUDFLARE_TOKEN: '',
      },
      // The value seam is the COMPOSED half's: an extra is published verbatim
      resolveValue: (value) => `resolved:${value}`,
      execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
    });

    assert.deepStrictEqual(result.published, ['CLOUDFLARE_TOKEN', 'OMEGA_LICENSE_KEY', 'OMEGA_SERVICE_ACCOUNT_JSON']);
    assert.deepStrictEqual(gh.slice(2).map((call) => call.args.join(' ')), [
      'secret set CLOUDFLARE_TOKEN --repo acme/my-brand-omega',
      'secret set OMEGA_LICENSE_KEY --repo acme/my-brand-omega',
      'secret set OMEGA_SERVICE_ACCOUNT_JSON --repo acme/my-brand-omega',
    ]);
    assert.deepStrictEqual(gh.slice(2).map((call) => call.input), [
      'resolved:cf-token',
      'omg_live_from_the_caller',
      '{"type":"service_account"}',
    ]);
  });

  test('publish: an extra secret ALONE is a publish, never the empty-set skip', () => {
    // Another target's DECLARED key, so the composed set for web is empty (a key
    // the schema does not know would compose for every target).
    const { brand, targetDir } = tmpBrand({ target: 'web', brandEnv: 'CHROME_CLIENT_ID=chrome-id\n', owner: 'acme' });
    const gh = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    const result = publishTargetSecrets({
      targetDir,
      target: 'web',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      extraSecrets: { OMEGA_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}' },
      execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
    });

    assert.deepStrictEqual(result.published, ['OMEGA_SERVICE_ACCOUNT_JSON']);
    assert.deepStrictEqual(gh.map((call) => call.args.join(' ')), [
      '--version', 'api user',
      'secret set OMEGA_SERVICE_ACCOUNT_JSON --repo acme/my-brand-omega',
    ]);
  });

  // ─── The seams, in ONE table ─────────────────────────────────────────
  // The four framework bind files are gone: a caller passes a target string and
  // devkit brings that type's own shape differences. These prove each entry.
  test('seams: desktop base64s a file-path secret, and an ABSOLUTE tree path resolves as given', () => {
    const { brand, targetDir } = tmpBrand({ target: 'desktop', owner: 'acme' });
    const gh = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    // The derived signing paths are ABSOLUTE (they point into the signing tree,
    // outside the target), so an absolute value must resolve as given.
    const keyFile = path.join(brand, 'AuthKey_ABSOLUTE01.p8');
    fs.writeFileSync(keyFile, 'authkey-bytes');
    fs.writeFileSync(path.join(brand, '.env'), [
      `APPLE_API_KEY=${keyFile}`,
      'APPLE_API_KEY_ID=ABSOLUTE01',
      'APPLE_API_ISSUER=issuer-uuid',
      'APPLE_TEAM_ID=TEAMTEST12',
      'CSC_LINK=config/certs/mine.p12',
      'CSC_KEY_PASSWORD=pw',
    ].join('\n'));
    // The relative one an operator may still type by hand, under the target.
    fs.mkdirSync(path.join(targetDir, 'config', 'certs'), { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'config', 'certs', 'mine.p12'), 'p12-bytes');

    const result = publishTargetSecrets({
      targetDir,
      target: 'desktop',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
    });

    const sent = new Map(gh.slice(2).map((call) => [call.args[2], call.input]));
    assert.ok(result.published.includes('APPLE_API_KEY'));
    assert.strictEqual(sent.get('APPLE_API_KEY'), base64('authkey-bytes'), 'the absolute path publishes as bytes');
    assert.strictEqual(sent.get('CSC_LINK'), base64('p12-bytes'), 'a relative path still resolves under the target');
    assert.strictEqual(sent.get('CSC_KEY_PASSWORD'), 'pw', 'a value that names no file travels verbatim');
  });

  test('desktop: a signing file only the company holds, named by a path in its .env, is sent as its bytes', () => {
    const files = { CSC_LINK: 'app.p12', CSC_INSTALLER_LINK: 'installer.p12', APPLE_API_KEY: 'key.p8' };
    const { targetDir, companyDir, env } = tmpDesktopBrand({
      companyEnv: Object.entries(files).map(([key, name]) => `${key}=".omega/certificates/apple/${name}"\n`).join(''),
    });
    for (const name of Object.values(files)) {
      jetpack.write(path.join(companyDir, '.omega', 'certificates', 'apple', name), `bytes of ${name}`);
    }

    assert.deepStrictEqual(sentDesktopSecrets({ targetDir, env }), {
      CSC_LINK: base64('bytes of app.p12'),
      CSC_INSTALLER_LINK: base64('bytes of installer.p12'),
      APPLE_API_KEY: base64('bytes of key.p8'),
    });
  });

  test('desktop: a signing path that names no file stops the send and the dry run, naming each place', () => {
    const { brand, targetDir, companyDir, env } = tmpDesktopBrand({ brandEnv: 'CSC_LINK="certs/gone.p12"\n' });
    const places = [targetDir, brand, companyDir].map((root) => path.join(root, 'certs', 'gone.p12'));

    for (const dryRun of [false, true]) {
      assert.throws(() => publishTargetSecrets({ targetDir, target: 'desktop', logger: quiet, env, dryRun, execFn: noExec }), (error) => {
        assert.ok(error.message.includes(`CSC_LINK: no file at ${places.join(' or ')}. Nothing was published.`), error.message);
        return true;
      });
    }
  });

  test('desktop: a secret pasted where a signing path goes stops the send, and no line or error shows any part of it', () => {
    const { brand, targetDir, env } = tmpDesktopBrand({});
    const said = [];
    const say = (line) => said.push(String(line));

    for (const key of ['CSC_LINK', 'CSC_INSTALLER_LINK', 'APPLE_API_KEY']) {
      for (const pasted of PASTED_SECRETS) {
        fs.writeFileSync(path.join(brand, '.env'), serializeEnv({ [key]: pasted }));

        assert.throws(() => publishTargetSecrets({ targetDir, target: 'desktop', logger: { log: say, warn: say, error: say }, env, execFn: noExec }), (error) => {
          assert.ok(error.message.includes(key) && error.message.includes(`a value of ${pasted.length} characters`), error.message);
          say(error.message);
          return true;
        });
      }
    }

    assert.deepStrictEqual(PASTED_SECRETS.flatMap((pasted) => shownPieces(said.join('\n'), pasted)), []);
  });

  test('desktop: a signing path that climbs out with ../ stops the send naming it, though a file is there', () => {
    const typed = '../certs/other.p12';
    const { targetDir, env } = tmpDesktopBrand({ brandEnv: `CSC_LINK="${typed}"\n` });
    jetpack.write(path.join(targetDir, typed), 'p12-bytes');

    assert.throws(() => publishTargetSecrets({ targetDir, target: 'desktop', logger: quiet, env, execFn: noExec }), (error) => {
      assert.ok(error.message.includes(typed), error.message);
      return true;
    });
  });

  // The path is one on the Windows machine, so a file of that name on this one is another file
  test('desktop: a Windows certificate path is sent as its text, though the brand holds a file there', () => {
    const { brand, targetDir, env } = tmpDesktopBrand({ brandEnv: 'WIN_EV_TOKEN_PATH="certs/ev.pfx"\n' });
    jetpack.write(path.join(brand, 'certs', 'ev.pfx'), 'pfx-bytes');

    assert.deepStrictEqual(sentDesktopSecrets({ targetDir, env }), { WIN_EV_TOKEN_PATH: 'certs/ev.pfx' });
  });

  test('desktop: a thumbprint and paths of the Windows machine are sent as written, and refused for no missing file', () => {
    for (const certificate of ['a'.repeat(40), 'C:\\certs\\ev.pfx']) {
      const values = { WIN_EV_TOKEN_PATH: certificate, SIGNTOOL_PATH: 'C:\\sdk\\signtool.exe' };
      const brandEnv = Object.entries(values).map(([key, value]) => `${key}="${value}"\n`).join('');

      assert.deepStrictEqual(sentDesktopSecrets(tmpDesktopBrand({ brandEnv })), values);
    }
  });

  test('desktop: both Windows signing keys come from the company\'s .env, and a brand\'s own line wins', () => {
    const companyEnv = `WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"\nWIN_CSC_KEY_PASSWORD="company-pin"\n`;

    assert.deepStrictEqual(sentDesktopSecrets(tmpDesktopBrand({ companyEnv })), {
      WIN_EV_TOKEN_PATH: 'a'.repeat(40),
      WIN_CSC_KEY_PASSWORD: 'company-pin',
    });
    assert.deepStrictEqual(sentDesktopSecrets(tmpDesktopBrand({ companyEnv, brandEnv: 'WIN_CSC_KEY_PASSWORD="brand-pin"\n' })), {
      WIN_EV_TOKEN_PATH: 'a'.repeat(40),
      WIN_CSC_KEY_PASSWORD: 'brand-pin',
    });
  });

  test('desktop: a refused send names the company\'s .env too, for a missing key every brand of it shares', () => {
    const { brand, targetDir, env } = tmpDesktopBrand({});
    const file = path.join(brand, 'config', 'omega.json5');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('desktop: {}', "desktop: { type: 'desktop' }"));

    assert.throws(() => publishTargetSecrets({ targetDir, target: 'desktop', logger: quiet, env, execFn: noExec }), (error) => {
      for (const key of ['WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD']) {
        assert.match(error.message, new RegExp(`${key} .*: set it in the \\.env of the brand or its company, then re-run\\.`));
      }
      return true;
    });
  });

  test('seams: backend brings the service-account key as an extra secret, from the brand chain', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'backend',
      // The unconditional backend requirements, so the refusal guard has nothing
      // to say and the EXTRA is what this case is about.
      brandEnv: 'GH_TOKEN=ghp_fixture\nOMEGA_ADMIN_KEY=admin\nOMEGA_WEBHOOK_KEY=hook\nOMEGA_NAMESPACE=ns\nUNSUBSCRIBE_HMAC_KEY=hmac\n',
      owner: 'acme',
    });
    const gh = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    fs.mkdirSync(path.join(brand, '.omega', 'secrets'), { recursive: true });
    fs.writeFileSync(path.join(brand, '.omega', 'secrets', 'service-account.json'), '{"type":"service_account"}');

    const result = publishTargetSecrets({
      targetDir,
      target: 'backend',
      logger: quiet,
      env: ownEnv(CI_FLAGS),
      execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
    });

    assert.ok(result.published.includes('OMEGA_SERVICE_ACCOUNT_JSON'));
    const sent = new Map(gh.slice(2).map((call) => [call.args[2], call.input]));
    assert.strictEqual(sent.get('OMEGA_SERVICE_ACCOUNT_JSON'), '{"type":"service_account"}');
  });

  test('seams: web and the extension bring none, so a value travels verbatim', () => {
    for (const target of ['web', 'extension']) {
      const { brand, targetDir } = tmpBrand({
        target,
        brandEnv: target === 'web' ? 'OMEGA_LICENSE_KEY=omg_live_fixture\n' : 'CHROME_CLIENT_ID=client-id\n',
        owner: 'acme',
      });
      const gh = [];

      withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
      publishTargetSecrets({
        targetDir,
        target,
        logger: quiet,
        env: ownEnv(CI_FLAGS),
        execFn: (file, args, options) => { gh.push({ args, input: (options || {}).input }); return ''; },
      });

      const sent = new Map(gh.slice(2).map((call) => [call.args[2], call.input]));
      assert.strictEqual(sent.get(target === 'web' ? 'OMEGA_LICENSE_KEY' : 'CHROME_CLIENT_ID'), target === 'web' ? 'omg_live_fixture' : 'client-id');
    }
  });

  test('backend: the push key its app needs goes out as one value made from the company\'s file, and every line shows the file and never the key', () => {
    const { key } = mintPushKey();
    const { companyDir, targetDirOf, env } = tmpPushBrand([{ bundleId: 'com.acme.phone', push: ['sandbox'] }], {
      companyEnv: { APPLE_PUSH_KEY_ID_SANDBOX: PUSH_KEY_ID },
      companyFiles: { [PUSH_KEY_FILE]: key },
    });
    const sent = {};
    const lines = [];
    const say = (line) => lines.push(String(line));
    const publish = (options) => publishTargetSecrets({
      targetDir: targetDirOf('backend'),
      target: 'backend',
      logger: { log: say, warn: say, error: say },
      env,
      execFn: (file, args, { input } = {}) => {
        if (args[0] === 'secret') sent[args[2]] = input;
        return '';
      },
      ...options,
    });

    assert.deepStrictEqual(pushNames(publish({ dryRun: true }).planned), ['APPLE_PUSH_KEY_SANDBOX']);
    assert.deepStrictEqual(sent, {});

    publish();
    assert.deepStrictEqual(pushNames(Object.keys(sent)), ['APPLE_PUSH_KEY_SANDBOX']);
    assert.deepStrictEqual(unpackPushKey(sent.APPLE_PUSH_KEY_SANDBOX), { key, keyId: PUSH_KEY_ID, teamId: 'TEAMTEST12' });

    const said = lines.join('\n');
    assert.ok(said.includes(path.join(companyDir, PUSH_KEY_FILE)), said);
    assert.deepStrictEqual([key, sent.APPLE_PUSH_KEY_SANDBOX].flatMap((secret) => shownPieces(said, secret)), []);
  });

  test('backend: an app it sends to with no push key stops the send and the dry run, naming each place looked in and the step that makes one', () => {
    for (const brandEnv of [{}, { APPLE_PUSH_KEY_ID_SANDBOX: PUSH_KEY_ID }]) {
      const { brand, companyDir, targetDirOf, env } = tmpPushBrand([{ bundleId: 'com.acme.phone', push: ['sandbox'] }], { brandEnv });
      const places = [brand, companyDir].map((root) => path.join(root, path.dirname(PUSH_KEY_FILE)));

      for (const dryRun of [false, true]) {
        assert.throws(() => publishTargetSecrets({ targetDir: targetDirOf('backend'), target: 'backend', logger: quiet, env, dryRun, execFn: noExec }), (error) => {
          const line = error.message.split('\n').find((text) => text.includes('APPLE_PUSH_KEY_SANDBOX')) || error.message;
          for (const word of ['certificates.providers.apple.apps', ...places, 'omega manage --service certificates']) {
            assert.ok(line.includes(word), `${word}: ${error.message}`);
          }
          return true;
        });
      }
    }
  });

  test('backend: text typed where a push key goes that is none stops the send by the key\'s name, and no line or error shows any part of it', () => {
    const said = [];
    const say = (line) => said.push(String(line));

    for (const pasted of PASTED_SECRETS) {
      const { targetDirOf, env } = tmpPushBrand([{ bundleId: 'com.acme.phone', push: ['sandbox'] }], { brandEnv: { APPLE_PUSH_KEY_SANDBOX: pasted } });

      assert.throws(() => publishTargetSecrets({ targetDir: targetDirOf('backend'), target: 'backend', logger: { log: say, warn: say, error: say }, env, execFn: noExec }), (error) => {
        say(error.message);
        assert.ok(error.message.includes('APPLE_PUSH_KEY_SANDBOX'), 'the refusal names the key');
        return true;
      });
    }

    assert.deepStrictEqual(PASTED_SECRETS.flatMap((pasted) => shownPieces(said.join('\n'), pasted)), []);
  });

  test('a brand that holds both push keys sends them with its backend, and neither they nor their ids with its website, its desktop app or its extension', () => {
    const { targetDirOf, env } = tmpPushBrand([{ bundleId: 'com.acme.phone', push: ['sandbox', 'production'], pushFrom: ['backend', 'desktop'] }], {
      brandEnv: { APPLE_PUSH_KEY_ID_SANDBOX: PUSH_KEY_ID, APPLE_PUSH_KEY_ID_PRODUCTION: 'PRODKEY123' },
      brandFiles: { [PUSH_KEY_FILE]: mintPushKey().key, [PUSH_KEY_FILE.replace(PUSH_KEY_ID, 'PRODKEY123')]: mintPushKey().key },
    });
    const collected = (target) => pushNames(Object.keys(collectTargetSecrets({ targetDir: targetDirOf(target), target, env })));

    assert.deepStrictEqual(collected('backend'), ['APPLE_PUSH_KEY_PRODUCTION', 'APPLE_PUSH_KEY_SANDBOX']);
    assert.deepStrictEqual(['web', 'desktop', 'extension'].map(collected), [[], [], []]);
  });

  // A key typed in the company's `.env` would else reach every backend of the company
  test('backend: a push key typed in the company\'s .env is not sent for a brand whose backend sends to no app', () => {
    const { targetDirOf, env } = tmpPushBrand([{ bundleId: 'com.acme.phone', push: ['sandbox'], pushFrom: ['desktop'] }], {
      companyEnv: { APPLE_PUSH_KEY_SANDBOX: 'typed-by-hand', OPENAI_API_KEY: 'shared' },
    });
    const secrets = collectTargetSecrets({ targetDir: targetDirOf('backend'), target: 'backend', env });

    assert.strictEqual(secrets.OPENAI_API_KEY, 'shared', 'the company\'s other keys reach it');
    assert.deepStrictEqual(pushNames(Object.keys(secrets)), []);
  });

  // ─── --dry-run ───────────────────────────────────────────────────────
  test('dry run: the key NAMES print and nothing reaches gh', () => {
    const { brand, targetDir } = tmpBrand({
      target: 'extension',
      brandEnv: 'CHROME_CLIENT_ID=client-id\nCHROME_CLIENT_SECRET=client-secret\n',
      owner: 'acme',
    });
    const lines = [];

    withOrigin(brand, 'git@github.com:acme/my-brand-omega.git');
    const result = publishTargetSecrets({
      targetDir,
      target: 'extension',
      logger: { log: (line) => lines.push(line), warn: (line) => lines.push(line), error: (line) => lines.push(line) },
      env: ownEnv(CI_FLAGS),
      dryRun: true,
      // The guards run under a dry run too, so the checkout has to be
      // the brand's own for a plan to be printed at all.
      execFn: noExec,
    });

    assert.deepStrictEqual(result.planned.sort(), ['CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET']);
    const plan = lines.find((line) => line.includes('⊘ Dry run: would publish 2 secret(s) for extension: '));
    assert.ok(plan, `no plan was printed\n${lines.join('\n')}`);
    for (const key of result.planned) assert.ok(plan.includes(key), `the plan names ${key}`);
    assert.ok(!lines.some((line) => line.includes('client-secret')), 'and never a value');
  });

  test('dry run: a refusal still THROWS, because a plan that cannot be made is loud', () => {
    const { brand, targetDir } = tmpBrand({ target: 'desktop', brandEnv: 'CSC_KEY_PASSWORD=pw\n', owner: 'acme' });

    // The brand DECLARES Apple signing, so the mac set is required, and no
    // signing tree can value it.
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), [
      '{',
      "  brand: { id: 'my-brand', name: 'My Brand', url: 'https://my.brand' },",
      "  repo: { owner: 'acme' },",
      '  certificates: { providers: { apple: { teamId: "TEAMTEST12" } } },',
      '  targets: { desktop: {} },',
      '}',
    ].join('\n'));

    assert.throws(() => publishTargetSecrets({ targetDir, target: 'desktop', logger: quiet, env: ownEnv(CI_FLAGS), dryRun: true, execFn: noExec }), (error) => {
        assert.match(error.message, /Nothing was published/);
        assert.match(error.message, /CSC_LINK/);
        assert.match(error.message, /omega manage --service certificates/, 'and the fix names the walk that produces the file');
        return true;
      });
  });

  // the values compose for PRODUCTION(the run that reads them is a
  // release build), so the RULES have to be read for production too. Judged
  // against the ambient overlay instead, a developer machine's
  // `config/omega.development.json5` decided whether the publish refused.
  test('refusals are judged against the PRODUCTION config, never this shell\'s overlay', () => {
    const { brand, targetDir } = tmpBrand({ target: 'desktop', brandEnv: 'CSC_KEY_PASSWORD=pw\n', owner: 'acme' });

    // The brand DECLARES Apple signing, so the mac set is required and no
    // signing tree can value it.
    fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), [
      '{',
      "  brand: { id: 'my-brand', name: 'My Brand', url: 'https://my.brand' },",
      "  repo: { owner: 'acme' },",
      '  certificates: { providers: { apple: { teamId: "TEAMTEST12" } } },',
      '  targets: { desktop: {} },',
      '}',
    ].join('\n'));

    // ... and switches it off for DEVELOPMENT, where nothing is ever signed.
    fs.writeFileSync(path.join(brand, 'config', 'omega.development.json5'), [
      '{',
      '  certificates: { providers: { apple: false } },',
      '}',
    ].join('\n'));

    const env = { ...ownEnv([...CI_FLAGS, 'OMEGA_ENVIRONMENT']), ENVIRONMENT: 'development' };
    assert.throws(() => publishTargetSecrets({ targetDir, target: 'desktop', logger: quiet, env, dryRun: true, execFn: noExec }), (error) => {
        assert.match(error.message, /Nothing was published/);
        assert.match(error.message, /CSC_LINK/, 'the production declaration is what the publish owes');
        return true;
      });
  });

  // a dry run is the REAL preview, refusals included: the guards above the
  // send are reads, so a plan that names keys the real run would never publish is
  // a promise the deploy cannot keep.
  test('dry run: a guard that would SKIP or REFUSE the publish does the same to the plan', () => {
    const mismatched = tmpBrand({ target: 'extension', brandEnv: 'CHROME_CLIENT_ID=client-id\n', owner: 'acme' });
    const silent = tmpBrand({ target: 'extension', brandEnv: 'CHROME_CLIENT_ID=client-id\n' });
    const lines = [];
    const logger = { log: (line) => lines.push(line), warn: (line) => lines.push(line), error: (line) => lines.push(line) };
    withOrigin(mismatched.brand, 'git@github.com:stranger/other.git');

    // A drifted origin refuses the plan exactly as it refuses the send
    assert.throws(() => publishTargetSecrets({
        targetDir: mismatched.targetDir,
        target: 'extension',
        logger,
        env: ownEnv(CI_FLAGS),
        dryRun: true,
        execFn: noExec,
      }), { message: /^origin is stranger\/other but config derives acme\/my-brand-omega: / }, 'the preview carries the refusal, naming the checkout it is standing in');
    assert.ok(!lines.some((line) => line.includes('Dry run: would')), 'no plan is printed for a publish that would not happen');

    // A brand naming no repo at all skips the same way under a dry run
    lines.length = 0;
    const undeclared = publishTargetSecrets({
      targetDir: silent.targetDir,
      target: 'extension',
      logger,
      env: ownEnv(CI_FLAGS),
      dryRun: true,
      execFn: noExec,
    });

    assert.deepStrictEqual(undeclared, { skipped: 'no-declared-repo' });
    assert.ok(!lines.some((line) => line.includes('Dry run: would')));
  });
});
