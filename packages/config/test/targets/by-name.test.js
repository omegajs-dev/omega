/**
 * The targets map keyed by NAME: entry enumeration and its missing-type
 * throw, the name-IS-the-folder path derivation, the target-dir walk, the
 * public-url resolution, the dev-port offset among same-type siblings, and the
 * order every load lists them in.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const {
  loadConfig, composeTargetConfig,
  targetEntries, targetsOfType, hasTargetOfType, targetPath, targetNameFromDir, targetUrl, targetPortOffset,
  TARGET_NAME_PATTERN, TARGET_TYPES,
} = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// One brand, every case: two web targets, a backend, a desktop, a custom one
const BRAND = {
  brand: { id: 'somiibo', name: 'Somiibo', url: 'https://somiibo.com' },
  targets: {
    web: { type: 'web', url: 'https://somiibo.com' },
    community: { type: 'web', url: 'https://community.somiibo.com' },
    backend: { type: 'backend' },
    desktop: { type: 'desktop' },
    docs: { type: 'custom' },
  },
};

const DECLARED = ['web', 'admin', 'backend'];

/**
 * A brand on disk that declares DECLARED, two websites and a backend, where the own
 * files of web and of backend each name their target again.
 * @param {string} [folder] - Where the brand sits in the tree
 * @param {string} [keys] - What the brand's file adds
 * @returns {Object<string, string>} writeTree's files
 */
function declaringBrand(folder = '', keys = '') {
  return {
    [path.join(folder, 'config/omega.json5')]: `{
      brand: { id: 'acme', name: 'Acme' },
      targets: { web: { type: 'web' }, admin: { type: 'web' }, backend: { type: 'backend' } },
      ${keys}
    }`,
    [path.join(folder, 'targets/web/config/omega.json5')]: '{ targets: { web: {} } }',
    [path.join(folder, 'targets/admin/package.json')]: '{}',
    [path.join(folder, 'targets/backend/config/omega.json5')]: '{ targets: { backend: {} } }',
  };
}

// The config each reader of the brand at <root> gets, and the one a backend deploy uploads
function everyView(root, options) {
  const dir = (name) => path.join(root, 'targets', name);

  return {
    brand: loadConfig(root, undefined, options).config,
    web: loadConfig(dir('web'), 'web', options).config,
    admin: loadConfig(dir('admin'), 'web', options).config,
    backend: loadConfig(dir('backend'), 'backend', options).config,
    upload: composeTargetConfig(dir('backend'), 'backend', options).config,
  };
}

