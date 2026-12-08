/**
 * company.js: the ONE company resolver (#677).
 *
 * A brand names its company with one typed key (`company: { id }`), the
 * resolver fills the same object with the company's public facts, and the whole
 * inheritance rule is `file(relPath)`: a brand-level file the child lacks
 * resolves from the parent's `company/` at the same relative path.
 *
 * WHERE the parent is comes from the machine registry every loadConfig()
 * refreshes its own line in, so every fixture here points OMEGA_HOME at its own
 * temp home: a test must never read or write the developer's real registry.
 *
 * Fixtures are built under packages/config/.temp/ (gitignored), matching the
 * devkit test convention.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { resolveCompany, recordBrand, readRegistry, registryFile, loadConfig, composeTargetConfig, validateConfig, COMPANY_RESOLVED_FILE } = require('../src/index.js');

const TEMP_ROOT = path.join(__dirname, '..', '.temp');

// Build a fixture tree ({ 'relative/path': contents }) and return its root.
function makeFixture(name, files) {
  const root = path.join(TEMP_ROOT, `${name}-${process.pid}`);
  fs.rmSync(root, { recursive: true, force: true });
  for (const [relative, contents] of Object.entries(files)) {
    const abs = path.join(root, relative);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  }
  return root;
}

// Point the machine home at this fixture's own dir for the length of the test.
function useHome(t, root) {
  const previous = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(root, 'home');

  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.OMEGA_HOME;
    else process.env.OMEGA_HOME = previous;
  });
}

// A parent brand carrying a company/ tree, and a child that names it.
function makeCompanyFixture(name, extra) {
  const root = makeFixture(name, Object.assign({
    'parent/config/omega.json5': `{
      brand: { id: 'itw-creative-works', name: 'ITW Creative Works', url: 'https://itwcreativeworks.com', images: { wordmark: '/assets/images/brand/wordmark.png' } },
      company: { id: 'self' },
      cloud: { organizationId: '123456789', config: { apiKey: 'itw-web-key', projectId: 'itw-prod' } },
    }`,
    'parent/company/config/omega.json5': `{
      monitoring: { providers: { sentry: { org: 'itw' } } },
      probe: { value: 'company-shared', fromCompanyShared: true },
    }`,
    'parent/company/.env': 'SENDGRID_API_KEY=company\n',
    'parent/company/config/hooks/account/password.js': 'export default ({ email }) => `company:${email}`;\n',
    'child/targets/web/package.json': `{ "name": "playground-web" }`,
    'child/config/omega.json5': `{
      brand: { id: 'playground', name: 'OMEGA Playground', url: 'https://playground.omegajs.dev' },
      company: { id: 'itw-creative-works' },
      cloud: { config: { apiKey: 'playground-web-key', projectId: 'playground-prod' } },
      targets: { web: { type: 'web' } },
    }`,
  }, extra));

  return { root, parentRoot: path.join(root, 'parent'), childRoot: path.join(root, 'child') };
}

// The parent fixture's own Firebase block, the one block a sub-brand carries from it.
const PARENT_CLOUD_CONFIG = { apiKey: 'itw-web-key', projectId: 'itw-prod' };

// The registry line a parent's own run would have written.
function registerParent(parentRoot) {
  recordBrand({ id: 'itw-creative-works', root: parentRoot, name: 'ITW Creative Works', url: 'https://itwcreativeworks.com' });
}

// Seed the registry file by hand, as another brand's run would have left it.
function seedRegistry(lines) {
  fs.mkdirSync(process.env.OMEGA_HOME, { recursive: true });
  fs.writeFileSync(registryFile(), `${JSON.stringify(lines, null, 2)}\n`);
}

describe('company', () => {
  // ─── The resolver ───
  test('registry hit: the parent on this machine fills the company facts and the tree', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-hit');
    useHome(t, root);
    registerParent(parentRoot);

    const company = resolveCompany(childRoot);

    assert.strictEqual(company.id, 'itw-creative-works');
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.url, 'https://itwcreativeworks.com');
    assert.deepStrictEqual(company.images, { wordmark: '/assets/images/brand/wordmark.png' });
    assert.strictEqual(company.root, parentRoot);
    assert.strictEqual(company.dir, path.join(parentRoot, 'company'));
  });

  test('file(): the ONE inheritance rule, a company path per relative path', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-file');
    useHome(t, root);
    registerParent(parentRoot);

    const company = resolveCompany(childRoot);

    // Present in the parent's company/ and absent from the child: it resolves.
    assert.strictEqual(company.file('.env'), path.join(parentRoot, 'company', '.env'));
    assert.strictEqual(company.file(path.join('config', 'hooks', 'account', 'password.js')), path.join(parentRoot, 'company', 'config', 'hooks', 'account', 'password.js'));

    // A kind of file the company simply does not carry resolves to nothing, and
    // needs no code of its own to say so.
    assert.strictEqual(company.file(path.join('.omega', 'certificates', 'apple', 'certificates', 'DEVELOPER_ID_APPLICATION_G2.p12')), null);
  });

  test("company.id 'self': the company brand resolves to its own tree and facts", (t) => {
    const { root, parentRoot } = makeCompanyFixture('company-self');
    useHome(t, root);

    const company = resolveCompany(parentRoot);

    assert.strictEqual(company.id, 'self');
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.url, 'https://itwcreativeworks.com');
    assert.strictEqual(company.root, parentRoot);
    assert.strictEqual(company.file('.env'), path.join(parentRoot, 'company', '.env'));
  });

  test('no company key: the brand IS the entity, so its own facts fill the shape', (t) => {
    const root = makeFixture('company-absent', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' } }`,
    });
    useHome(t, root);

    const company = resolveCompany(path.join(root, 'brand'));

    assert.deepStrictEqual({ id: company.id, name: company.name, url: company.url, images: company.images, root: company.root }, { id: null, name: 'Acme', url: 'https://acme.test', images: {}, root: null });
    assert.strictEqual(company.file('.env'), null);
  });

  test('a company that is not on this machine: inheritance off, ONE warning per process', (t) => {
    const root = makeFixture('company-miss', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, company: { id: 'ghost-co' } }`,
    });
    useHome(t, root);

    const warnings = [];
    const realWarn = console.warn;
    console.warn = (line) => warnings.push(line);
    t.after(() => { console.warn = realWarn; });

    const brandRoot = path.join(root, 'brand');
    const first = resolveCompany(brandRoot);
    const second = resolveCompany(brandRoot);

    assert.strictEqual(first.id, 'ghost-co');
    assert.strictEqual(first.name, null);
    assert.strictEqual(first.url, null);
    assert.strictEqual(first.root, null);
    assert.strictEqual(first.file('.env'), null);
    assert.strictEqual(second.root, null);

    assert.deepStrictEqual(warnings, ['Company ghost-co is not on this machine: inheritance off. Clone it and run any omega verb inside it once.']);
  });

  // ─── The machine registry ───
  test('recordBrand: writes a line, and writes nothing the second time', (t) => {
    const root = makeFixture('company-registry', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    });
    useHome(t, root);

    const brandRoot = path.join(root, 'brand');
    assert.strictEqual(recordBrand({ id: 'acme', root: brandRoot, name: 'Acme', url: 'https://acme.test' }), true);
    assert.strictEqual(recordBrand({ id: 'acme', root: brandRoot, name: 'Acme', url: 'https://acme.test' }), false);

    assert.deepStrictEqual(Object.keys(readRegistry()), ['acme']);
    assert.strictEqual(readRegistry().acme.root, brandRoot);

    // A moved brand refreshes its own line.
    fs.mkdirSync(path.join(root, 'moved'), { recursive: true });
    assert.strictEqual(recordBrand({ id: 'acme', root: path.join(root, 'moved'), name: 'Acme', url: 'https://acme.test' }), true);
    assert.strictEqual(readRegistry().acme.root, path.join(root, 'moved'));
  });

  test('recordBrand: a line whose root is gone is pruned on the next write', (t) => {
    const root = makeFixture('company-registry-prune', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    });
    useHome(t, root);

    recordBrand({ id: 'ghost', root: path.join(root, 'deleted-brand') });
    recordBrand({ id: 'acme', root: path.join(root, 'brand') });

    assert.deepStrictEqual(Object.keys(readRegistry()), ['acme'], 'the registry maps what is on this machine now');
  });

  test('recordBrand: a prune keeps a line whose root exists and drops a line whose root is missing', (t) => {
    const root = makeFixture('company-registry-keep', {
      'company/config/omega.json5': `{ brand: { id: 'itw-creative-works' } }`,
      'brand/config/omega.json5': `{ brand: { id: 'playground' } }`,
    });
    useHome(t, root);
    fs.symlinkSync(path.join(root, 'company'), path.join(root, 'company-link'));

    seedRegistry({
      'itw-creative-works': { root: path.join(root, 'company'), name: 'ITW Creative Works', url: null, updatedAt: '2026-09-01T00:00:00.000Z' },
      linked: { root: path.join(root, 'company-link'), name: null, url: null, updatedAt: '2026-09-01T00:00:00.000Z' },
      ghost: { root: path.join(root, 'deleted-brand'), name: null, url: null, updatedAt: '2026-09-01T00:00:00.000Z' },
    });

    assert.strictEqual(recordBrand({ id: 'playground', root: path.join(root, 'brand') }), true);

    const registry = readRegistry();
    assert.deepStrictEqual(Object.keys(registry).sort(), ['itw-creative-works', 'linked', 'playground']);
    assert.strictEqual(registry['itw-creative-works'].root, path.join(root, 'company'));
    assert.strictEqual(resolveCompany(path.join(root, 'brand'), { company: { id: 'linked' } }).root, path.join(root, 'company-link'), 'the reader resolves the kept symlinked root the same way');
  });

  test('recordBrand: a registry it cannot read is left untouched, never rewritten to one line', (t) => {
    const root = makeFixture('company-registry-torn', {
      'company/config/omega.json5': `{ brand: { id: 'itw-creative-works' } }`,
      'brand/config/omega.json5': `{ brand: { id: 'playground' } }`,
    });
    useHome(t, root);

    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    t.after(() => { console.warn = realWarn; });

    // What a reader sees mid-write from a racing process: the first half of a file.
    seedRegistry({ 'itw-creative-works': { root: path.join(root, 'company'), name: 'ITW Creative Works', url: null } });
    const torn = fs.readFileSync(registryFile(), 'utf8').slice(0, 40);
    fs.writeFileSync(registryFile(), torn);

    assert.strictEqual(recordBrand({ id: 'playground', root: path.join(root, 'brand') }), false);
    assert.strictEqual(fs.readFileSync(registryFile(), 'utf8'), torn);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /\[@omega\.js\/config:company\]/);
    assert.ok(warnings[0].includes(registryFile()), 'the warning names the file');
  });

  test('recordBrand: racing writers never lose a line whose root exists', async (t) => {
    const root = makeFixture('company-registry-race', {
      'company/config/omega.json5': `{ brand: { id: 'itw-creative-works' } }`,
      'a/config/omega.json5': '{}',
      'b/config/omega.json5': '{}',
    });
    useHome(t, root);
    seedRegistry({ 'itw-creative-works': { root: path.join(root, 'company'), name: 'ITW Creative Works', url: null } });

    // Each writer flips its own line between two roots, so every call writes.
    const writer = (id) => new Promise((resolve, reject) => {
      const script = `
      const { recordBrand } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'company.js'))});
      for (let i = 0; i < 150; i++) recordBrand({ id: ${JSON.stringify(id)}, root: ${JSON.stringify(root)} + (i % 2 ? '/a' : '/b') });
    `;
      const child = require('node:child_process').spawn(process.execPath, ['-e', script], { env: process.env, stdio: 'ignore' });
      child.on('error', reject);
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer ${id} exited ${code}`))));
    });

    await Promise.all(['w1', 'w2', 'w3', 'w4', 'w5', 'w6'].map(writer));

    assert.ok(readRegistry()['itw-creative-works'], 'the company line survived every concurrent write');
  });

  test('recordBrand: every write logs its caller, the ids kept and the ids pruned at debug level', (t) => {
    const root = makeFixture('company-registry-debug', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    });
    useHome(t, root);

    const lines = [];
    const realDebug = console.debug;
    const previous = process.env.OMEGA_DEBUG;
    console.debug = (...args) => lines.push(args.join(' '));
    t.after(() => {
      console.debug = realDebug;
      if (previous === undefined) delete process.env.OMEGA_DEBUG;
      else process.env.OMEGA_DEBUG = previous;
    });

    seedRegistry({ ghost: { root: path.join(root, 'deleted-brand'), name: null, url: null } });

    delete process.env.OMEGA_DEBUG;
    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme' });
    assert.deepStrictEqual(lines, [], 'silent without OMEGA_DEBUG');

    process.env.OMEGA_DEBUG = '1';
    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme Renamed' });
    seedRegistry({ acme: readRegistry().acme, ghost: { root: path.join(root, 'deleted-brand'), name: null, url: null } });
    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme' });

    assert.strictEqual(lines.length, 2);
    assert.match(lines[1], /\[@omega\.js\/config:company\]/);
    assert.ok(lines[1].includes(process.argv[1]), 'names the calling process');
    assert.ok(lines[1].includes('kept [acme]'), lines[1]);
    assert.ok(lines[1].includes('pruned [ghost]'), lines[1]);
  });

  test('loadConfig writes the brand its own registry line, idempotently', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-registry-load');
    useHome(t, root);
    registerParent(parentRoot);

    loadConfig(childRoot);

    const line = readRegistry().playground;
    assert.deepStrictEqual({ root: line.root, name: line.name, url: line.url }, { root: childRoot, name: 'OMEGA Playground', url: 'https://playground.omegajs.dev' });

    // The second load changes nothing on disk: the line is a cache, not churn.
    const before = fs.readFileSync(registryFile(), 'utf8');
    loadConfig(childRoot);
    assert.strictEqual(fs.readFileSync(registryFile(), 'utf8'), before);
  });

  // ─── The resolved `company` section ───
  test('the resolved config carries the filled company section, credit included, for child, self and standalone', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-resolved-section');
    useHome(t, root);
    registerParent(parentRoot);

    // A sub-brand carries the parent's Firebase block, never its own, and none of the parent's other cloud keys
    assert.deepStrictEqual(loadConfig(childRoot).config.company, {
      id: 'itw-creative-works',
      name: 'ITW Creative Works',
      url: 'https://itwcreativeworks.com',
      images: { wordmark: '/assets/images/brand/wordmark.png' },
      cloud: { config: PARENT_CLOUD_CONFIG },
      credit: true,
      // The one typed key beside `id`, default true so no reader needs a fallback
      webhooks: true,
    });

    assert.deepStrictEqual(loadConfig(parentRoot).config.company, {
      id: 'self',
      name: 'ITW Creative Works',
      url: 'https://itwcreativeworks.com',
      images: { wordmark: '/assets/images/brand/wordmark.png' },
      cloud: { config: PARENT_CLOUD_CONFIG },
      credit: false,
      webhooks: true,
    });

    const standalone = makeFixture('company-resolved-standalone', {
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, cloud: { config: { projectId: 'acme-prod' } } }`,
    });
    t.after(() => fs.rmSync(standalone, { recursive: true, force: true }));

    assert.deepStrictEqual(loadConfig(standalone).config.company, {
      id: null,
      name: 'Acme',
      url: 'https://acme.test',
      images: {},
      cloud: { config: { projectId: 'acme-prod' } },
      credit: false,
      webhooks: true,
    });
  });

  test('a sub-brand whose parent\'s name does not resolve credits no company', (t) => {
    const root = makeFixture('company-credit-unresolved', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, company: { id: 'unknown-co' } }`,
    });
    useHome(t, root);

    const { company } = loadConfig(path.join(root, 'brand')).config;

    assert.strictEqual(company.id, 'unknown-co');
    assert.strictEqual(company.name, null);
    assert.strictEqual(company.credit, false);
  });

  test('a brand that names itself by its own id credits no company', (t) => {
    const root = makeFixture('company-credit-own-id', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, company: { id: 'acme' } }`,
    });
    useHome(t, root);
    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme', url: 'https://acme.test' });

    const { company } = loadConfig(path.join(root, 'brand')).config;

    assert.strictEqual(company.name, 'Acme');
    assert.strictEqual(company.credit, false);
  });

  test('a parent whose config has schema errors: none reach the sub-brand, and its block still does', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-parent-invalid', {
      'parent/config/omega.json5': `{
        brand: { id: 'itw-creative-works', name: 'ITW Creative Works', url: 'https://itwcreativeworks.com' },
        company: { id: 'self' },
        cloud: { config: { apiKey: 'itw-web-key', projectId: 'itw-prod' } },
        theme: { appearance: 'neon' },
        parentOnlyTypo: true,
      }`,
    });
    useHome(t, root);
    registerParent(parentRoot);

    const { config, errors } = loadConfig(childRoot);

    assert.deepStrictEqual(errors.filter((error) => /parentOnlyTypo|theme\.appearance/.test(error)), [], 'the parent\'s errors are the parent\'s');
    assert.strictEqual(config.company.name, 'ITW Creative Works');
    assert.deepStrictEqual(config.company.cloud.config, PARENT_CLOUD_CONFIG);
  });

  test('a parent whose config cannot be parsed: the brands-file line\'s facts and an empty Firebase block', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-parent-torn', {
      'parent/config/omega.json5': `{ brand: { id: 'itw-creative-works', name: `,
    });
    useHome(t, root);
    registerParent(parentRoot);

    const { company } = loadConfig(childRoot).config;

    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.url, 'https://itwcreativeworks.com');
    assert.deepStrictEqual(company.cloud.config, {});
  });

  test('a parent whose own file types a resolved key: the sub-brand still loads, with the "does not load" warning', (t) => {
    // A brand root with a target, so it reads as a brand and never as an upload; an id
    // of its own, so no earlier case in this process has already warned about it
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-parent-typed', {
      'parent/config/omega.json5': `{
        brand: { id: 'typed-co', name: 'Typed Co', url: 'https://typed-co.test' },
        company: { id: 'self', name: 'Typed Inc' },
        targets: { web: { type: 'web' } },
      }`,
      'parent/targets/web/package.json': `{ "name": "typed-co-web" }`,
      'child/config/omega.json5': `{ brand: { id: 'playground', name: 'OMEGA Playground' }, company: { id: 'typed-co' } }`,
    });
    useHome(t, root);
    recordBrand({ id: 'typed-co', root: parentRoot, name: 'Typed Co', url: 'https://typed-co.test' });

    const warnings = [];
    const realWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    t.after(() => { console.warn = realWarn; });

    const { company } = loadConfig(childRoot).config;

    assert.ok(warnings.some((line) => line.includes('typed-co') && line.includes('does not load')), warnings.join('\n'));
    assert.strictEqual(company.name, 'Typed Co', 'the brands-file line stands in');
  });

  test('two brands that name each other as company: each load ends, with the other\'s facts', (t) => {
    const root = makeFixture('company-cycle', {
      'a/config/omega.json5': `{ brand: { id: 'brand-a', name: 'Brand A', url: 'https://brand-a.test' }, company: { id: 'brand-b' }, cloud: { config: { projectId: 'brand-a-prod' } } }`,
      'b/config/omega.json5': `{ brand: { id: 'brand-b', name: 'Brand B', url: 'https://brand-b.test' }, company: { id: 'brand-a' }, cloud: { config: { projectId: 'brand-b-prod' } } }`,
    });
    useHome(t, root);
    recordBrand({ id: 'brand-a', root: path.join(root, 'a'), name: 'Brand A', url: 'https://brand-a.test' });
    recordBrand({ id: 'brand-b', root: path.join(root, 'b'), name: 'Brand B', url: 'https://brand-b.test' });

    const a = loadConfig(path.join(root, 'a')).config.company;
    const b = loadConfig(path.join(root, 'b')).config.company;

    assert.deepStrictEqual({ name: a.name, cloud: a.cloud }, { name: 'Brand B', cloud: { config: { projectId: 'brand-b-prod' } } });
    assert.deepStrictEqual({ name: b.name, cloud: b.cloud }, { name: 'Brand A', cloud: { config: { projectId: 'brand-a-prod' } } });
  });

  test('a sub-brand\'s load never rewrites its parent\'s line in the brands file', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-parent-line');
    useHome(t, root);

    // A line the parent's own load would refresh: an old name and an old stamp.
    const line = { root: parentRoot, name: 'ITW Old Name', url: 'https://itwcreativeworks.com', updatedAt: '2026-01-01T00:00:00.000Z' };
    seedRegistry({ 'itw-creative-works': line });

    loadConfig(childRoot);

    assert.deepStrictEqual(readRegistry()['itw-creative-works'], line);
  });

  test('the company CONFIG layer is the parent company tree, under the brand file', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-config-layer');
    useHome(t, root);
    registerParent(parentRoot);

    const { config, files } = loadConfig(childRoot);

    assert.strictEqual(config.monitoring.providers.sentry.org, 'itw');
    assert.strictEqual(config.probe.fromCompanyShared, true);
    assert.strictEqual(files.company, path.join(parentRoot, 'company', 'config', 'omega.json5'));
  });

  test('a typed company.name/url/images is refused at the authored brand file', (t) => {
    const root = makeFixture('company-typed', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'itw-creative-works', url: 'https://itwcreativeworks.com' }, targets: { web: { type: 'web' } } }`,
      'brand/targets/web/package.json': `{ "name": "acme-web" }`,
    });
    useHome(t, root);

    assert.throws(() => loadConfig(path.join(root, 'brand', 'targets', 'web'), 'web'), { message: /company\.url .* is resolved from the company, delete it/ });
  });

  test('a typed company.credit is refused at the authored brand file', (t) => {
    const root = makeFixture('company-typed-credit', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'itw-creative-works', credit: true }, targets: { web: { type: 'web' } } }`,
      'brand/targets/web/package.json': `{ "name": "acme-web" }`,
    });
    useHome(t, root);

    assert.throws(() => loadConfig(path.join(root, 'brand', 'targets', 'web'), 'web'), { message: /company\.credit .* is resolved from the company, delete it/ });
  });

  test('a typed company.cloud is refused by name, in a brand file and in a company file', (t) => {
    const typed = `cloud: { config: { projectId: 'typed-prod' } }`;
    const inBrand = makeCompanyFixture('company-typed-cloud-brand', {
      'child/config/omega.json5': `{ brand: { id: 'playground', name: 'OMEGA Playground' }, company: { id: 'itw-creative-works', ${typed} }, targets: { web: { type: 'web' } } }`,
    });
    useHome(t, inBrand.root);
    registerParent(inBrand.parentRoot);

    assert.throws(() => loadConfig(path.join(inBrand.childRoot, 'targets', 'web'), 'web'), { message: /company\.cloud/ });

    const inCompany = makeCompanyFixture('company-typed-cloud-company', {
      'parent/company/config/omega.json5': `{ company: { ${typed} } }`,
    });
    t.after(() => fs.rmSync(inCompany.root, { recursive: true, force: true }));
    process.env.OMEGA_HOME = path.join(inCompany.root, 'home');
    registerParent(inCompany.parentRoot);

    assert.throws(() => loadConfig(path.join(inCompany.childRoot, 'targets', 'web'), 'web'), { message: /company\.cloud/ });
  });

  test('a target-level compose output carries the resolved facts, and still loads', (t) => {
    // The local layer is exempt from the typed-company refusal on purpose: a
    // target's config/omega.json5 may be a STAGED compose, which freezes the
    // resolved company in by design (the deployed runtime has no registry).
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-frozen');
    useHome(t, root);
    registerParent(parentRoot);

    const { config } = composeTargetConfig(path.join(childRoot, 'targets', 'web'), 'web');
    assert.strictEqual(config.company.name, 'ITW Creative Works');

    // Uploaded: no registry, no company tree, and the frozen facts still read.
    const upload = makeFixture('company-frozen-upload', {
      'config/omega.json5': JSON.stringify(config, null, 2),
    });
    t.after(() => fs.rmSync(upload, { recursive: true, force: true }));
    process.env.OMEGA_HOME = path.join(upload, 'empty-home');

    assert.deepStrictEqual(loadConfig(upload, 'web').config.company, {
      id: 'itw-creative-works',
      name: 'ITW Creative Works',
      url: 'https://itwcreativeworks.com',
      images: { wordmark: '/assets/images/brand/wordmark.png' },
      cloud: { config: PARENT_CLOUD_CONFIG },
      credit: true,
      webhooks: true,
    });
  });

  // ─── Off-laptop: the generated layer a deploy hands a runner ───
  test('the runner reads the generated layer when the registry has no line', (t) => {
    const { root, childRoot } = makeCompanyFixture('company-generated');
    useHome(t, root);

    // No registry line: the runner has no machine map and no company tree.
    fs.writeFileSync(path.join(childRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: { monitoring: { providers: { sentry: { org: 'itw' } } } },
      company: { id: 'itw-creative-works', name: 'ITW Creative Works', url: 'https://itwcreativeworks.com', images: { wordmark: '/wordmark.png' }, cloud: { config: PARENT_CLOUD_CONFIG } },
    }));

    const company = resolveCompany(childRoot);
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.root, null);
    assert.strictEqual(company.file('.env'), null, 'off-laptop nothing ever reads company/');

    const { config, files } = loadConfig(childRoot);
    assert.strictEqual(config.monitoring.providers.sentry.org, 'itw');
    assert.strictEqual(config.company.url, 'https://itwcreativeworks.com');
    assert.deepStrictEqual(config.company.cloud.config, PARENT_CLOUD_CONFIG, 'the runner reads back the parent\'s block, never its own');
    assert.strictEqual(files.company, path.join(childRoot, COMPANY_RESOLVED_FILE));
  });

  test('a registry hit beats the generated layer: on the laptop the tree is the truth', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-generated-stale');
    useHome(t, root);
    registerParent(parentRoot);

    fs.writeFileSync(path.join(childRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: {},
      company: { id: 'itw-creative-works', name: 'Stale Inc', url: 'https://stale.test', images: {} },
    }));

    const company = resolveCompany(childRoot);
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.root, parentRoot);
  });

  // ─── The retirements (#677) ───
  test('the retired company keys fail the load like any unknown key, naming migrate', () => {
    const base = { brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' } };
    const fails = (config, path) => validateConfig({ ...base, ...config }).errors
      .some((error) => error.startsWith(`config.${path} is not a key the schema declares`) && error.includes('npx omega migrate'));

    assert.ok(fails({ brand: { ...base.brand, company: 'Acme Holdings Inc' } }, 'brand.company'));
    for (const value of ['self', false]) assert.ok(fails({ parent: value }, 'parent'), `parent: ${value}`);
  });

  test('company.webhooks: default true, and an explicit false is carried into the resolved section', (t) => {
    const { root, parentRoot, childRoot } = makeCompanyFixture('company-webhooks');
    useHome(t, root);
    registerParent(parentRoot);

    assert.strictEqual(loadConfig(childRoot).config.company.webhooks, true, 'default');

    fs.writeFileSync(path.join(childRoot, 'config', 'omega.json5'), `{
    brand: { id: 'playground', name: 'OMEGA Playground', url: 'https://playground.omegajs.dev' },
    company: { id: 'itw-creative-works', webhooks: false },
    targets: { web: { type: 'web' } },
  }`);

    const resolved = loadConfig(childRoot).config.company;
    assert.strictEqual(resolved.webhooks, false, 'the brand opted its shared provider account out');
    assert.strictEqual(resolved.id, 'itw-creative-works', 'and the rest of the section still resolves');
  });
});
