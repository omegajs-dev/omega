/**
 * Loader tests for @omega.js/config — file discovery (standalone + standalone
 * backend + brand monorepo), the five-layer resolution chain, targets
 * semantics, and the raw-file hard fails (secrets, legacy targets array).
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { loadConfig, composeTargetConfig, brandBundleId, hasOmegaConfig, resolveConfigPath, getEnabledTargets, findBrandRoot, resolveBrandRoot, overlayPath, COMPANY_RESOLVED_FILE } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');
const { TARGETS } = require('../../src/schema.js');
const { SERVICE_SWITCHES } = require('../../src/env-when.js');

const unknownTarget = (word) => `Unknown target "${word}": must be one of [${TARGETS.join(', ')}]`;

// ─── Brand-monorepo hierarchy ───

// One probe key set at every layer proves the full chain order; sibling keys
// prove each layer actually contributes (nothing is dropped, only overridden).
const BRAND_MONOREPO = {
  'config/omega.json5': `{
    brand: { id: 'acme', name: 'Acme' },
    monitoring: { providers: { sentry: { dsn: 'https://brand-shared.example.com' } } },
    probe: { value: 'brand-shared', fromBrandShared: true },
    targets: {
      backend: { type: 'backend', probe: { value: 'brand-target', fromBrandTarget: true }, repo: { owner: 'acme-org' } },
      web: { type: 'web' },
    },
  }`,
  'targets/backend/config/omega.json5': `{
    probe: { value: 'local-shared', fromLocalShared: true },
    targets: {
      backend: { type: 'backend',
        probe: { value: 'local-target', fromLocalTarget: true },
        monitoring: { providers: { sentry: { dsn: 'https://backend-override.example.com' } } },
      },
    },
  }`,
};

// ─── composeTargetConfig (the deploy upload boundary) ───

// Brand + local fixture exercising every interleave position, INCLUDING the
// corner a naive whole-file merge gets wrong: `corner` is set by brand
// TARGET and LOCAL SHARED — the local-shared value wins (it merges later), and a
// raw merged targets map would re-apply the brand-target value above it.
const COMPOSE_TREE = {
  'config/omega.json5': `{
    brand: { id: 'acme', name: 'Acme Corp', url: 'https://acme.test' },
    shade: 'brand-shared',
    corner: 'from-brand-shared',
    targets: {
      backend: { type: 'backend', flavor: 'from-brand-target', corner: 'from-brand-target' },
      web: { type: 'web' },
    },
  }`,
  'targets/backend/config/omega.json5': `{
    corner: 'from-local-shared',
    targets: { backend: { type: 'backend', flavor: 'from-local-target' } },
  }`,
};

const COMPOSE_DEFAULTS = {
  brand: { id: 'my-app', name: 'My Brand' },
  corner: 'from-defaults',
  defaultOnly: true,
};

// ─── The Pages brand: no domain of its own ───

// A brand whose web target is served from GitHub Pages under its owner. The
// address is the literal GitHub serves, never recomputed from owner and id.
const PAGES_ADDRESS = 'https://dreamr-design.github.io/dreamr-web';

function pagesBrand(targets) {
  return `{
    brand: { id: 'dreamr', name: 'Dreamr' },
    repo: { owner: 'dreamr-design' },
    targets: ${targets},
  }`;
}

// ─── The company layer ───

// A PARENT brand carrying a company/ tree, and a brand that names it with one
// typed key: the company file is the layer between framework defaults and the
// brand file, and where the parent lives on this machine is the registry's
// answer, never a stamp.
function makeCompanyFixture(name, extra) {
  const workspace = writeTree(Object.assign({
    'parent/config/omega.json5': `{
      brand: { id: 'acme-co', name: 'Acme Inc', url: 'https://acme-co.test' },
      company: { id: 'self' },
    }`,
    'parent/company/config/omega.json5': `{
      monitoring: { providers: { sentry: { org: 'acme-co', dsn: 'https://company.example.com' } } },
      probe: { value: 'company-shared', fromCompanyShared: true },
      targets: { backend: { type: 'backend', probe: { value: 'company-target', fromCompanyTarget: true } } },
    }`,
    'brands/acme/config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      company: { id: 'acme-co' },
      probe: { value: 'brand-shared', fromBrandShared: true },
      targets: { backend: { type: 'backend' }, web: { type: 'web' } },
    }`,
    'brands/acme/targets/backend/package.json': `{ "name": "acme-backend" }`,
  }, extra), `omega-config-${name}-`);

  const parentRoot = path.join(workspace, 'parent');
  const companyRoot = path.join(parentRoot, 'company');
  const brandRoot = path.join(workspace, 'brands', 'acme');
  // The fixture's own machine home, and the parent's line ownHome records there.
  const home = path.join(workspace, 'home');
  const parent = { id: 'acme-co', root: parentRoot, name: 'Acme Inc', url: 'https://acme-co.test' };

  return { workspace, parentRoot, companyRoot, brandRoot, home, parent };
}

// A company file giving the extension target its store publisher, and a brand
// under it declaring a website alone: <files> replaces either, or adds layers.
const COMPANY_PUBLISHER = `listings: { chrome: { publisher: 'pub-company' } }`;

function companyTargetFixture(name, files) {
  return makeCompanyFixture(name, Object.assign({
    'parent/company/config/omega.json5': `{ targets: { extension: { ${COMPANY_PUBLISHER} } } }`,
    'brands/acme/config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      company: { id: 'acme-co' },
      targets: { web: { type: 'web' } },
    }`,
    'brands/acme/targets/web/package.json': '{}',
  }, files));
}

// Every layer is TWO files: its omega.json5 and the omega.<environment>.json5
// beside it, the config mirror of the .env / .env.<environment> pair.
// The overlay holds only the overrides, wins over its OWN base, and still
// loses to the layer above.

// The vars that name a RUNNING environment the way a run states it: <environment>
// in one of the names envEnvironment() reads, the others cleared.
const runningAs = (environment) => ({ OMEGA_ENVIRONMENT: undefined, FUNCTIONS_EMULATOR: undefined, TERM_PROGRAM: undefined, ENVIRONMENT: environment });

// ─── The seo sidecar: config/seo.json5 is its layer's `seo` section ───

const UNDECLARED = 'is not a key the schema declares. Remove it, or if it is a legacy key run `npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)';

const SIDECAR_BASE = `{ brand: { id: 'acme', name: 'Acme' }, targets: { web: { type: 'web' } } }`;

describe('load', () => {
  // ─── Discovery ───
  test('standalone project: config/omega.json5, JSON5 syntax (comments, trailing commas, unquoted keys)', () => {
    const root = writeTree({
      'config/omega.json5': `{
      // JSON5 — strict JSON.parse would fail here
      brand: { id: 'acme', name: 'Acme' },
      targets: { desktop: { type: 'desktop', startup: { mode: 'hidden' } }, },
    }`,
    }, 'omega-config-standalone-');

    assert.strictEqual(hasOmegaConfig(root), true);

    const { config, errors, enabled, files } = loadConfig(root, 'desktop');
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(enabled, true);
    assert.strictEqual(config.brand.name, 'Acme');
    assert.strictEqual(config.startup.mode, 'hidden');
    assert.strictEqual(files.local, path.join(root, 'config', 'omega.json5'));
    assert.strictEqual(files.brand, null);
  });

  test('backend target dir: a STAGED functions/config is never the local layer; the functions dir itself still resolves it (runtime view)', () => {
    // src/dist pillar: functions/config/omega.json5 is compose OUTPUT. From the
    // TARGET ROOT it must not resolve (a stale stage would shadow brand edits);
    // from the FUNCTIONS dir (the deployed runtime's cwd/projectDir) it is that
    // dir's own config/omega.json5 and resolves exactly like production.
    const root = writeTree({
      'functions/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme Backend' }, targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-backend-standalone-');

    assert.strictEqual(resolveConfigPath(root), null);
    assert.strictEqual(hasOmegaConfig(root), false);
    assert.strictEqual(resolveConfigPath(path.join(root, 'functions')), path.join(root, 'functions', 'config', 'omega.json5'));
    assert.strictEqual(loadConfig(path.join(root, 'functions'), 'backend').enabled, true);

    // The authored standalone home is the target root — it wins the target-root view
    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{ brand: { id: 'acme', name: 'Root Wins' }, targets: { backend: { type: 'backend' } } }`);
    assert.strictEqual(resolveConfigPath(root), path.join(root, 'config', 'omega.json5'));
  });

  test('missing config: hasOmegaConfig false (dual-read probe), loadConfig throws', () => {
    const root = writeTree({ 'package.json': '{}' }, 'omega-config-empty-');

    assert.strictEqual(hasOmegaConfig(root), false);
    assert.throws(() => loadConfig(root, 'web'), { message: /No omega\.json5 found/ });
  });

  test('unknown target argument throws before any file is read', () => {
    // An empty dir: a file read first would throw "No omega.json5 found" instead.
    const root = mkTmp('omega-config-bad-target-');

    assert.throws(() => loadConfig(root, 'website'), { message: unknownTarget('website') });
  });

  test('unparseable file throws with the file path in the message', () => {
    const root = writeTree({ 'config/omega.json5': `{ brand: {` }, 'omega-config-broken-');

    assert.throws(() => loadConfig(root, 'web'), { message: /Failed to parse .*omega\.json5/ });
  });

  test('five-layer chain: defaults < brand shared < brand target < local shared < local target', () => {
    const root = writeTree(BRAND_MONOREPO, 'omega-config-brand-monorepo-');

    const targetDir = path.join(root, 'targets', 'backend');
    const defaults = { probe: { value: 'defaults', fromDefaults: true }, theme: { id: 'classy' } };
    const { config, errors, enabled, files } = loadConfig(targetDir, 'backend', { defaults });

    // `probe` is a merge tracer, undeclared on purpose: the strict schema names only it
    assert.deepStrictEqual(errors.filter((error) => !error.startsWith('config.probe.')), []);
    assert.strictEqual(enabled, true);
    assert.strictEqual(files.brand, path.join(root, 'config', 'omega.json5'));

    // Precedence: the last layer that sets probe.value wins
    assert.strictEqual(config.probe.value, 'local-target');
    // ...but every layer's unique keys survive the merge
    assert.strictEqual(config.probe.fromDefaults, true);
    assert.strictEqual(config.probe.fromBrandShared, true);
    assert.strictEqual(config.probe.fromBrandTarget, true);
    assert.strictEqual(config.probe.fromLocalShared, true);
    assert.strictEqual(config.theme.id, 'classy');

    // Brand identity flows down; target-section keys land at the top level
    assert.strictEqual(config.brand.id, 'acme');
    assert.strictEqual(config.repo.owner, 'acme-org');
  });

  test('any shared key inside a target entry overrides the shared value for that surface', () => {
    const root = writeTree(BRAND_MONOREPO, 'omega-config-target-override-');

    const targetDir = path.join(root, 'targets', 'backend');
    assert.strictEqual(loadConfig(targetDir, 'backend').config.monitoring.providers.sentry.dsn, 'https://backend-override.example.com');

    // A different target (or the brand root itself) still sees the shared value
    assert.strictEqual(loadConfig(root, 'web').config.monitoring.providers.sentry.dsn, 'https://brand-shared.example.com');
  });

  test('the six manager-level sections resolve shared, and a targets.backend block still overrides them', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      directory: { enabled: true },
      repo: { owner: 'acme-org' },
      reviews: { enabled: true, sites: ['trustpilot.com'] },
      marketing: { campaigns: { enabled: true, providers: { sendgrid: { listId: 'lst_shared' } } } },
      blog: { enabled: false },
      dataRequest: { queries: [] },
      targets: {
        web: { type: 'web' },
        backend: { type: 'backend', directory: { enabled: false }, marketing: { campaigns: { providers: { sendgrid: { listId: 'lst_backend' } } } } },
      },
    }`,
    }, 'omega-config-manager-sections-shared-');

    // The manager reads the brand config UNFOLDED (no target), so the shared level is its home
    const brandView = loadConfig(root);
    assert.deepStrictEqual(brandView.errors, []);
    assert.strictEqual(brandView.config.directory.enabled, true);
    assert.strictEqual(brandView.config.marketing.campaigns.providers.sendgrid.listId, 'lst_shared');
    assert.strictEqual(brandView.config.reviews.sites[0], 'trustpilot.com');

    // A website-only surface sees the shared values, and they validate there
    const webView = loadConfig(root, 'web');
    assert.deepStrictEqual(webView.errors, []);
    assert.strictEqual(webView.config.directory.enabled, true);
    assert.strictEqual(webView.config.blog.enabled, false);

    // targets.backend stays a valid OVERRIDE via the existing merge chain, with no schema of its own
    const backendView = loadConfig(root, 'backend');
    assert.deepStrictEqual(backendView.errors, []);
    assert.strictEqual(backendView.config.directory.enabled, false);
    assert.strictEqual(backendView.config.marketing.campaigns.providers.sendgrid.listId, 'lst_backend');
    // ...and the shared keys the override did not touch survive it
    assert.strictEqual(backendView.config.marketing.campaigns.enabled, true);
    assert.strictEqual(backendView.config.repo.owner, 'acme-org');
  });

  test('resolved config keeps the merged targets map — enablement survives resolution', (t) => {
    const root = writeTree(BRAND_MONOREPO, 'omega-config-targets-map-');

    const { config, enabled } = loadConfig(path.join(root, 'targets', 'backend'), 'backend');
    assert.deepStrictEqual(getEnabledTargets(config).sort(), ['backend', 'web']);
    assert.strictEqual(enabled, true);

    // A target the brand never listed resolves with enabled: false
    assert.strictEqual(loadConfig(path.join(root, 'targets', 'desktop'), 'desktop').enabled, false);
  });

  test('getEnabledTargets: a `targets` list declares no target, so no position reads as a name', () => {
    assert.deepStrictEqual(getEnabledTargets({ targets: ['web', 'backend'] }), []);
  });

  test('a STANDALONE project is named by its file, not by the type word', () => {
    // The deployed shape: a brand staged its `api` backend, so the upload carries
    // `api: { type: 'backend' }` and no brand root above it. The name has to come
    // back out of the file, or the entry stops being the target layer.
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      targets: {
        api: { type: 'backend', flavor: 'api-target' },
        web: { type: 'web' },
      },
    }`,
    }, 'omega-config-standalone-named-target-');

    const api = loadConfig(root, 'backend');
    // `flavor` is a merge tracer, undeclared on purpose: the strict schema names only it
    assert.deepStrictEqual(api.errors.filter((error) => !error.startsWith('config.flavor ')), []);
    assert.strictEqual(api.name, 'api');
    assert.strictEqual(api.enabled, true);
    assert.strictEqual(api.config.flavor, 'api-target', 'the named entry is still the target layer');
    assert.strictEqual(api.config.url, 'https://api.acme.test', 'and its url derives exactly as it does inside the brand');

    // A type with no declared target at all keeps the type word
    assert.strictEqual(loadConfig(root, 'desktop').name, 'desktop');
    assert.strictEqual(loadConfig(root, 'desktop').enabled, false);

    // Two targets of one type have no single answer, so the type word stands
    const twins = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      targets: { web: { type: 'web' }, community: { type: 'web' } },
    }`,
    }, 'omega-config-standalone-two-of-a-type-');
    assert.strictEqual(loadConfig(twins, 'web').name, 'web');
  });

  test('a target dir whose entry runs a different framework is a loud error', () => {
    const root = writeTree(BRAND_MONOREPO, 'omega-config-targets-type-mismatch-');

    assert.throws(() => loadConfig(path.join(root, 'targets', 'backend'), 'desktop'), { message: /targets\.backend is type backend; this project runs the desktop framework/ });
  });

  test('the target dir NAMES the entry, so a second web target merges its own layer', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      monitoring: { providers: { sentry: { dsn: 'https://brand-shared.example.com' } } },
      targets: {
        web: { type: 'web', flavor: 'primary' },
        admin: {
          type: 'web',
          flavor: 'console',
          brand: { name: 'Acme Admin' },
          monitoring: { providers: { sentry: { dsn: 'https://admin-override.example.com' } } },
        },
        backend: { type: 'backend' },
      },
    }`,
      'targets/web/package.json': '{}',
      'targets/admin/package.json': '{}',
    }, 'omega-config-targets-by-name-');

    const main = loadConfig(path.join(root, 'targets', 'web'), 'web');
    // `flavor` is a merge tracer, undeclared on purpose: the strict schema names only it
    assert.deepStrictEqual(main.errors.filter((error) => !error.startsWith('config.flavor ')), []);
    assert.strictEqual(main.name, 'web');
    assert.strictEqual(main.enabled, true);
    assert.strictEqual(main.config.flavor, 'primary');
    assert.strictEqual(main.config.brand.name, 'Acme');
    assert.strictEqual(main.config.url, undefined, 'a target named for its type derives nothing: brand.url IS its url');

    const admin = loadConfig(path.join(root, 'targets', 'admin'), 'web');
    assert.strictEqual(admin.name, 'admin');
    assert.strictEqual(admin.enabled, true);
    assert.strictEqual(admin.config.flavor, 'console', 'the NAMED entry is the target layer');
    assert.strictEqual(admin.config.brand.name, 'Acme Admin', 'a shared key inside the entry overrides brand shared for that target');
    assert.strictEqual(admin.config.brand.url, 'https://acme.test', 'sibling shared keys survive the merge');
    assert.strictEqual(admin.config.monitoring.providers.sentry.dsn, 'https://admin-override.example.com');
    assert.strictEqual(admin.config.url, 'https://admin.acme.test', 'the name IS the subdomain');

    // The TARGET_SUBDIR views of the same target resolve the same name
    for (const subdir of ['functions', 'dist']) {
      const staged = loadConfig(path.join(root, 'targets', 'admin', subdir), 'web');
      assert.strictEqual(staged.name, 'admin', `${subdir}/ resolves its target dir's name`);
      assert.strictEqual(staged.config.flavor, 'console');
    }

    // A standalone project is named by the framework it runs
    const solo = writeTree({
      'config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { web: { type: 'web', flavor: 'only' } } }`,
    }, 'omega-config-targets-by-name-solo-');
    assert.strictEqual(loadConfig(solo, 'web').name, 'web');
    assert.strictEqual(loadConfig(solo, 'web').config.flavor, 'only');
  });

  test('an unset brand.url on a Pages-hosted web target resolves to its Pages address, from the target and brand-wide', () => {
    const root = writeTree({
      'config/omega.json5': pagesBrand(`{ web: { type: 'web' } }`),
      'targets/web/package.json': '{}',
    }, 'omega-config-pages-brand-');

    const web = loadConfig(path.join(root, 'targets', 'web'), 'web');
    assert.deepStrictEqual(web.errors, []);
    assert.strictEqual(web.config.brand.url, PAGES_ADDRESS);
    assert.strictEqual(web.config.url, undefined, 'the target named for its type still takes brand.url as its own');
    assert.strictEqual(loadConfig(root).config.brand.url, PAGES_ADDRESS, 'a brand-wide load resolves the same address');
  });

  test('a local layer nulling brand.url switches the declared domain off, and the Pages address fills it', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'dreamr', name: 'Dreamr', url: 'https://acme.test' },
      repo: { owner: 'dreamr-design' },
      targets: { web: { type: 'web' } },
    }`,
      'targets/web/config/omega.json5': `{ brand: { url: null } }`,
    }, 'omega-config-pages-null-local-');

    assert.strictEqual(loadConfig(path.join(root, 'targets', 'web'), 'web').config.brand.url, PAGES_ADDRESS);
  });

  test('a brand with no web target derives no brand.url', () => {
    const root = writeTree({
      'config/omega.json5': pagesBrand(`{ backend: { type: 'backend' } }`),
      'targets/backend/package.json': '{}',
    }, 'omega-config-pages-no-web-');

    assert.strictEqual(loadConfig(path.join(root, 'targets', 'backend'), 'backend').config.brand.url, undefined);
    assert.strictEqual(loadConfig(root).config.brand.url, undefined);
  });

  test('a web target with no repo.owner leaves brand.url unset, and the load does not throw', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'dreamr', name: 'Dreamr' }, targets: { web: { type: 'web' } } }`,
      'targets/web/package.json': '{}',
    }, 'omega-config-pages-no-owner-');

    assert.strictEqual(loadConfig(path.join(root, 'targets', 'web'), 'web').config.brand.url, undefined);
    assert.strictEqual(loadConfig(root).config.brand.url, undefined);
  });

  test('a second web target on the Pages brand derives its own Pages address, never a github.io subdomain', () => {
    const root = writeTree({
      'config/omega.json5': pagesBrand(`{ web: { type: 'web' }, admin: { type: 'web' } }`),
      'targets/web/package.json': '{}',
      'targets/admin/package.json': '{}',
    }, 'omega-config-pages-second-web-');

    const admin = loadConfig(path.join(root, 'targets', 'admin'), 'web');
    assert.strictEqual(admin.config.url, 'https://dreamr-design.github.io/dreamr-admin');
    assert.strictEqual(admin.config.brand.url, PAGES_ADDRESS, 'the filled value is the brand layer, so it is the main site');
  });

  test('a brand on its own domain resolves every url from that domain, a repo owner notwithstanding', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'dreamr', name: 'Dreamr', url: 'https://acme.test' },
      repo: { owner: 'dreamr-design' },
      targets: { web: { type: 'web' }, admin: { type: 'web' } },
    }`,
      'targets/web/package.json': '{}',
      'targets/admin/package.json': '{}',
    }, 'omega-config-pages-own-domain-');

    const web =loadConfig(path.join(root, 'targets', 'web'), 'web');
    assert.strictEqual(web.config.brand.url, 'https://acme.test');
    assert.strictEqual(web.config.url, undefined);

    const admin = loadConfig(path.join(root, 'targets', 'admin'), 'web');
    assert.strictEqual(admin.config.brand.url, 'https://acme.test');
    assert.strictEqual(admin.config.url, 'https://admin.acme.test');
    assert.strictEqual(loadConfig(root).config.brand.url, 'https://acme.test');
  });

  test('no target: whole files merge (targets map included) — the disperse shape; enabled is null', (t) => {
    const root = writeTree(BRAND_MONOREPO, 'omega-config-no-target-');

    const { config, enabled } = loadConfig(path.join(root, 'targets', 'backend'));
    assert.strictEqual(enabled, null);
    assert.strictEqual(config.probe.value, 'local-shared');
    assert.strictEqual(config.targets.backend.probe.value, 'local-target');
    assert.strictEqual(config.targets.backend.repo.owner, 'acme-org');
    assert.deepStrictEqual(config.targets.web, { type: 'web' });
  });

  test('backend runtime cwd (the functions/ dir) still walks up to the brand config', () => {
    // @omega.js/backend's Manager boots with cwd = {brand}/targets/backend/functions — the target
    // root is one up, and the brand layer must still resolve from there. Under
    // the src/dist pillar the target's AUTHORED file lives at the target root; the
    // functions dir carries the STAGED compose (written by omega build).
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      cloud: { provider: 'firebase', config: { projectId: 'acme-prod' } },
      targets: { backend: { type: 'backend' } },
    }`,
      'targets/backend/config/omega.json5': `{
      targets: { backend: { type: 'backend', repo: { owner: 'acme-org' } } },
    }`,
    }, 'omega-config-functions-cwd-');

    const targetRoot = path.join(root, 'targets', 'backend');
    const functionsDir = path.join(targetRoot, 'functions');

    // Local emulator view BEFORE any stage: the walk-up alone serves everything
    const fromFunctions = loadConfig(functionsDir, 'backend');
    assert.strictEqual(fromFunctions.files.brand, path.join(root, 'config', 'omega.json5'));
    assert.strictEqual(fromFunctions.config.cloud.config.projectId, 'acme-prod');
    assert.strictEqual(fromFunctions.config.repo.owner, 'acme-org');
    assert.strictEqual(fromFunctions.enabled, true);

    // Same resolution from the target root — both entry points agree
    const fromTargetRoot = loadConfig(targetRoot, 'backend');
    assert.deepStrictEqual(fromTargetRoot.config, fromFunctions.config);

    // AFTER a stage (composed file in functions/config), the functions view
    // resolves the staged file as its own local layer and STILL agrees
    const { config: composed } = composeTargetConfig(targetRoot, 'backend');
    fs.mkdirSync(path.join(functionsDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(functionsDir, 'config', 'omega.json5'), JSON.stringify(composed, null, 2));
    const staged = loadConfig(functionsDir, 'backend');
    assert.strictEqual(staged.config.repo.owner, 'acme-org');
    assert.strictEqual(staged.config.cloud.config.projectId, 'acme-prod');
    // ...while the target-root view IGNORES the staged file (never a local layer)
    assert.strictEqual(loadConfig(targetRoot, 'backend').files.local, path.join(targetRoot, 'config', 'omega.json5'));
  });

  test('a targets/ dir without a brand-level config is standalone — no walk-up', (t) => {
    const root = writeTree({
      'targets/backend/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-no-brand-config-');

    const { files } = loadConfig(path.join(root, 'targets', 'backend'), 'backend');
    assert.strictEqual(files.brand, null);
  });

  // ─── Raw-file hard fails ───
  test('secrets throw even in a NON-requested target section', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      targets: { backend: { type: 'backend' }, desktop: { type: 'desktop', updater: { signingSecret: 'x' } } },
    }`,
    }, 'omega-config-secret-other-target-');

    assert.throws(() => loadConfig(root, 'backend'), { message: /Secret-shaped keys in .*omega\.json5 .* targets\.desktop\.updater\.signingSecret/ });
  });

  test('secrets in the brand file throw when loading a target', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, stripeSecret: 'x' }`,
      'targets/web/config/omega.json5': `{ targets: { web: { type: 'web' } } }`,
    }, 'omega-config-secret-brand-');

    assert.throws(() => loadConfig(path.join(root, 'targets', 'web'), 'web'), { message: /stripeSecret/ });
  });

  test('a feature or a target named __proto__ throws naming the brand file and the path', () => {
    for (const [section, at] of [
      [`features: { __proto__: { a: 1 }, b: 2 }`, 'features.__proto__'],
      [`targets: { web: { type: 'web' }, __proto__: { type: 'web' } }`, 'targets.__proto__'],
    ]) {
      const root = writeTree({
        'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, ${section} }`,
      }, 'omega-config-proto-');
      const file = path.join(root, 'config', 'omega.json5');

      assert.throws(() => loadConfig(root), { message: `\`__proto__\` is not a usable key name in ${file}: ${at}` });
    }
  });

  test('legacy targets ARRAY throws loudly instead of mangling into {0: ...}', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: ['web', 'backend'] }`,
    }, 'omega-config-legacy-targets-');

    assert.throws(() => loadConfig(root, 'web'), { message: /legacy array form is not valid omega\.json5/ });
  });

  // ─── Validation pass-through ───
  test('schema findings come back as errors, never thrown — callers pick their strictness', (t) => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'Not A Slug' }, theme: { appearance: 'neon' } }`,
    }, 'omega-config-soft-errors-');

    const { errors } = loadConfig(root, 'web');
    assert.ok(errors.some((e) => e.includes('config.brand.name is required')));
    assert.ok(errors.some((e) => e.includes('config.brand.id') && e.includes('does not match')));
    assert.ok(errors.some((e) => e.includes('config.theme.appearance')));
  });

  // ─── resolveBrandRoot (the upward SEARCH) ───
  test('resolveBrandRoot: finds the brand root from anywhere in the tree', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' } }`,
      'targets/web/config/omega.json5': `{ targets: { web: { type: 'web' } } }`,
      'targets/web/src/lib/deep.js': `// depth fixture`,
      'targets/api/functions/config/omega.json5': `{ targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-walk-brand-');

    // From the brand root itself
    assert.strictEqual(resolveBrandRoot(root), root);
    // From a target dir (a target of this brand is never itself the root)
    assert.strictEqual(resolveBrandRoot(path.join(root, 'targets', 'web')), root);
    // From deep inside a target
    assert.strictEqual(resolveBrandRoot(path.join(root, 'targets', 'web', 'src', 'lib')), root);
    // From a backend target's functions/ dir (carries config, never a root)
    assert.strictEqual(resolveBrandRoot(path.join(root, 'targets', 'api', 'functions')), root);
  });

  test('resolveBrandRoot: a config-carrying folder under apps/ is its own root', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' } }`,
      'apps/website/config/omega.json5': `{ targets: { web: { type: 'web' } } }`,
    }, 'omega-config-walk-apps-');

    assert.strictEqual(resolveBrandRoot(path.join(root, 'apps', 'website')), path.join(root, 'apps', 'website'));
  });

  test('resolveBrandRoot: a standalone config-carrying project resolves to itself', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { web: { type: 'web' } } }`,
      'src/pages/index.js': `// depth fixture`,
    }, 'omega-config-walk-standalone-');

    assert.strictEqual(resolveBrandRoot(root), root);
    assert.strictEqual(resolveBrandRoot(path.join(root, 'src', 'pages')), root);
  });

  test('resolveBrandRoot: a STAGED dist/ is never a root — its target dir (and the brand above it) is', (t) => {
    // dist/config/omega.json5 is compose OUTPUT, the same shape functions/ has
    // carried since the src/dist pillar. The walk skipped only `functions`, so
    // a resolution from a staged dist/ stopped there and named the build output
    // as the project root.
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' } }`,
      'targets/backend/config/omega.json5': `{ targets: { backend: { type: 'backend' } } }`,
      'targets/backend/dist/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-walk-staged-dist-');

    assert.strictEqual(resolveBrandRoot(path.join(root, 'targets', 'backend', 'dist')), root);

    // Standalone: the project root, never its own staged output
    const standalone = writeTree({
      'config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { backend: { type: 'backend' } } }`,
      'dist/config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-walk-staged-dist-standalone-');

    assert.strictEqual(resolveBrandRoot(path.join(standalone, 'dist')), standalone);
  });

  test('resolveBrandRoot: a brand nested inside a larger workspace targets/ dir still resolves as a brand root (sandbox shape)', () => {
    const workspace = writeTree({
      // No workspace-level config — targets/ here is NOT a brand's targets dir
      'targets/sandbox-brand/config/omega.json5': `{ brand: { id: 'sandbox', name: 'Sandbox' } }`,
      'targets/sandbox-brand/targets/web/config/omega.json5': `{ targets: { web: { type: 'web' } } }`,
    }, 'omega-config-walk-nested-');

    const brandRoot = path.join(workspace, 'targets', 'sandbox-brand');
    assert.strictEqual(resolveBrandRoot(brandRoot), brandRoot);
    assert.strictEqual(resolveBrandRoot(path.join(brandRoot, 'targets', 'web')), brandRoot);
  });

  test('resolveBrandRoot: null when no omega.json5 exists up the tree', () => {
    const root = writeTree({
      'src/anything.js': `// no config anywhere`,
    }, 'omega-config-walk-nothing-');

    assert.strictEqual(resolveBrandRoot(path.join(root, 'src')), null);
  });

  test('resolveBrandRoot: the walk stops at the nearest .git — an unconfigured repo never adopts a config above it', (t) => {
    // The outer dir carries a brand config; the inner repo carries none. An
    // unbounded walk would climb out of the repo and claim the outer brand.
    const outer = writeTree({
      'config/omega.json5': `{ brand: { id: 'outer', name: 'Outer' } }`,
      'repo/.git/HEAD': `ref: refs/heads/main`,
      'repo/src/lib/deep.js': `// depth fixture`,
    }, 'omega-config-walk-git-bound-');

    assert.strictEqual(resolveBrandRoot(path.join(outer, 'repo', 'src', 'lib')), null);
    assert.strictEqual(resolveBrandRoot(path.join(outer, 'repo')), null);

    // The git root itself is still CHECKED before the walk stops — a brand
    // root is normally its own repo.
    fs.mkdirSync(path.join(outer, 'repo', 'config'), { recursive: true });
    fs.writeFileSync(path.join(outer, 'repo', 'config', 'omega.json5'), `{ brand: { id: 'inner', name: 'Inner' } }`);
    assert.strictEqual(resolveBrandRoot(path.join(outer, 'repo', 'src', 'lib')), path.join(outer, 'repo'));
  });

  // ─── findBrandRoot (CLASSIFIES one target dir: its brand, or nothing) ───
  test('findBrandRoot: a brand target, its functions/ and its dist/ answer the brand root', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' } }`,
      'targets/web/config/omega.json5': `{ targets: { web: { type: 'web' } } }`,
      'targets/api/config/omega.json5': `{ targets: { backend: { type: 'backend' } } }`,
      'targets/api/functions/config/omega.json5': `{ targets: { backend: { type: 'backend' } } }`,
      'targets/api/dist/config/omega.json5': `{ targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-classify-brand-');

    assert.strictEqual(findBrandRoot(path.join(root, 'targets', 'web')), root);
    assert.strictEqual(findBrandRoot(path.join(root, 'targets', 'api', 'functions')), root);
    assert.strictEqual(findBrandRoot(path.join(root, 'targets', 'api', 'dist')), root);
  });

  test('findBrandRoot: null from the brand root, a folder deep inside a target, and a lone project', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' } }`,
      'targets/web/config/omega.json5': `{ targets: { web: { type: 'web' } } }`,
      'targets/web/src/lib/deep.js': `// depth fixture`,
    }, 'omega-config-classify-not-target-');
    const solo = writeTree({
      'config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { web: { type: 'web' } } }`,
    }, 'omega-config-classify-lone-');

    assert.strictEqual(findBrandRoot(root), null);
    assert.strictEqual(findBrandRoot(path.join(root, 'targets', 'web', 'src', 'lib')), null);
    assert.strictEqual(findBrandRoot(solo), null);
  });

  test('findBrandRoot: null under a targets/ folder whose parent carries no config/omega.json5', () => {
    const workspace = writeTree({
      'package.json': `{ "name": "workspace", "private": true }`,
      'targets/sandbox-brand/config/omega.json5': `{ brand: { id: 'sandbox', name: 'Sandbox' } }`,
    }, 'omega-config-classify-bare-targets-');

    assert.strictEqual(findBrandRoot(path.join(workspace, 'targets', 'sandbox-brand')), null);
  });

  test('composeTargetConfig: freezes the full interleave into shared, targets go presence-only', () => {
    const brandRoot = writeTree(COMPOSE_TREE, 'omega-config-compose-tree-');
    const targetDir = path.join(brandRoot, 'targets', 'backend');

    const { config, files } = composeTargetConfig(path.join(targetDir, 'functions'), 'backend');

    assert.strictEqual(config.brand.name, 'Acme Corp'); // brand layer crossed the boundary
    assert.strictEqual(config.shade, 'brand-shared');
    assert.strictEqual(config.flavor, 'from-local-target'); // local target beats brand target
    assert.strictEqual(config.corner, 'from-local-shared'); // local SHARED beats brand TARGET (the interleave pin)
    assert.deepStrictEqual(config.targets, { backend: { type: 'backend' }, web: { type: 'web' } }); // presence + the declared type
    assert.strictEqual(config.defaultOnly, undefined); // defaults are NOT baked in
    assert.strictEqual(files.brand, path.join(brandRoot, 'config', 'omega.json5'));
  });

  test('composeTargetConfig: loading the composed file standalone resolves EXACTLY like the local walk-up (the theorem)', () => {
    const brandRoot = writeTree(COMPOSE_TREE, 'omega-config-compose-theorem-');
    const targetDir = path.join(brandRoot, 'targets', 'backend');

    const { config: composed } = composeTargetConfig(targetDir, 'backend');

    // Simulate the upload boundary: the composed file alone in a fresh root
    const uploadRoot = writeTree({
      'config/omega.json5': JSON.stringify(composed, null, 2),
    }, 'omega-config-compose-upload-');

    const local = loadConfig(targetDir, 'backend', { defaults: COMPOSE_DEFAULTS });
    const viaUpload = loadConfig(uploadRoot, 'backend', { defaults: COMPOSE_DEFAULTS });

    // targets is enumeration-only ("settings are never read from it") — the
    // resolved settings and the enabled-target set must match exactly
    const { targets: localTargets, ...localConfig } = local.config;
    const { targets: uploadTargets, ...uploadConfig } = viaUpload.config;
    assert.deepStrictEqual(uploadConfig, localConfig);
    assert.deepStrictEqual(Object.keys(uploadTargets).sort(), Object.keys(localTargets).sort());
    assert.strictEqual(viaUpload.enabled, local.enabled);
    assert.deepStrictEqual(viaUpload.errors, local.errors);
  });

  // The backend sends a push under the identifier the desktop app is signed with
  test('composeTargetConfig: the identifier a target\'s app declares rides the upload beside its type, and nothing else the entry says', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{
        brand: { id: 'acme-app' },
        certificates: { providers: { apple: { bundleIdPrefix: 'com.acme' } } },
        targets: {
          backend: { type: 'backend' },
          app: { type: 'desktop', app: { appId: 'com.acme.oldapp', productName: 'Acme Desk' }, startup: { mode: 'hidden' } },
        },
      }`,
      'targets/backend/package.json': '{}',
    }, 'omega-config-compose-app-id-');

    const { config } = composeTargetConfig(path.join(brandRoot, 'targets', 'backend'), 'backend');

    assert.deepStrictEqual(config.targets, { backend: { type: 'backend' }, app: { type: 'desktop', app: { appId: 'com.acme.oldapp' } } });
    assert.strictEqual(brandBundleId(config), 'com.acme.oldapp');
  });

  test('composeTargetConfig: target dir and its functions/ dir compose identically; no brand layer → self-contained', () => {
    const brandRoot = writeTree(COMPOSE_TREE, 'omega-config-compose-dirs-');
    const targetDir = path.join(brandRoot, 'targets', 'backend');

    assert.deepStrictEqual(composeTargetConfig(targetDir, 'backend').config, composeTargetConfig(path.join(targetDir, 'functions'), 'backend').config);

    // ...and its staged dist/ too. Compose is a BUILD-time op over the AUTHORED
    // layers, so a dist/ that already holds a previous compose must normalize up
    // exactly as functions/ does — reading that output back as the local layer
    // would freeze brand edits behind the last stage.
    const distDir = path.join(targetDir, 'dist');
    fs.mkdirSync(path.join(distDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'config', 'omega.json5'),
      JSON.stringify({ ...composeTargetConfig(targetDir, 'backend').config, shade: 'stale-stage' }, null, 2),
    );

    assert.deepStrictEqual(composeTargetConfig(distDir, 'backend').config, composeTargetConfig(targetDir, 'backend').config);
    assert.strictEqual(composeTargetConfig(distDir, 'backend').files.local, path.join(targetDir, 'config', 'omega.json5'));

    const solo = writeTree({
      'config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { backend: { type: 'backend', flavor: 'solo-target' } } }`,
    }, 'omega-config-compose-solo-');

    const { config, files } = composeTargetConfig(solo, 'backend');
    assert.strictEqual(files.brand, null);
    assert.strictEqual(config.flavor, 'solo-target');
  });

  test('composeTargetConfig: local file OPTIONAL inside a brand monorepo — brand-only compose matches loadConfig (src/dist pillar)', (t) => {
    const brandRoot = writeTree({
      'config/omega.json5': COMPOSE_TREE['config/omega.json5'],
      'targets/backend/src/index.js': `// authored tree only: no local omega.json5, no functions/ yet`,
    }, 'omega-config-compose-no-local-');
    const targetDir = path.join(brandRoot, 'targets', 'backend');

    const { config, files } = composeTargetConfig(targetDir, 'backend');
    assert.strictEqual(files.local, null); // rides the brand file alone
    assert.strictEqual(config.brand.name, 'Acme Corp');
    assert.strictEqual(config.flavor, 'from-brand-target');
    assert.strictEqual(config.corner, 'from-brand-target'); // no local layers left to beat it
    assert.deepStrictEqual(config.targets, { backend: { type: 'backend' }, web: { type: 'web' } }); // presence + the declared type

    // The theorem holds without a local file: composed-alone ≡ local walk-up,
    // and the target dir + its (future staged) functions/ dir agree.
    const uploadRoot = writeTree({
      'config/omega.json5': JSON.stringify(config, null, 2),
    }, 'omega-config-compose-no-local-upload-');
    const local = loadConfig(targetDir, 'backend', { defaults: COMPOSE_DEFAULTS });
    const viaUpload = loadConfig(uploadRoot, 'backend', { defaults: COMPOSE_DEFAULTS });
    const { targets: localTargets, ...localConfig } = local.config;
    const { targets: uploadTargets, ...uploadConfig } = viaUpload.config;
    assert.deepStrictEqual(uploadConfig, localConfig);
    assert.deepStrictEqual(Object.keys(uploadTargets).sort(), Object.keys(localTargets).sort());
    assert.deepStrictEqual(composeTargetConfig(targetDir, 'backend').config, composeTargetConfig(path.join(targetDir, 'functions'), 'backend').config);

    // Still a hard error when NOTHING exists (standalone with no file at all)
    const empty = writeTree({ 'src/index.js': `// nothing` }, 'omega-config-compose-empty-');
    assert.throws(() => composeTargetConfig(empty, 'backend'), { message: /No omega\.json5 found/ });
  });

  test('composeTargetConfig: secrets in either layer hard-fail before any merge', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, apiSecret: 'leaked' }`,
      'targets/backend/config/omega.json5': `{ targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-compose-secrets-');

    assert.throws(() => composeTargetConfig(path.join(brandRoot, 'targets', 'backend'), 'backend'), { message: /Secret-shaped keys/ });
    assert.throws(() => composeTargetConfig(brandRoot, 'nope'), { message: unknownTarget('nope') });
  });

  test('composeTargetConfig: a backend target of the Pages brand uploads the resolved Pages address as brand.url', () => {
    const root = writeTree({
      'config/omega.json5': pagesBrand(`{ web: { type: 'web' }, backend: { type: 'backend' } }`),
      'targets/backend/package.json': '{}',
    }, 'omega-config-compose-pages-');

    const { config } = composeTargetConfig(path.join(root, 'targets', 'backend'), 'backend');
    assert.strictEqual(config.brand.url, PAGES_ADDRESS);
  });

  test('hasOmegaConfig is brand-aware: a target with NO local-layer file counts when the brand has one', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { desktop: { type: 'desktop' } } }`,
      // the target dir exists but carries NO config/omega.json5 (it is optional)
      'targets/desktop/package.json': `{ "name": "acme-desktop" }`,
    }, 'omega-config-probe-brand-aware-');

    const targetDir = path.join(brandRoot, 'targets', 'desktop');
    assert.strictEqual(hasOmegaConfig(targetDir), true, 'the brand file IS the config');
    // and loadConfig agrees — the gate and the loader can never disagree again
    assert.strictEqual(loadConfig(targetDir, 'desktop').config.brand.id, 'acme');

    // a dir with no brand above it stays false (fail-soft in non-consumer dirs)
    assert.strictEqual(hasOmegaConfig(path.join(brandRoot, 'targets')), false);
  });

  // ─── Probe and load agree from a functions/ dir ───
  test('hasOmegaConfig mirrors loadConfig\'s functions/ → target-root fallback', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { backend: { type: 'backend' } } }`,
      'functions/index.js': `// runtime`,
    }, 'omega-config-probe-functions-fallback-');

    const functionsDir = path.join(root, 'functions');
    // loadConfig succeeds from the functions dir (target-root fallback)…
    assert.strictEqual(loadConfig(functionsDir, 'backend').config.brand.id, 'acme');
    // …so the probe must say true too: a false here makes framework gates
    // proceed with an empty config
    assert.strictEqual(hasOmegaConfig(functionsDir), true);

    // A functions dir with NO config anywhere above stays false
    const bare = writeTree({ 'functions/index.js': `// runtime` }, 'omega-config-probe-functions-bare-');
    assert.strictEqual(hasOmegaConfig(path.join(bare, 'functions')), false);
  });

  test('standalone project: an unstaged dist/ resolves the local config exactly as functions/ does', () => {
    // `omega test` resolves a backend from its STAGED dist/, but the run itself writes the
    // stage, so the dir starts empty. A STANDALONE project has no brand root above to
    // recover through, so without the fallback it could not load its own local config.
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { backend: { type: 'backend', probe: { value: 'local-target' } } } }`,
      'dist/index.js': `// staged output, no config staged yet`,
      'functions/index.js': `// runtime`,
    }, 'omega-config-probe-dist-fallback-');

    const distDir = path.join(root, 'dist');
    const functionsDir = path.join(root, 'functions');

    assert.strictEqual(hasOmegaConfig(distDir), true);
    assert.strictEqual(loadConfig(distDir, 'backend').config.brand.id, 'acme');
    assert.deepStrictEqual(loadConfig(distDir, 'backend').config, loadConfig(functionsDir, 'backend').config);

    // A dist dir with NO config anywhere above stays false, same as functions/
    const bare = writeTree({ 'dist/index.js': `// staged output` }, 'omega-config-probe-dist-bare-');
    assert.strictEqual(hasOmegaConfig(path.join(bare, 'dist')), false);
  });

  test('company layer: defaults < company shared < company target < brand shared < brand target < local', () => {
    const { companyRoot, brandRoot, env } = ownHome(makeCompanyFixture('company-chain'));
    const defaults = { probe: { value: 'defaults', fromDefaults: true } };
    const { config, files } = loadConfig(path.join(brandRoot, 'targets', 'backend'), 'backend', { defaults, env });

    // Every layer contributes; the brand still wins over the company
    assert.strictEqual(config.probe.fromDefaults, true);
    assert.strictEqual(config.probe.fromCompanyShared, true);
    assert.strictEqual(config.probe.fromCompanyTarget, true);
    assert.strictEqual(config.probe.value, 'brand-shared');

    // Company-wide values the brand never restates flow all the way down
    assert.strictEqual(config.monitoring.providers.sentry.org, 'acme-co');
    assert.strictEqual(config.monitoring.providers.sentry.dsn, 'https://company.example.com');
    assert.strictEqual(config.brand.id, 'acme');

    // The parent's own facts resolve into the company section, and the
    // brand never restates them
    assert.strictEqual(config.company.name, 'Acme Inc');
    assert.strictEqual(config.company.url, 'https://acme-co.test');

    assert.strictEqual(files.company, path.join(companyRoot, 'config', 'omega.json5'));
  });

  test('company layer: the brand root reads its own company.id; a brand naming none has no company layer', () => {
    const { brandRoot, env } = ownHome(makeCompanyFixture('company-brand-root'));
    assert.strictEqual(loadConfig(brandRoot, undefined, { env }).config.monitoring.providers.sentry.org, 'acme-co');

    fs.writeFileSync(
      path.join(brandRoot, 'config', 'omega.json5'),
      `{ brand: { id: 'acme', name: 'Acme' }, cloud: { config: { projectId: 'acme-prod' } }, targets: { backend: { type: 'backend' } } }`,
    );
    // The company's own values are gone; what remains under `monitoring` is the
    // schema-default layer every config carries, never an inherited fact.
    const { config, files } = loadConfig(brandRoot, undefined, { env });
    assert.strictEqual(config.monitoring.providers?.sentry?.org, undefined);
    assert.strictEqual(files.company, null);
    assert.deepStrictEqual(config.company, { id: null, name: 'Acme', url: null, images: {}, cloud: { config: { projectId: 'acme-prod' } }, credit: false, webhooks: true });
  });

  test('company layer: a brand root whose own file types a resolved key is refused from the root, as from a target', () => {
    for (const [key, typed] of [['name', `name: 'Typed Inc'`], ['cloud', `cloud: { config: { projectId: 'typed-prod' } }`]]) {
      const { brandRoot, env } = ownHome(makeCompanyFixture(`company-root-typed-${key}`, {
        'brands/acme/config/omega.json5': `{
        brand: { id: 'acme', name: 'Acme' },
        company: { id: 'acme-co', ${typed} },
        targets: { backend: { type: 'backend' }, web: { type: 'web' } },
      }`,
      }));
      const refused = new RegExp(`company\\.${key}\\b.*is resolved from the company, delete it`);

      assert.throws(() => loadConfig(path.join(brandRoot, 'targets', 'backend'), 'backend', { env }), { message: refused }, `${key}: from the target`);
      assert.throws(() => loadConfig(brandRoot, 'web', { env }), { message: refused }, `${key}: from the root, a target named`);
      assert.throws(() => loadConfig(brandRoot, undefined, { env }), { message: refused }, `${key}: from the root, no target`);
    }
  });

  test('company layer: a target\'s staged compose output carries the resolved company, and loads', () => {
    const { brandRoot, env } = ownHome(makeCompanyFixture('company-staged'));
    const targetRoot = path.join(brandRoot, 'targets', 'backend');
    const functionsDir = path.join(targetRoot, 'functions');
    const { config: composed } = composeTargetConfig(targetRoot, 'backend', { env });
    fs.mkdirSync(path.join(functionsDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(functionsDir, 'config', 'omega.json5'), JSON.stringify(composed, null, 2));

    const { company } = loadConfig(functionsDir, 'backend', { env }).config;
    assert.deepStrictEqual({ name: company.name, url: company.url, credit: company.credit }, { name: 'Acme Inc', url: 'https://acme-co.test', credit: true });
  });

  test('company layer: a sub-brand reads its parent\'s PRODUCTION view, whatever the ambient environment', () => {
    const fixture = makeCompanyFixture('company-parent-overlay', {
      'parent/config/omega.json5': `{
      brand: { id: 'acme-co', name: 'Acme Inc', url: 'https://acme-co.test' },
      company: { id: 'self' },
      cloud: { config: { projectId: 'acme-co-prod' } },
    }`,
      'parent/config/omega.development.json5': `{
      brand: { url: 'https://dev.acme-co.test' },
      cloud: { config: { projectId: 'acme-co-dev' } },
    }`,
    });

    for (const environment of ['development', 'testing', 'production']) {
      const { brandRoot, env } = ownHome(fixture, runningAs(environment));
      const { company } = loadConfig(brandRoot, undefined, { env }).config;

      assert.strictEqual(company.url, 'https://acme-co.test', environment);
      assert.deepStrictEqual(company.cloud.config, { projectId: 'acme-co-prod' }, environment);
    }
  });

  test('company layer: secrets in the company file hard-fail before any merge', () => {
    const { companyRoot, brandRoot, env } = ownHome(makeCompanyFixture('company-secrets'));
    fs.writeFileSync(
      path.join(companyRoot, 'config', 'omega.json5'),
      `{ payment: { stripe: { secret: 'sk_live_x' } } }`,
    );

    assert.throws(() => loadConfig(path.join(brandRoot, 'targets', 'backend'), 'backend', { env }), { message: /Secret-shaped keys/ });
  });

  test('company layer: a __proto__ key inside a list item throws naming the company file and the position', () => {
    const { companyRoot, brandRoot, env } = ownHome(makeCompanyFixture('company-proto'));
    const file = path.join(companyRoot, 'config', 'omega.json5');
    fs.writeFileSync(file, `{ payment: { products: [{ id: 'plus', __proto__: { a: 1 } }] } }`);

    assert.throws(() => loadConfig(path.join(brandRoot, 'targets', 'backend'), 'backend', { env }), {
      message: `\`__proto__\` is not a usable key name in ${file}: payment.products[0].__proto__`,
    });
  });

  test('company layer: a standalone project resolves its company from dist/ as well as functions/', () => {
    // `omega test` loads a backend's config from its STAGED dist/, and a
    // standalone project has no brand root to resolve through, so the walk
    // normalizing only `functions/` left dist/ asking the build output which
    // company it belongs to and the layer silently vanished.
    const workspace = writeTree({
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/config/omega.json5': `{ monitoring: { providers: { sentry: { org: 'acme-co' } } } }`,
      'project/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' }, targets: { backend: { type: 'backend' } } }`,
      'project/dist/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' }, targets: { backend: { type: 'backend' } } }`,
      'project/functions/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'acme-co' }, targets: { backend: { type: 'backend' } } }`,
    }, 'omega-config-company-standalone-dist-');

    const companyRoot = path.join(workspace, 'parent', 'company');
    const projectRoot = path.join(workspace, 'project');

    const companyFile = path.join(companyRoot, 'config', 'omega.json5');

    const { env } = ownHome({ home: path.join(workspace, 'home'), parent: { id: 'acme-co', root: path.join(workspace, 'parent') } });

    // The project root and its functions/ dir already resolved it.
    assert.strictEqual(loadConfig(projectRoot, 'backend', { env }).files.company, companyFile);
    assert.strictEqual(loadConfig(path.join(projectRoot, 'functions'), 'backend', { env }).files.company, companyFile);

    // ...and the staged dist/ now resolves the same layer.
    const staged = loadConfig(path.join(projectRoot, 'dist'), 'backend', { env });
    assert.strictEqual(staged.files.company, companyFile);
    assert.strictEqual(staged.config.monitoring.providers.sentry.org, 'acme-co');
  });

  test('company layer: a standalone project\'s own brand.url beats the company\'s, so its target derives its own url', () => {
    const workspace = writeTree({
      'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
      'parent/company/config/omega.json5': `{ brand: { url: 'https://acme-co.test' } }`,
      'project/config/omega.json5': `{ brand: { id: 'acme', url: 'https://acme.test' }, company: { id: 'acme-co' }, targets: { api: { type: 'backend' } } }`,
    }, 'omega-config-company-standalone-url-');
    const { env } = ownHome({ home: path.join(workspace, 'home'), parent: { id: 'acme-co', root: path.join(workspace, 'parent') } });

    assert.strictEqual(loadConfig(path.join(workspace, 'project'), 'backend', { env }).config.url, 'https://api.acme.test');
  });

  test('company layer: composeTargetConfig freezes it into the upload (the walk-up dies at the deploy boundary)', () => {
    const { brandRoot, env } = ownHome(makeCompanyFixture('company-compose'));
    const targetDir = path.join(brandRoot, 'targets', 'backend');
    const { config } = composeTargetConfig(targetDir, 'backend', { env });

    assert.strictEqual(config.monitoring.providers.sentry.org, 'acme-co');
    assert.strictEqual(config.probe.fromCompanyTarget, true);
    assert.strictEqual(config.probe.value, 'brand-shared');
    assert.deepStrictEqual(Object.keys(config.targets).sort(), ['backend', 'web']);

    // The resolved company facts are frozen in too: a deployed runtime has no
    // registry and no company tree to resolve them from.
    assert.strictEqual(config.company.name, 'Acme Inc');
  });

  test('company layer: a list both files write reads in the brand\'s order, after what the company alone names', () => {
    const { brandRoot, env } = ownHome(makeCompanyFixture('company-order', {
      'parent/company/config/omega.json5': `{ socials: { linkedin: 'acme-co', discord: 'acme-co' } }`,
      'brands/acme/config/omega.json5': `{
        brand: { id: 'acme', name: 'Acme' },
        company: { id: 'acme-co' },
        socials: { facebook: 'acme', linkedin: 'acme' },
      }`,
    }));

    assert.deepStrictEqual(Object.entries(loadConfig(brandRoot, undefined, { env }).config.socials), [
      ['discord', 'acme-co'],
      ['facebook', 'acme'],
      ['linkedin', 'acme'],
    ]);
  });

  // ─── Company target entries: values for the brand's targets, never a declaration ───
  test('company layer: a target entry with no type, under a website-only brand, loads clean from the root and the website', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-untyped'));

    const root = loadConfig(brandRoot, undefined, { env });
    assert.deepStrictEqual(root.errors, []);
    assert.deepStrictEqual(Object.keys(root.config.targets), ['web']);

    const web = loadConfig(path.join(brandRoot, 'targets', 'web'), 'web', { env });
    assert.deepStrictEqual(web.errors, []);
    assert.deepStrictEqual(Object.keys(web.config.targets), ['web']);
  });

  test('company layer: a target entry naming its type still turns no target on for a brand without it', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-typed', {
      'parent/company/config/omega.json5': `{ targets: { extension: { type: 'extension', ${COMPANY_PUBLISHER} } } }`,
    }));

    assert.deepStrictEqual(getEnabledTargets(loadConfig(brandRoot, undefined, { env }).config), ['web']);
    assert.deepStrictEqual(getEnabledTargets(loadConfig(path.join(brandRoot, 'targets', 'web'), 'web', { env }).config), ['web']);
  });

  test('company layer: a brand declaring the target gets the company value, and its own value wins', () => {
    const declared = ownHome(companyTargetFixture('company-target-declared', {
      'brands/acme/config/omega.json5': `{
        brand: { id: 'acme', name: 'Acme' },
        company: { id: 'acme-co' },
        targets: { web: { type: 'web' }, extension: { type: 'extension' } },
      }`,
    }));
    const inherited = loadConfig(path.join(declared.brandRoot, 'targets', 'extension'), 'extension', { env: declared.env });
    assert.strictEqual(inherited.enabled, true);
    assert.strictEqual(inherited.config.listings.chrome.publisher, 'pub-company');

    const own = ownHome(companyTargetFixture('company-target-own-value', {
      'brands/acme/config/omega.json5': `{
        brand: { id: 'acme', name: 'Acme' },
        company: { id: 'acme-co' },
        targets: { web: { type: 'web' }, extension: { type: 'extension', listings: { chrome: { publisher: 'pub-brand' } } } },
      }`,
    }));
    const set = loadConfig(path.join(own.brandRoot, 'targets', 'extension'), 'extension', { env: own.env });
    assert.strictEqual(set.config.listings.chrome.publisher, 'pub-brand');
  });

  test('company layer: a target the brand declares only in its production overlay gets the company value in a production load', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-brand-overlay', {
      'brands/acme/config/omega.production.json5': `{ targets: { extension: { type: 'extension' } } }`,
    }));

    const production = loadConfig(path.join(brandRoot, 'targets', 'extension'), 'extension', { environment: 'production', env });
    assert.strictEqual(production.enabled, true);
    assert.strictEqual(production.config.listings.chrome.publisher, 'pub-company');
  });

  test('company layer: a company production overlay entry for a target the brand lacks loads clean, with no such target', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-company-overlay', {
      'parent/company/config/omega.json5': `{ monitoring: { providers: { sentry: { org: 'acme-co' } } } }`,
      'parent/company/config/omega.production.json5': `{ targets: { desktop: { startup: { mode: 'hidden' } } } }`,
    }));

    const production = loadConfig(path.join(brandRoot, 'targets', 'web'), 'web', { environment: 'production', env });
    assert.deepStrictEqual(production.errors, []);
    assert.deepStrictEqual(Object.keys(production.config.targets), ['web']);
  });

  test('company layer: a brand with no targets at all has none turned on by a company entry', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-brand-bare', {
      'parent/company/config/omega.json5': `{ targets: { extension: { type: 'extension', ${COMPANY_PUBLISHER} } } }`,
      'brands/acme/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, company: { id: 'acme-co' } }`,
    }));

    assert.strictEqual(loadConfig(path.join(brandRoot, 'targets', 'extension'), 'extension', { env }).enabled, false);
    assert.deepStrictEqual(getEnabledTargets(loadConfig(brandRoot, undefined, { env }).config), []);
  });

  test('company layer: a backend deploy\'s composed config names only the brand\'s own targets', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-compose', {
      'parent/company/config/omega.json5': `{ targets: { extension: { type: 'extension', ${COMPANY_PUBLISHER} } } }`,
      'brands/acme/config/omega.json5': `{
        brand: { id: 'acme', name: 'Acme' },
        company: { id: 'acme-co' },
        targets: { backend: { type: 'backend' }, web: { type: 'web' } },
      }`,
    }));

    const { config } = composeTargetConfig(path.join(brandRoot, 'targets', 'backend'), 'backend', { env });
    assert.deepStrictEqual(Object.keys(config.targets).sort(), ['backend', 'web']);
  });

  test('company layer: a company entry read from the generated deploy file is dropped the same way', () => {
    // No registry line: the runner reads the company layer from the generated file alone.
    const { brandRoot, env } = ownHome({ ...companyTargetFixture('company-target-generated'), parent: undefined });
    fs.writeFileSync(path.join(brandRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: { targets: { extension: { type: 'extension', listings: { chrome: { publisher: 'pub-company' } } } } },
      company: { id: 'acme-co', name: 'Acme Inc', url: 'https://acme-co.test', images: {} },
    }));

    const { config, errors, files } = loadConfig(brandRoot, undefined, { env });
    assert.strictEqual(files.company, path.join(brandRoot, COMPANY_RESOLVED_FILE), 'the generated file is the company layer');
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(getEnabledTargets(config), ['web']);
  });

  test('company layer: a secret-shaped key inside an entry the brand never declares still refuses the company file', () => {
    const { brandRoot, env } = ownHome(companyTargetFixture('company-target-secret', {
      'parent/company/config/omega.json5': `{ targets: { extension: { listings: { chrome: { clientSecret: 'x' } } } } }`,
    }));

    assert.throws(
      () => loadConfig(path.join(brandRoot, 'targets', 'web'), 'web', { env }),
      { message: /Secret-shaped keys in .*company.*omega\.json5.*targets\.extension\.listings\.chrome\.clientSecret/ },
    );
  });

  // ─── Environment overlays ───
  test('overlayPath: the ONE spelling of an overlay file, beside its own base, whether or not it exists', () => {
    const base = path.join(__dirname, '..', 'nowhere', 'config', 'omega.json5');
    assert.strictEqual(overlayPath(base, 'development'), path.join(__dirname, '..', 'nowhere', 'config', 'omega.development.json5'));
    assert.strictEqual(overlayPath(base, 'production'), path.join(__dirname, '..', 'nowhere', 'config', 'omega.production.json5'));
  });

  test('an overlay at EVERY layer, each winning over its own base and losing to the next layer', () => {
    const { brandRoot, env } = ownHome(makeCompanyFixture('overlay-chain', {
      'parent/company/config/omega.development.json5': `{
      probe: { value: 'company-overlay-shared', fromCompanyOverlayShared: true },
      order: { companyBase: 'company-overlay', companyVsBrand: 'company-overlay' },
      targets: { backend: { type: 'backend', probe: { value: 'company-overlay-target', fromCompanyOverlayTarget: true } } },
    }`,
      'brands/acme/config/omega.development.json5': `{
      probe: { value: 'brand-overlay', fromBrandOverlay: true },
      order: { brandBase: 'brand-overlay', brandVsLocal: 'brand-overlay' },
    }`,
      'brands/acme/targets/backend/config/omega.json5': `{
      probe: { value: 'local-shared', fromLocalShared: true },
      order: { brandVsLocal: 'local-shared', localBase: 'local-base' },
    }`,
      'brands/acme/targets/backend/config/omega.development.json5': `{
      probe: { value: 'local-overlay', fromLocalOverlay: true },
      order: { localBase: 'local-overlay' },
    }`,
      'brands/acme/targets/backend/config/omega.production.json5': `{
      probe: { fromLocalProduction: true },
    }`,
    }), runningAs('development'));

    const { config } = loadConfig(path.join(brandRoot, 'targets', 'backend'), 'backend', { env });

    // The strongest layer is the local overlay, and every layer below it still contributed
    assert.strictEqual(config.probe.value, 'local-overlay');
    for (const key of ['fromCompanyShared', 'fromCompanyTarget', 'fromCompanyOverlayShared', 'fromCompanyOverlayTarget', 'fromBrandShared', 'fromBrandOverlay', 'fromLocalShared', 'fromLocalOverlay']) {
      assert.strictEqual(config.probe[key], true, `${key} survived the merge`);
    }

    // Each overlay beats its OWN base...
    assert.strictEqual(config.order.companyBase, 'company-overlay');
    assert.strictEqual(config.order.brandBase, 'brand-overlay');
    assert.strictEqual(config.order.localBase, 'local-overlay');
    // ...and still loses to the next layer's base
    assert.strictEqual(config.order.companyVsBrand, 'company-overlay', 'nothing above restated it');
    assert.strictEqual(config.order.brandVsLocal, 'local-shared', 'the local BASE beats the brand overlay above it');

    // Another environment's overlay is never a layer
    assert.strictEqual(config.probe.fromLocalProduction, undefined);
  });

  test('an overlay is a PARTIAL - three keys merge, the sibling keys survive, and the MERGED result validates', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      theme: { id: 'classy' },
      payment: { currency: 'USD', providers: { stripe: { publishableKey: 'pk_live_demo' } } },
      analytics: { providers: { google: { id: 'G-LIVE' } } },
      targets: { web: { type: 'web' } },
    }`,
      'config/omega.development.json5': `{
      theme: { id: 'newsflash' },
      payment: { providers: { stripe: { publishableKey: 'pk_test_demo' } } },
      analytics: { providers: { google: { id: 'G-DEV' } } },
    }`,
    }, 'omega-config-overlay-partial-');

    const { config, errors } = loadConfig(root, 'web', { env: ownEnv(runningAs('development')) });

    assert.deepStrictEqual(errors, [], 'nothing validates an overlay alone; the merged result is what is judged');
    assert.strictEqual(config.theme.id, 'newsflash');
    assert.strictEqual(config.payment.providers.stripe.publishableKey, 'pk_test_demo');
    assert.strictEqual(config.analytics.providers.google.id, 'G-DEV');

    // Everything the three-key overlay never restates comes from the base
    assert.strictEqual(config.brand.name, 'Acme');
    assert.strictEqual(config.brand.url, 'https://acme.test');
    assert.strictEqual(config.payment.currency, 'USD');
  });

  test('only the RUNNING environment overlays - production never sees the development value, and an unknown name is not a layer at all', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      theme: { id: 'base' },
      targets: { web: { type: 'web' } },
    }`,
      'config/omega.development.json5': `{ theme: { id: 'development' }, probe: { fromDevelopment: true } }`,
      'config/omega.production.json5': `{ theme: { id: 'production' } }`,
      'config/omega.staging.json5': `{ theme: { id: 'staging' }, probe: { fromStaging: true } }`,
    }, 'omega-config-overlay-running-only-');

    const production = loadConfig(root, 'web', { env: ownEnv(runningAs('production')) }).config;
    assert.strictEqual(production.theme.id, 'production');
    assert.strictEqual(production.probe, undefined, 'the development overlay is not in a production build');

    const development = loadConfig(root, 'web', { env: ownEnv(runningAs('development')) }).config;
    assert.strictEqual(development.theme.id, 'development');
    assert.strictEqual(development.probe.fromDevelopment, true);

    // `staging` is not an environment OMEGA has, so that file is not a layer:
    // nothing reads it in either run, and there is nothing to warn about
    assert.strictEqual(production.probe?.fromStaging, undefined);
    assert.strictEqual(development.probe.fromStaging, undefined);
  });

  test('an overlay is judged by the same raw-file hard fails as the base beside it', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { web: { type: 'web' } } }`,
      'config/omega.development.json5': `{ payment: { providers: { stripe: { secretKey: 'sk_live_x' } } } }`,
    }, 'omega-config-overlay-secrets-');

    const env = ownEnv(runningAs('development'));

    assert.throws(() => loadConfig(root, 'web', { env }), { message: /Secret-shaped keys in .*omega\.development\.json5.*payment\.providers\.stripe\.secretKey/ });
  });

  test('a brand overlay is the BRAND layer, so a named target still derives its own url under it', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
      targets: { web: { type: 'web' }, admin: { type: 'web' } },
    }`,
      'config/omega.development.json5': `{ brand: { url: 'https://acme.localhost' } }`,
      'targets/web/package.json': '{}',
      'targets/admin/package.json': '{}',
    }, 'omega-config-overlay-brand-url-');

    const admin = loadConfig(path.join(root, 'targets', 'admin'), 'web', { env: ownEnv(runningAs('development')) });
    assert.strictEqual(admin.config.brand.url, 'https://acme.localhost');
    assert.strictEqual(admin.config.url, 'https://admin.acme.localhost', 'the overlay is the brand layer, not an override below it');
  });

  test('the sandbox brand ships a development overlay - the Stripe publishable key is set there and nowhere else', () => {
    const brandRoot = path.join(__dirname, '..', '..', '..', '..', 'brands', 'sandbox-brand');

    const development = loadConfig(brandRoot, undefined, { env: ownEnv(runningAs('development')) });
    assert.strictEqual(development.config.payment.providers.stripe.publishableKey, 'pk_test_demo-sandbox-brand');

    const production = loadConfig(brandRoot, undefined, { env: ownEnv(runningAs('production')) });
    assert.strictEqual(production.config.payment.providers.stripe.publishableKey, null, 'production carries the base value');
  });

  test('options.environment names the overlay, beating this machine ambient answer', () => {
    const root = writeTree({
      'config/omega.json5': `{
      brand: { id: 'acme', name: 'Acme' },
      theme: { id: 'base' },
      targets: { web: { type: 'web' } },
    }`,
      'config/omega.development.json5': `{ theme: { id: 'development' }, probe: { fromDevelopment: true } }`,
      'config/omega.production.json5': `{ theme: { id: 'production' } }`,
    }, 'omega-config-overlay-explicit-');

    const env = ownEnv(runningAs('development'));

    // The LANE names the environment its artifact is for: a production build runs
    // on a machine whose ambient answer is `development`, and the artifact still
    // carries production values only.
    const production = loadConfig(root, 'web', { environment: 'production', env }).config;
    assert.strictEqual(production.theme.id, 'production');
    assert.strictEqual(production.probe, undefined, 'no development override reaches a production artifact');

    // Unnamed, the ambient answer still decides: a dev boot changes nothing.
    assert.strictEqual(loadConfig(root, 'web', { env }).config.theme.id, 'development');
  });

  test('an unknown options.environment throws naming the three names', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { web: { type: 'web' } } }`,
    }, 'omega-config-overlay-unknown-environment-');

    assert.throws(() => loadConfig(root, 'web', { environment: 'staging' }), { message: /Unknown environment "staging".*development, testing, production/ });
    assert.throws(() => composeTargetConfig(root, 'web', { environment: 'staging' }), { message: /Unknown environment "staging".*development, testing, production/ });
  });

  test('composeTargetConfig freezes the overlay of the environment it is TOLD, and none when told nothing', () => {
    const targetDir = path.join(__dirname, '..', '..', '..', '..', 'brands', 'sandbox-brand', 'targets', 'backend');

    // The composing machine answers `development`, and it is never asked: an
    // upload composed for production carries the base value.
    const env = ownEnv(runningAs('development'));
    const production = composeTargetConfig(targetDir, 'backend', { environment: 'production', env });
    assert.strictEqual(production.config.payment.providers.stripe.publishableKey, null, 'the development test key never rides a production upload');

    const development = composeTargetConfig(targetDir, 'backend', { environment: 'development', env });
    assert.strictEqual(development.config.payment.providers.stripe.publishableKey, 'pk_test_demo-sandbox-brand', 'a local stage composes the development overlay the same way its .env does');

    // Told nothing, a compose is the authored layers alone: no overlay at all,
    // whatever this machine happens to answer.
    assert.strictEqual(composeTargetConfig(targetDir, 'backend', { env }).config.payment.providers.stripe.publishableKey, null);
  });

  test('a sidecar item carrying org fails the strict check, from a target (the brand layer) and at the brand root', () => {
    const root = writeTree({
      'config/omega.json5': SIDECAR_BASE,
      'config/seo.json5': `{ github: { content: [{ name: 'fixture-tool', org: 'Acme-Org' }] } }`,
      'targets/web/package.json': '{}',
    }, 'omega-config-sidecar-org-');

    const line = `config.seo.github.content[0].org ${UNDECLARED}`;
    assert.deepStrictEqual(loadConfig(path.join(root, 'targets', 'web'), 'web').errors, [line]);
    assert.deepStrictEqual(loadConfig(root).errors, [line]);
  });

  test('a sidecar token written as env:NAME fails the load with the secret line, naming the sidecar', () => {
    const root = writeTree({
      'config/omega.json5': SIDECAR_BASE,
      'config/seo.json5': `{ github: { content: [{ name: 'fixture-tool', author: { token: 'env:X' } }] } }`,
    }, 'omega-config-sidecar-secret-');

    assert.throws(() => loadConfig(root), { message: /Secret-shaped keys in .*config[/\\]seo\.json5.*seo\.github\.content\[0\]\.author\.token/ });
  });

  test('a sidecar content list and the base file\'s seo.enabled both land in the loaded seo section', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, seo: { enabled: false }, targets: { web: { type: 'web' } } }`,
      'config/seo.json5': `{ github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org' }] } }`,
    }, 'omega-config-sidecar-merge-');

    const { config, errors } = loadConfig(root);
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(config.seo.enabled, false);
    assert.deepStrictEqual(config.seo.github.content, [{ name: 'fixture-tool', owner: 'Acme-Org' }]);
  });

  test('`seo: false` in the base file wins over the sidecar beside it: the section stays false and the seo service reads off', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, seo: false, targets: { web: { type: 'web' } } }`,
      'config/seo.json5': `{ github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org' }] } }`,
    }, 'omega-config-sidecar-off-');

    const { config, errors } = loadConfig(root);
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(config.seo, false);
    assert.strictEqual(SERVICE_SWITCHES.seo(config), false);
  });

  test('a target\'s own config/seo.json5 is not a layer: from the target only the brand root\'s sidecar lands', () => {
    const root = writeTree({
      'config/omega.json5': SIDECAR_BASE,
      'config/seo.json5': `{ github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org' }] } }`,
      'targets/web/config/omega.json5': '{}',
      'targets/web/config/seo.json5': `{ github: { content: [{ name: 'target-tool', org: 'Acme-Org' }] } }`,
    }, 'omega-config-sidecar-target-');

    const { config, errors } = loadConfig(path.join(root, 'targets', 'web'), 'web');
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(config.seo.github.content, [{ name: 'fixture-tool', owner: 'Acme-Org' }]);
  });

  test('composeTargetConfig freezes the brand root\'s sidecar into the upload', () => {
    const root = writeTree({
      'config/omega.json5': SIDECAR_BASE,
      'config/seo.json5': `{ github: { content: [{ name: 'fixture-tool', owner: 'Acme-Org' }] } }`,
      'targets/web/package.json': '{}',
    }, 'omega-config-sidecar-compose-');

    const composed = composeTargetConfig(path.join(root, 'targets', 'web'), 'web');
    assert.deepStrictEqual(composed.config.seo.github.content, [{ name: 'fixture-tool', owner: 'Acme-Org' }]);
  });

  test('the playground and newsflash brands load clean at their roots, the sidecar read', () => {
    // A temp home of its own: the playground's company resolves from no other case's registry line.
    const env = ownEnv({ OMEGA_HOME: mkTmp('omega-config-sidecar-home-') });

    const brands = path.join(__dirname, '..', '..', '..', '..', 'brands');

    const playground = loadConfig(path.join(brands, 'playground-omega'), undefined, { env });
    assert.deepStrictEqual(playground.errors, []);
    assert.strictEqual(playground.config.seo.github.content[0].name, 'omega-playground-seo-demo');

    assert.deepStrictEqual(loadConfig(path.join(brands, 'newsflash-brand'), undefined, { env }).errors, []);
  });
});