describe('targets', () => {
  // ─── targetEntries ───
  test('targetEntries: { name, type, ...entry } in config order; no targets = []', () => {
    const entries = targetEntries(BRAND);

    assert.deepStrictEqual(entries.map((entry) => entry.name), ['web', 'community', 'backend', 'desktop', 'docs']);
    assert.deepStrictEqual(entries[1], { type: 'web', url: 'https://community.somiibo.com', name: 'community' });

    assert.deepStrictEqual(targetEntries({ brand: { id: 'acme' } }), []);
    assert.deepStrictEqual(targetEntries(undefined), []);

    assert.deepStrictEqual(targetsOfType(BRAND, 'web').map((entry) => entry.name), ['web', 'community']);
    assert.deepStrictEqual(targetsOfType(BRAND, 'custom').map((entry) => entry.name), ['docs']);

    // The type list is the frameworks plus custom, and nothing else
    assert.deepStrictEqual(TARGET_TYPES, ['web', 'backend', 'desktop', 'extension', 'mobile', 'custom']);
    assert.ok(TARGET_NAME_PATTERN.test('community') && !TARGET_NAME_PATTERN.test('Community Site'));
  });

  test('targetEntries: an entry with no type, or an unknown one, throws naming the key', () => {
    assert.throws(() => targetEntries({ targets: { web: { type: 'web' }, admin: {} } }), { message: /targets\.admin must declare a type.*got nothing/ });
    assert.throws(() => targetEntries({ targets: { admin: { type: 'website' } } }), { message: /targets\.admin must declare a type.*"website"/ });
  });

  test('a `targets` list declares no target: no entries, and no type', () => {
    const listed = { targets: [{ type: 'web' }] };

    assert.deepStrictEqual(targetEntries(listed), []);
    assert.strictEqual(hasTargetOfType(listed, 'web'), false);
  });

  // ─── hasTargetOfType (the ONE presence gate) ───
  test('hasTargetOfType: by TYPE, so a backend named api still gates the backend services', () => {
    assert.strictEqual(hasTargetOfType(BRAND, 'backend'), true);
    assert.strictEqual(hasTargetOfType(BRAND, 'mobile'), false);
    assert.strictEqual(hasTargetOfType({ targets: { api: { type: 'backend' } } }, 'backend'), true);

    // Raw, unvalidated configs answer instead of throwing
    assert.strictEqual(hasTargetOfType({ targets: { admin: {} } }, 'web'), false);
    assert.strictEqual(hasTargetOfType({ brand: { id: 'acme' } }, 'web'), false);
    assert.strictEqual(hasTargetOfType(undefined, 'web'), false);
  });

  // ─── targetPath (the name IS the folder) ───
  test('targetPath: targets/<name>, and an undeclared name throws with the declared list', () => {
    assert.strictEqual(targetPath(BRAND, 'community'), 'targets/community');
    assert.strictEqual(targetPath(BRAND, 'web'), 'targets/web');

    assert.throws(() => targetPath(BRAND, 'website'), { message: /No target "website" is declared/ });
    assert.throws(() => targetPath(BRAND, 'website'), { message: /web, community, backend, desktop, docs/ });
  });

  // ─── targetNameFromDir ───
  test('targetNameFromDir: the target root names it inside a brand (functions/ and dist/ normalize up); null outside', () => {
    const root = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, targets: { web: { type: 'web' }, admin: { type: 'web' }, backend: { type: 'backend' } } }`,
      'targets/web/package.json': '{}',
      'targets/admin/package.json': '{}',
      'targets/backend/functions/package.json': '{}',
    }, 'omega-config-targets-dir-walk-');

    assert.strictEqual(targetNameFromDir(path.join(root, 'targets', 'web')), 'web');
    assert.strictEqual(targetNameFromDir(path.join(root, 'targets', 'admin')), 'admin');
    assert.strictEqual(targetNameFromDir(path.join(root, 'targets', 'backend', 'functions')), 'backend');
    assert.strictEqual(targetNameFromDir(path.join(root, 'targets', 'admin', 'dist')), 'admin');

    // A STANDALONE project's dir name is arbitrary, so it names no target
    const standalone = writeTree({
      'config/omega.json5': `{ brand: { id: 'solo', name: 'Solo' }, targets: { web: { type: 'web' } } }`,
    }, 'omega-config-admin-');
    assert.strictEqual(targetNameFromDir(standalone), null);
  });

  // ─── targetUrl ───
  test('targetUrl: entry url, then an entry brand.url, then the derivation', () => {
    const config = {
      brand: { url: 'https://acme.test' },
      targets: {
        web: { type: 'web' },
        store: { type: 'web', url: 'https://shop.acme.com' },
        help: { type: 'web', brand: { url: 'https://help.zendesk.com' } },
        admin: { type: 'web' },
        backend: { type: 'backend' },
      },
    };

    assert.strictEqual(targetUrl(config, 'store'), 'https://shop.acme.com');
    assert.strictEqual(targetUrl(config, 'help'), 'https://help.zendesk.com');

    // Named for its type = the brand itself, never web.acme.test
    assert.strictEqual(targetUrl(config, 'web'), 'https://acme.test');
    assert.strictEqual(targetUrl(config, 'backend'), 'https://acme.test');

    // Any other name IS the subdomain, which is what makes a bare entry complete
    assert.strictEqual(targetUrl(config, 'admin'), 'https://admin.acme.test');
    // A name with no entry at all still derives, since the name is the whole input
    assert.strictEqual(targetUrl(config, 'cdn'), 'https://cdn.acme.test');
  });

  test('targetUrl: the host is taken exactly as brand.url states it (www kept, path dropped, port kept)', () => {
    const targets = { admin: { type: 'web' } };

    assert.strictEqual(targetUrl({ brand: { url: 'https://www.acme.test' }, targets }, 'admin'), 'https://admin.www.acme.test');
    assert.strictEqual(targetUrl({ brand: { url: 'https://acme.test/base/' }, targets }, 'admin'), 'https://admin.acme.test');
    assert.strictEqual(targetUrl({ brand: { url: 'acme.test:8080' }, targets }, 'admin'), 'https://admin.acme.test:8080');
  });

  test('targetUrl: no brand url at all is null, never a half-derived https://admin.', () => {
    const targets = { admin: { type: 'web' } };

    assert.strictEqual(targetUrl({ targets }, 'admin'), null);
    assert.strictEqual(targetUrl(undefined, 'admin'), null);
    // An unparseable brand.url derives nothing rather than guessing a host
    assert.strictEqual(targetUrl({ brand: { url: 'https://' }, targets }, 'admin'), null);
  });

  test('targetUrl: a second web target on a default Pages host is its own Pages address, never a github.io subdomain', () => {
    const config = {
      brand: { id: 'dreamr', name: 'Dreamr', url: 'https://dreamr-design.github.io/dreamr-web' },
      repo: { owner: 'dreamr-design' },
      targets: { web: { type: 'web' }, admin: { type: 'web' } },
    };

    assert.strictEqual(targetUrl(config, 'admin'), 'https://dreamr-design.github.io/dreamr-admin');
  });

  test('targetUrl: on a default Pages host the backend is the Cloud Functions address and a desktop has no url', () => {
    const config = {
      brand: { id: 'dreamr', name: 'Dreamr', url: 'https://dreamr-design.github.io/dreamr-web' },
      repo: { owner: 'dreamr-design' },
      cloud: { config: { projectId: 'dreamr-app' } },
      targets: { web: { type: 'web' }, admin: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' } },
    };

    assert.strictEqual(targetUrl(config, 'backend'), 'https://us-central1-dreamr-app.cloudfunctions.net/omega_api');
    assert.strictEqual(targetUrl(config, 'desktop'), null, 'no api.<owner>.github.io-style host nobody serves');
    assert.strictEqual(targetUrl(config, 'admin'), 'https://dreamr-design.github.io/dreamr-admin', 'a sibling web target keeps its own Pages address');
  });

  // ─── targetPortOffset ───
  test('targetPortOffset: position among the SAME-type targets, so side-by-side dev ports', () => {
    const config = {
      targets: {
        web: { type: 'web' },
        backend: { type: 'backend' },
        community: { type: 'web' },
      },
    };

    assert.strictEqual(targetPortOffset(config, 'web'), 0);
    assert.strictEqual(targetPortOffset(config, 'community'), 1, 'the backend between them does not shift the second web target');
    assert.strictEqual(targetPortOffset(config, 'backend'), 0);

    // Unknown names stay at the classic base
    assert.strictEqual(targetPortOffset(config, 'nope'), 0);
    assert.strictEqual(targetPortOffset(undefined, 'web'), 0);
  });

  // ─── The order every load lists them in ───
  test('every load lists the targets as the brand declares them, so each website keeps its port', () => {
    const views = everyView(writeTree(declaringBrand(), 'omega-config-targets-order-'));

    for (const [view, config] of Object.entries(views)) {
      assert.deepStrictEqual(Object.keys(config.targets), DECLARED, view);
      assert.deepStrictEqual([targetPortOffset(config, 'web'), targetPortOffset(config, 'admin')], [0, 1], view);
    }
  });

  test('an environment file naming a target gives it values and moves it nowhere', () => {
    const root = writeTree({
      ...declaringBrand(),
      'config/omega.production.json5': `{ targets: { web: { url: 'https://www.acme.test' } } }`,
    }, 'omega-config-targets-order-overlay-');
    const views = everyView(root, { environment: 'production' });

    assert.strictEqual(views.brand.targets.web.url, 'https://www.acme.test');
    for (const [view, config] of Object.entries(views)) {
      assert.deepStrictEqual(Object.keys(config.targets), DECLARED, view);
    }
  });

  test('a company naming the targets in another order gives them values and moves none', () => {
    const company = { id: 'acme-co', name: 'Acme Inc', url: 'https://acme-co.test' };
    const root = writeTree({
      'parent/config/omega.json5': JSON.stringify({ brand: company, company: { id: 'self' } }),
      'parent/company/config/omega.json5': `{ targets: { admin: { url: 'https://console.acme.test' }, web: {} } }`,
      ...declaringBrand('acme', `company: { id: 'acme-co' },`),
    }, 'omega-config-targets-order-company-');
    const { env } = ownHome({ home: path.join(root, 'home'), parent: { ...company, root: path.join(root, 'parent') } });
    const views = everyView(path.join(root, 'acme'), { env });

    assert.strictEqual(views.brand.targets.admin.url, 'https://console.acme.test');
    for (const [view, config] of Object.entries(views)) {
      assert.deepStrictEqual(Object.keys(config.targets), DECLARED, view);
    }
  });
});
