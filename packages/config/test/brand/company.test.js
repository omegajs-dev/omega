/**
 * company.js: the ONE company resolver.
 *
 * A brand names its company with one typed key (`company: { id }`), the
 * resolver fills the same object with the company's public facts, and the whole
 * inheritance rule is `file(relPath)`: a brand-level file the child lacks
 * resolves from the parent's `company/` at the same relative path.
 *
 * WHERE the parent is comes from the machine registry a loadConfig() keeps its
 * own brand's line in, so every fixture's own env names its own temp home: a
 * test must never read or write the developer's real registry.
 */
const assert = require('node:assert/strict');
const { describe, test, start, captureConsole, changedEnvNames, mkTmp, writeTree, describeRun } = require('@omega.js/devkit/test');
const { isInTemp } = require('@omega.js/devkit/temp-dir');
const fs = require('node:fs');
const path = require('node:path');

const { resolveCompany, companyBrandId, recordBrand, readRegistry, registryFile, loadConfig, loadEnv, composeTargetConfig, validateConfig, levelFile, COMPANY_RESOLVED_FILE, COMPANY_RESOLVED_DIR } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// A fixture tree and the machine home inside it, the `where` ownHome takes.
function homeFixture(name, files) {
  const root = writeTree(files, `omega-config-${name}-`);
  return { root, home: path.join(root, 'home') };
}

// A parent brand carrying a company/ tree, a child that names it, and the
// registry line the parent's own run would have written, which ownHome records.
function makeCompanyFixture(name, extra) {
  const fixture = homeFixture(name, Object.assign({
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

  const parentRoot = path.join(fixture.root, 'parent');
  const parent = { id: 'itw-creative-works', root: parentRoot, name: 'ITW Creative Works', url: 'https://itwcreativeworks.com' };
  return { ...fixture, parentRoot, childRoot: path.join(fixture.root, 'child'), parent };
}

// The parent fixture's own Firebase block, the one block a sub-brand carries from it.
const PARENT_CLOUD_CONFIG = { apiKey: 'itw-web-key', projectId: 'itw-prod' };

// A `company.cloud` typed by hand, refused wherever an authored file carries it.
const TYPED_CLOUD = `cloud: { config: { projectId: 'typed-prod' } }`;

// Seed <env>'s registry file by hand, as another brand's run would have left it.
function seedRegistry(lines, env) {
  fs.mkdirSync(env.OMEGA_HOME, { recursive: true });
  fs.writeFileSync(registryFile({ env }), `${JSON.stringify(lines, null, 2)}\n`);
}

/** The brand `acme` in the folder its own run recorded, and a copy of that folder no run has been in. */
function copiedBrand(name) {
  const { root, env } = ownHome(homeFixture(name, {
    'listed/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' } }`,
  }));
  const [listed, copy] = ['listed', 'copy'].map((folder) => path.join(root, folder));
  loadConfig(listed, undefined, { env });
  fs.cpSync(listed, copy, { recursive: true });
  return { root, env, listed, copy };
}

/** The brand list of <env> as its file holds it. */
const listText = (env) => fs.readFileSync(registryFile({ env }), 'utf8');

/** Fails unless <warnings> is the one line that names both folders of the brand <id>. */
function assertToldOfBoth(warnings, { id = 'acme', listed, copy }) {
  assert.strictEqual(warnings.length, 1, warnings.join('\n'));
  assert.ok(warnings[0].endsWith(`Brand ${id} is in two folders on this machine. brands.json keeps ${listed}; this run is in ${copy}. To use this one, delete or rename the other, then run any omega verb here.`), warnings[0]);
}

// Two brands of this repo stand for folders outside the temp folder, which no scratch folder
// can. The cases only read them.
const PACKAGES = path.join(__dirname, '..', '..', '..');
const [SANDBOX, NAKED] = ['sandbox-brand', 'naked-brand'].map((folder) => path.join(PACKAGES, '..', 'brands', folder));
const CHECKOUT_IN_TEMP = isInTemp(PACKAGES) && 'the whole checkout is in the temp folder';

// The lines their own runs leave
const SANDBOX_LINE = { root: SANDBOX, name: 'Sandbox Brand', url: 'https://sandbox-brand.example.com', updatedAt: '2026-09-01T00:00:00.000Z' };
const NAKED_LINE = { root: NAKED, name: 'Naked Brand', url: 'https://naked-brand.example.com', updatedAt: '2026-09-02T00:00:00.000Z' };

/** A copy of the sandbox brand in the temp folder. */
function sandboxCopy() {
  const copy = mkTmp('omega-config-company-temp-copy-');
  fs.cpSync(path.join(SANDBOX, 'config'), path.join(copy, 'config'), { recursive: true });
  return copy;
}

/** The env of a brand list outside the temp folder, as a computer's own is, holding <lines>. It goes with the case. */
function realList(t, lines) {
  // The repo's own scratch folder, since every `mkTmp()` lies in the temp folder
  const scratch = path.join(PACKAGES, '..', '.temp');
  fs.mkdirSync(scratch, { recursive: true });
  const { home, env } = ownHome({ home: fs.mkdtempSync(path.join(scratch, 'company-brand-list-')) });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  if (lines) seedRegistry(lines, env);
  return env;
}

/** The brand list's file as it stands: a write of the same lines is another file. */
function listFile(env) {
  const { ino, mtimeMs } = fs.statSync(registryFile({ env }));
  return { ino, mtimeMs, text: listText(env) };
}

/**
 * A brand of the company <id>, whose line names a folder holding <files>, or one that is gone with none.
 * Each case has an id of its own: a company is warned about once in a process.
 */
function departedCompany(id, files = {}) {
  const { root, env } = ownHome(homeFixture('company-departed', {
    'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, company: { id: '${id}' } }`,
    ...Object.fromEntries(Object.entries(files).map(([relPath, text]) => [`old-place/${relPath}`, text])),
  }));
  const companyRoot = path.join(root, 'old-place');
  seedRegistry({ [id]: { root: companyRoot, name: 'Departed Co', url: 'https://departed.test' } }, env);
  return { env, companyRoot, brandRoot: path.join(root, 'brand') };
}

/** What a run prints of a company that is not where its line says. */
const noLongerAt = (id, root) => `Company ${id} is no longer at ${root}: its config and keys can be missing. Run any omega verb inside it once, where it is now.`;

describe('company', () => {
  // ─── The resolver ───
  test('registry hit: the parent on this machine fills the company facts and the tree', () => {
    const { parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-hit'));

    const company = resolveCompany(childRoot, undefined, { env });

    assert.strictEqual(company.id, 'itw-creative-works');
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.url, 'https://itwcreativeworks.com');
    assert.deepStrictEqual(company.images, { wordmark: '/assets/images/brand/wordmark.png' });
    assert.strictEqual(company.root, parentRoot);
    assert.strictEqual(company.dir, path.join(parentRoot, 'company'));
  });

  test('file(): the ONE inheritance rule, a company path per relative path', () => {
    const { parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-file'));

    const company = resolveCompany(childRoot, undefined, { env });

    // Present in the parent's company/ and absent from the child: it resolves.
    assert.strictEqual(company.file('.env'), path.join(parentRoot, 'company', '.env'));
    assert.strictEqual(company.file(path.join('config', 'hooks', 'account', 'password.js')), path.join(parentRoot, 'company', 'config', 'hooks', 'account', 'password.js'));

    // A kind of file the company simply does not carry resolves to nothing, and
    // needs no code of its own to say so.
    assert.strictEqual(company.file(path.join('.omega', 'certificates', 'apple', 'certificates', 'DEVELOPER_ID_APPLICATION_G2.p12')), null);
  });

  test('file(): an absolute path or one that climbs out of the company tree throws naming it', () => {
    const { parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-file-outside'));

    const company = resolveCompany(childRoot, undefined, { env });
    const absolute = path.join(parentRoot, 'company', '.env');

    assert.throws(() => company.file(absolute), { message: `Level path ${absolute} must be relative and stay inside its level` });
    assert.throws(() => company.file(path.join('..', 'config', 'omega.json5')), { message: `Level path ${path.join('..', 'config', 'omega.json5')} must be relative and stay inside its level` });
  });

  test("company.id 'self': the company brand resolves to its own tree and facts", () => {
    const { parentRoot, env } = ownHome({ ...makeCompanyFixture('company-self'), parent: undefined });

    const company = resolveCompany(parentRoot, undefined, { env });

    assert.strictEqual(company.id, 'self');
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.url, 'https://itwcreativeworks.com');
    assert.strictEqual(company.root, parentRoot);
    assert.strictEqual(company.file('.env'), path.join(parentRoot, 'company', '.env'));
  });

  test('no company key: the brand IS the entity, so its own facts fill the shape', () => {
    const { root, env } = ownHome(homeFixture('company-absent', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' } }`,
    }));

    const company = resolveCompany(path.join(root, 'brand'), undefined, { env });

    assert.deepStrictEqual({ id: company.id, name: company.name, url: company.url, images: company.images, root: company.root }, { id: null, name: 'Acme', url: 'https://acme.test', images: {}, root: null });
    assert.strictEqual(company.file('.env'), null);
  });

  test('a company that is not on this machine: inheritance off, ONE warning per process', (t) => {
    const { root, env } = ownHome(homeFixture('company-miss', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme' }, company: { id: 'ghost-co' } }`,
    }));
    const warnings = captureConsole(t, ['warn']);

    const brandRoot = path.join(root, 'brand');
    const first = resolveCompany(brandRoot, undefined, { env });
    const second = resolveCompany(brandRoot, undefined, { env });

    assert.strictEqual(first.id, 'ghost-co');
    assert.strictEqual(first.name, null);
    assert.strictEqual(first.url, null);
    assert.strictEqual(first.root, null);
    assert.strictEqual(first.file('.env'), null);
    assert.strictEqual(second.root, null);

    assert.deepStrictEqual(warnings, ['Company ghost-co is not on this machine: inheritance off. Clone it and run any omega verb inside it once.']);
  });

  // ─── A company that is not where its line says ───
  test('a company whose folder is gone: one warning names both, and the line\'s name and url stand in', (t) => {
    const { env, companyRoot, brandRoot } = departedCompany('gone-co');
    const warnings = captureConsole(t, ['warn', 'error']);

    const first = resolveCompany(brandRoot, undefined, { env });
    resolveCompany(brandRoot, undefined, { env });

    assert.deepStrictEqual(warnings, [noLongerAt('gone-co', companyRoot)]);
    assert.deepStrictEqual({ name: first.name, url: first.url, root: first.root, dir: first.dir }, { name: 'Departed Co', url: 'https://departed.test', root: null, dir: null });
  });

  test('a company folder with no config left is told the same way, once, and never as one that does not load', (t) => {
    const { env, companyRoot, brandRoot } = departedCompany('emptied-co', { 'README.md': 'The repo moved.\n' });
    const warnings = captureConsole(t, ['warn', 'error']);

    resolveCompany(brandRoot, undefined, { env });
    resolveCompany(brandRoot, undefined, { env });

    assert.deepStrictEqual(warnings, [noLongerAt('emptied-co', companyRoot)]);
  });

  test('a company folder with no config left still gives the files of its company/', (t) => {
    const { env, companyRoot, brandRoot } = departedCompany('tree-only-co', { 'company/.env': 'SENDGRID_API_KEY=company\n' });
    captureConsole(t, ['warn', 'error']);

    assert.strictEqual(resolveCompany(brandRoot, undefined, { env }).file('.env'), path.join(companyRoot, 'company', '.env'));
  });

  test('a company config that is there and does not parse is one that does not load, never one that moved', (t) => {
    const { env, companyRoot, brandRoot } = departedCompany('half-edited-co', { 'config/omega.json5': `{ brand: { id: 'half-edited-co', name: ` });
    const warnings = captureConsole(t, ['warn', 'error']);

    resolveCompany(brandRoot, undefined, { env });

    assert.strictEqual(warnings.length, 1, warnings.join('\n'));
    assert.ok(warnings[0].includes(`Company half-edited-co at ${companyRoot} does not load`), warnings[0]);
  });

  test('a company whose folder is gone goes unsaid where the facts a deploy carries stand in', (t) => {
    const { env, brandRoot } = departedCompany('carried-co');
    fs.writeFileSync(path.join(brandRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: {},
      company: { id: 'carried-co', name: 'Carried Co', url: 'https://carried.test', images: {} },
    }));
    const warnings = captureConsole(t, ['warn', 'error']);

    resolveCompany(brandRoot, undefined, { env });

    assert.deepStrictEqual(warnings, []);
  });

  // ─── The machine registry ───
  test('recordBrand: writes a line, and writes nothing the second time', (t) => {
    const { root, env } = ownHome(homeFixture('company-registry', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    }));
    const brandRoot = path.join(root, 'brand');
    assert.strictEqual(recordBrand({ id: 'acme', root: brandRoot, name: 'Acme', url: 'https://acme.test' }, { env }), true);
    assert.strictEqual(recordBrand({ id: 'acme', root: brandRoot, name: 'Acme', url: 'https://acme.test' }, { env }), false);

    assert.deepStrictEqual(Object.keys(readRegistry({ env })), ['acme']);
    assert.strictEqual(readRegistry({ env }).acme.root, brandRoot);

    // A moved brand refreshes its own line, and is told nothing.
    const warnings = captureConsole(t, ['warn', 'error']);
    fs.renameSync(brandRoot, path.join(root, 'moved'));
    assert.strictEqual(recordBrand({ id: 'acme', root: path.join(root, 'moved'), name: 'Acme', url: 'https://acme.test' }, { env }), true);
    assert.strictEqual(readRegistry({ env }).acme.root, path.join(root, 'moved'));
    assert.deepStrictEqual(warnings, []);
  });

  // ─── A copied brand folder ───
  test('a run in a copy leaves the brand list as it is, and says once which two folders hold the brand', (t) => {
    const { env, listed, copy } = copiedBrand('company-copy');
    const before = listText(env);
    const warnings = captureConsole(t, ['warn', 'error']);

    loadConfig(copy, undefined, { env });
    assert.strictEqual(listText(env), before);
    assertToldOfBoth(warnings, { listed, copy });

    loadConfig(copy, undefined, { env });
    assertToldOfBoth(warnings, { listed, copy });
  });

  test('a copy with another name and web address gives neither to the line', (t) => {
    const { env, listed, copy } = copiedBrand('company-copy-facts');
    captureConsole(t, ['warn', 'error']);
    fs.writeFileSync(path.join(copy, 'config', 'omega.json5'), `{ brand: { id: 'acme', name: 'Acme Copy', url: 'https://copy.acme.test' } }`);

    loadConfig(copy, undefined, { env });

    const { root, name, url } = readRegistry({ env }).acme;
    assert.deepStrictEqual({ root, name, url }, { root: listed, name: 'Acme', url: 'https://acme.test' });
  });

  test('a listed folder that no longer holds the brand gives its line up: its config is gone, or is another brand\'s', (t) => {
    const configOf = (folder) => path.join(folder, 'config', 'omega.json5');
    const gaveUp = {
      'no config': (listed) => fs.rmSync(configOf(listed)),
      'another brand': (listed) => fs.writeFileSync(configOf(listed), `{ brand: { id: 'other-brand', name: 'Other Brand' } }`),
    };
    const warnings = captureConsole(t, ['warn', 'error']);

    for (const [state, leave] of Object.entries(gaveUp)) {
      const { env, listed, copy } = copiedBrand('company-copy-gave-up');
      leave(listed);

      loadConfig(copy, undefined, { env });

      assert.strictEqual(readRegistry({ env }).acme.root, copy, state);
      assert.deepStrictEqual(warnings, [], state);
    }
  });

  test('a listed folder whose config does not parse keeps its line, so a typing mistake never hands it to a copy', (t) => {
    const { env, listed, copy } = copiedBrand('company-copy-torn');
    fs.writeFileSync(path.join(listed, 'config', 'omega.json5'), `{ brand: { id: 'acme', name: `);
    const before = listText(env);
    const warnings = captureConsole(t, ['warn', 'error']);

    loadConfig(copy, undefined, { env });

    assert.strictEqual(listText(env), before);
    assertToldOfBoth(warnings, { listed, copy });
  });

  test('a line that names a link to the folder of the run is that same folder: nothing is warned', (t) => {
    const { root, env, listed } = copiedBrand('company-copy-link');
    const link = path.join(root, 'link');
    fs.symlinkSync(listed, link);
    seedRegistry({ acme: { root: link, name: 'Acme', url: 'https://acme.test' } }, env);
    const warnings = captureConsole(t, ['warn', 'error']);

    loadConfig(listed, undefined, { env });

    assert.deepStrictEqual(warnings, []);
  });

  test('a copy of the company brand takes no brand of it along: each still reads the real company\'s folder and keys', (t) => {
    const { root, parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-copy-parent'), { SENDGRID_API_KEY: undefined });
    const copy = path.join(root, 'parent-copy');
    fs.cpSync(parentRoot, copy, { recursive: true });
    fs.rmSync(path.join(copy, 'company', '.env'));
    captureConsole(t, ['warn', 'error']);

    loadConfig(copy, undefined, { env });
    loadEnv(childRoot, { env });

    assert.strictEqual(resolveCompany(childRoot, undefined, { env }).dir, path.join(parentRoot, 'company'));
    assert.strictEqual(env.SENDGRID_API_KEY, 'company');
  });

  test('a copy of a sub-brand reads its own config, over the company the list names', (t) => {
    const { root, parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-copy-child'));
    const copy = path.join(root, 'child-copy');
    loadConfig(childRoot, undefined, { env });
    fs.cpSync(childRoot, copy, { recursive: true });
    fs.writeFileSync(path.join(copy, 'config', 'omega.json5'), `{ brand: { id: 'playground', name: 'Playground Copy' }, company: { id: 'itw-creative-works' } }`);
    captureConsole(t, ['warn', 'error']);

    const { config, files } = loadConfig(copy, undefined, { env });

    assert.strictEqual(config.brand.name, 'Playground Copy');
    assert.strictEqual(files.company, path.join(parentRoot, 'company', 'config', 'omega.json5'));
  });

  test('a copy of the company brand itself reads the company/ inside the copy', (t) => {
    const { root, parentRoot, env } = ownHome(makeCompanyFixture('company-copy-self'));
    const copy = path.join(root, 'parent-copy');
    fs.cpSync(parentRoot, copy, { recursive: true });
    captureConsole(t, ['warn', 'error']);

    loadConfig(copy, undefined, { env });

    assert.strictEqual(resolveCompany(copy, undefined, { env }).dir, path.join(copy, 'company'));
  });

  // ─── The computer's own list, and the folders made to be thrown away ───
  describe('a brand list outside the temp folder', { skip: CHECKOUT_IN_TEMP }, () => {
    test('a run in the temp folder writes no list where there is none, and prints nothing', (t) => {
      const env = realList(t);
      const printed = captureConsole(t, ['log', 'warn', 'error']);

      loadConfig(sandboxCopy(), undefined, { env });

      assert.strictEqual(fs.existsSync(registryFile({ env })), false);
      assert.deepStrictEqual(printed, []);
    });

    test('a run in a copy in the temp folder leaves the line of the brand itself as it is, and prints nothing', (t) => {
      const env = realList(t, { 'sandbox-brand': SANDBOX_LINE });
      const before = listFile(env);
      const printed = captureConsole(t, ['log', 'warn', 'error']);

      loadConfig(sandboxCopy(), undefined, { env });

      assert.deepStrictEqual(listFile(env), before);
      assert.deepStrictEqual(printed, []);
    });

    // The starter config of each framework, and a test project with a package.json of its own
    for (const [folder, id] of [
      ['backend/templates', 'my-app'], ['web/scaffold', 'my-brand'], ['desktop/src/defaults', 'myapp'], ['extension/src/defaults', 'my-brand'],
      ['backend/src/test/fixtures/firebase-project', 'omega-backend-fixture'],
    ]) {
      test(`the config in packages/${folder} loads, and is never written as a brand`, (t) => {
        const env = realList(t);

        const { config } = loadConfig(path.join(PACKAGES, folder), undefined, { env });

        assert.strictEqual(config.brand.id, id);
        assert.deepStrictEqual(readRegistry({ env }), {});
      });
    }

    test('a run in a brand whose own line is right takes out a line in the temp folder and one in a package of omega\'s, and no other', (t) => {
      const lines = {
        'my-app': { root: path.join(PACKAGES, 'backend', 'templates'), name: 'My App', url: 'https://my-app.test', updatedAt: '2026-09-03T00:00:00.000Z' },
        'tried-out': { root: sandboxCopy(), name: 'Tried Out', url: 'https://tried-out.test', updatedAt: '2026-09-04T00:00:00.000Z' },
        'naked-brand': NAKED_LINE,
        'sandbox-brand': SANDBOX_LINE,
      };
      const [env, answered] = [realList(t, lines), realList(t, lines)];

      loadConfig(SANDBOX, undefined, { env });
      assert.deepStrictEqual(readRegistry({ env }), { 'naked-brand': NAKED_LINE, 'sandbox-brand': SANDBOX_LINE });

      const { root, name, url } = SANDBOX_LINE;
      assert.strictEqual(recordBrand({ id: 'sandbox-brand', root, name, url }, { env: answered }), true, 'a line that only went is a write too');
    });

    test('a second run in that brand writes nothing', (t) => {
      const env = realList(t, { 'my-app': { root: path.join(PACKAGES, 'backend', 'templates'), name: 'My App', url: null }, 'sandbox-brand': SANDBOX_LINE });
      loadConfig(SANDBOX, undefined, { env });
      const before = listFile(env);

      loadConfig(SANDBOX, undefined, { env });

      assert.deepStrictEqual(listFile(env), before);
    });

    test('a line that names a copy in the temp folder is the brand\'s own again with its next run, which prints nothing', (t) => {
      const env = realList(t, { 'sandbox-brand': { ...SANDBOX_LINE, root: sandboxCopy() } });
      const printed = captureConsole(t, ['log', 'warn', 'error']);

      loadConfig(SANDBOX, undefined, { env });

      assert.strictEqual(readRegistry({ env })['sandbox-brand'].root, SANDBOX);
      assert.deepStrictEqual(printed, []);
    });

    test('a brand whose folder is gone, as on a drive that is not plugged in, keeps its line until the next write', (t) => {
      const env = realList(t, { 'on-a-drive': { root: path.join(SANDBOX, '..', 'on-a-drive'), name: 'On A Drive', url: null }, 'sandbox-brand': SANDBOX_LINE });
      const before = listFile(env);

      loadConfig(SANDBOX, undefined, { env });

      assert.deepStrictEqual(listFile(env), before);
    });

    test('a link counts as the folder it leads to: one in a package of omega\'s to a brand gets its line, one elsewhere into such a package gets none', (t) => {
      const env = realList(t);
      const linkIn = (folder, target) => {
        const scratch = path.join(folder, '.temp');
        fs.mkdirSync(scratch, { recursive: true });
        const own = fs.mkdtempSync(path.join(scratch, 'company-brand-link-'));
        t.after(() => fs.rmSync(own, { recursive: true, force: true }));
        fs.symlinkSync(target, path.join(own, 'link'));
        return path.join(own, 'link');
      };

      loadConfig(linkIn(path.join(PACKAGES, 'config'), NAKED), undefined, { env });
      loadConfig(linkIn(path.join(PACKAGES, '..'), path.join(PACKAGES, 'backend', 'templates')), undefined, { env });

      const lines = Object.entries(readRegistry({ env })).map(([id, { root }]) => [id, fs.realpathSync(root)]);
      assert.deepStrictEqual(lines, [['naked-brand', NAKED]]);
    });

    test('a brand keeps its line from another folder outside the temp folder, which is told of both', (t) => {
      const env = realList(t, { 'sandbox-brand': SANDBOX_LINE });
      const before = listText(env);
      const warnings = captureConsole(t, ['warn', 'error']);

      recordBrand({ id: 'sandbox-brand', root: NAKED, name: 'Sandbox Brand', url: SANDBOX_LINE.url }, { env });

      assert.strictEqual(listText(env), before);
      assertToldOfBoth(warnings, { id: 'sandbox-brand', listed: SANDBOX, copy: NAKED });
    });
  });

  test('with a list in the temp folder, a brand in there gets its line, and a brand of that company reads its name, address and files', (t) => {
    const { parentRoot, childRoot, env } = ownHome({ ...makeCompanyFixture('company-temp-first'), parent: undefined });
    const warnings = captureConsole(t, ['warn', 'error']);

    loadConfig(parentRoot, undefined, { env });

    assert.strictEqual(readRegistry({ env })['itw-creative-works'].root, parentRoot);
    const { name, url, file } = resolveCompany(childRoot, undefined, { env });
    assert.deepStrictEqual([name, url, file('.env')], ['ITW Creative Works', 'https://itwcreativeworks.com', path.join(parentRoot, 'company', '.env')]);
    assert.deepStrictEqual(warnings, []);
  });

  // ─── What a write keeps, drops and logs ───
  test('recordBrand: a line whose root is gone is pruned on the next write', () => {
    const { root, env } = ownHome(homeFixture('company-registry-prune', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    }));
    recordBrand({ id: 'ghost', root: path.join(root, 'deleted-brand') }, { env });
    recordBrand({ id: 'acme', root: path.join(root, 'brand') }, { env });

    assert.deepStrictEqual(Object.keys(readRegistry({ env })), ['acme'], 'the registry maps what is on this machine now');
  });

  test('recordBrand: a prune keeps a line whose root exists and drops a line whose root is missing', () => {
    const { root, env } = ownHome(homeFixture('company-registry-keep', {
      'company/config/omega.json5': `{ brand: { id: 'itw-creative-works' } }`,
      'brand/config/omega.json5': `{ brand: { id: 'playground' } }`,
    }));
    fs.symlinkSync(path.join(root, 'company'), path.join(root, 'company-link'));

    seedRegistry({
      'itw-creative-works': { root: path.join(root, 'company'), name: 'ITW Creative Works', url: null, updatedAt: '2026-09-01T00:00:00.000Z' },
      linked: { root: path.join(root, 'company-link'), name: null, url: null, updatedAt: '2026-09-01T00:00:00.000Z' },
      ghost: { root: path.join(root, 'deleted-brand'), name: null, url: null, updatedAt: '2026-09-01T00:00:00.000Z' },
    }, env);

    assert.strictEqual(recordBrand({ id: 'playground', root: path.join(root, 'brand') }, { env }), true);

    const registry = readRegistry({ env });
    assert.deepStrictEqual(Object.keys(registry).sort(), ['itw-creative-works', 'linked', 'playground']);
    assert.strictEqual(registry['itw-creative-works'].root, path.join(root, 'company'));
    assert.strictEqual(resolveCompany(path.join(root, 'brand'), { company: { id: 'linked' } }, { env }).root, path.join(root, 'company-link'), 'the reader resolves the kept symlinked root the same way');
  });

  test('recordBrand: a registry it cannot read is left untouched, never rewritten to one line', (t) => {
    const { root, env } = ownHome(homeFixture('company-registry-torn', {
      'company/config/omega.json5': `{ brand: { id: 'itw-creative-works' } }`,
      'brand/config/omega.json5': `{ brand: { id: 'playground' } }`,
    }));
    const file = registryFile({ env });
    const warnings = captureConsole(t, ['warn']);

    // What a reader sees mid-write from a racing process: the first half of a file.
    seedRegistry({ 'itw-creative-works': { root: path.join(root, 'company'), name: 'ITW Creative Works', url: null } }, env);
    const torn = fs.readFileSync(file, 'utf8').slice(0, 40);
    fs.writeFileSync(file, torn);

    assert.strictEqual(recordBrand({ id: 'playground', root: path.join(root, 'brand') }, { env }), false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), torn);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /\[@omega\.js\/config:company\]/);
    assert.ok(warnings[0].includes(file), 'the warning names the file');
  });

  test('recordBrand: racing writers never lose a line whose root exists', async () => {
    const { root, env } = ownHome(homeFixture('company-registry-race', {
      'company/config/omega.json5': `{ brand: { id: 'itw-creative-works' } }`,
      'a/config/omega.json5': '{}',
      'b/config/omega.json5': '{}',
    }));
    seedRegistry({ 'itw-creative-works': { root: path.join(root, 'company'), name: 'ITW Creative Works', url: null } }, env);

    // Each writer flips its own line between two roots, so every call writes.
    const writer = async (id) => {
      const script = `
      const { recordBrand } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'src', 'company.js'))});
      for (let i = 0; i < 150; i++) recordBrand({ id: ${JSON.stringify(id)}, root: ${JSON.stringify(root)} + (i % 2 ? '/a' : '/b') });
    `;
      const child = start(process.execPath, ['-e', script], { env });
      const result = await child.done;
      if (result.status !== 0) throw new Error(`writer ${id} failed: ${describeRun({ ...result, stderr: child.stderr() })}`);
    };

    const writers = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
    await Promise.all(writers.map(writer));

    const registry = readRegistry({ env });
    assert.ok(registry['itw-creative-works'], 'the company line survived every concurrent write');
    assert.ok(writers.some((id) => registry[id]), 'the writers wrote this file, or the case proves nothing');
  });

  test('recordBrand: every write logs its caller, the ids kept and the ids pruned at debug level', (t) => {
    const { root, env } = ownHome(homeFixture('company-registry-debug', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' } }`,
    }), { OMEGA_DEBUG: undefined });
    const debugging = { ...env, OMEGA_DEBUG: '1' };
    const lines = captureConsole(t, ['debug']);

    seedRegistry({ ghost: { root: path.join(root, 'deleted-brand'), name: null, url: null } }, env);

    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme' }, { env });
    assert.deepStrictEqual(lines, [], 'silent without OMEGA_DEBUG');

    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme Renamed' }, { env: debugging });
    seedRegistry({ acme: readRegistry({ env }).acme, ghost: { root: path.join(root, 'deleted-brand'), name: null, url: null } }, env);
    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme' }, { env: debugging });

    assert.strictEqual(lines.length, 2);
    assert.match(lines[1], /\[@omega\.js\/config:company\]/);
    assert.ok(lines[1].includes(process.argv[1]), 'names the calling process');
    assert.ok(lines[1].includes('kept [acme]'), lines[1]);
    assert.ok(lines[1].includes('pruned [ghost]'), lines[1]);
  });

  test('loadConfig writes the brand its own registry line in the env\'s home and nowhere else, idempotently', () => {
    const { childRoot, env } = ownHome(makeCompanyFixture('company-registry-load'));
    const before = { ...process.env };

    loadConfig(childRoot, undefined, { env });

    const line = readRegistry({ env }).playground;
    assert.deepStrictEqual({ root: line.root, name: line.name, url: line.url }, { root: childRoot, name: 'OMEGA Playground', url: 'https://playground.omegajs.dev' });
    assert.strictEqual(readRegistry().playground, undefined, "the process's own home has no such line");
    assert.deepStrictEqual(changedEnvNames(before), []);

    // The second load changes nothing on disk: the line is a cache, not churn.
    const written = fs.readFileSync(registryFile({ env }), 'utf8');
    loadConfig(childRoot, undefined, { env });
    assert.strictEqual(fs.readFileSync(registryFile({ env }), 'utf8'), written);
  });

  test('with no env, the line is written in the home the process names', () => {
    const brandRoot = writeTree({
      'config/omega.json5': `{ brand: { id: 'process-home', name: 'Process Home' } }`,
    }, 'omega-config-company-process-home-');

    loadConfig(brandRoot);

    const registry = JSON.parse(fs.readFileSync(path.join(process.env.OMEGA_HOME, 'brands.json'), 'utf8'));
    assert.strictEqual(registry['process-home'].root, brandRoot);
  });

  // ─── The resolved `company` section ───
  test('the resolved config carries the filled company section, credit included, for child, self and standalone', () => {
    const { parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-resolved-section'));

    // A sub-brand carries the parent's Firebase block, never its own, and none of the parent's other cloud keys
    assert.deepStrictEqual(loadConfig(childRoot, undefined, { env }).config.company, {
      id: 'itw-creative-works',
      name: 'ITW Creative Works',
      url: 'https://itwcreativeworks.com',
      images: { wordmark: '/assets/images/brand/wordmark.png' },
      cloud: { config: PARENT_CLOUD_CONFIG },
      credit: true,
      // The one typed key beside `id`, default true so no reader needs a fallback
      webhooks: true,
    });

    assert.deepStrictEqual(loadConfig(parentRoot, undefined, { env }).config.company, {
      id: 'self',
      name: 'ITW Creative Works',
      url: 'https://itwcreativeworks.com',
      images: { wordmark: '/assets/images/brand/wordmark.png' },
      cloud: { config: PARENT_CLOUD_CONFIG },
      credit: false,
      webhooks: true,
    });

    const standalone = writeTree({
      'config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, cloud: { config: { projectId: 'acme-prod' } } }`,
    }, 'omega-config-company-resolved-standalone-');

    assert.deepStrictEqual(loadConfig(standalone, undefined, { env }).config.company, {
      id: null,
      name: 'Acme',
      url: 'https://acme.test',
      images: {},
      cloud: { config: { projectId: 'acme-prod' } },
      credit: false,
      webhooks: true,
    });
  });

  test('a sub-brand whose parent\'s name does not resolve credits no company', () => {
    const { root, env } = ownHome(homeFixture('company-credit-unresolved', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, company: { id: 'unknown-co' } }`,
    }));

    const { company } = loadConfig(path.join(root, 'brand'), undefined, { env }).config;

    assert.strictEqual(company.id, 'unknown-co');
    assert.strictEqual(company.name, null);
    assert.strictEqual(company.credit, false);
  });

  test('a brand that names itself by its own id credits no company', () => {
    const { root, env } = ownHome(homeFixture('company-credit-own-id', {
      'brand/config/omega.json5': `{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, company: { id: 'acme' } }`,
    }));
    recordBrand({ id: 'acme', root: path.join(root, 'brand'), name: 'Acme', url: 'https://acme.test' }, { env });

    const { company } = loadConfig(path.join(root, 'brand'), undefined, { env }).config;

    assert.strictEqual(company.name, 'Acme');
    assert.strictEqual(company.credit, false);
  });

  test('a parent whose config has schema errors: none reach the sub-brand, and its block still does', () => {
    const { childRoot, env } = ownHome(makeCompanyFixture('company-parent-invalid', {
      'parent/config/omega.json5': `{
      brand: { id: 'itw-creative-works', name: 'ITW Creative Works', url: 'https://itwcreativeworks.com' },
      company: { id: 'self' },
      cloud: { config: { apiKey: 'itw-web-key', projectId: 'itw-prod' } },
      theme: { appearance: 'neon' },
      parentOnlyTypo: true,
    }`,
    }));

    const { config, errors } = loadConfig(childRoot, undefined, { env });

    assert.deepStrictEqual(errors.filter((error) => /parentOnlyTypo|theme\.appearance/.test(error)), [], 'the parent\'s errors are the parent\'s');
    assert.strictEqual(config.company.name, 'ITW Creative Works');
    assert.deepStrictEqual(config.company.cloud.config, PARENT_CLOUD_CONFIG);
  });

  test('a parent whose config cannot be parsed: the brands-file line\'s facts and an empty Firebase block', () => {
    const { childRoot, env } = ownHome(makeCompanyFixture('company-parent-torn', {
      'parent/config/omega.json5': `{ brand: { id: 'itw-creative-works', name: `,
    }));

    const { company } = loadConfig(childRoot, undefined, { env }).config;

    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.url, 'https://itwcreativeworks.com');
    assert.deepStrictEqual(company.cloud.config, {});
  });

  // A brand root with a target, so it reads as a brand and never as an upload; an id
  // of its own, so no earlier case in this process has already warned about it
  test('a parent whose own file types a resolved key: the sub-brand still loads, with the "does not load" warning', (t) => {
    const { parentRoot, childRoot, env } = ownHome({
      ...makeCompanyFixture('company-parent-typed', {
        'parent/config/omega.json5': `{
      brand: { id: 'typed-co', name: 'Typed Co', url: 'https://typed-co.test' },
      company: { id: 'self', name: 'Typed Inc' },
      targets: { web: { type: 'web' } },
    }`,
        'parent/targets/web/package.json': `{ "name": "typed-co-web" }`,
        'child/config/omega.json5': `{ brand: { id: 'playground', name: 'OMEGA Playground' }, company: { id: 'typed-co' } }`,
      }),
      parent: undefined,
    });
    recordBrand({ id: 'typed-co', root: parentRoot, name: 'Typed Co', url: 'https://typed-co.test' }, { env });

    const warnings = captureConsole(t, ['warn']);

    const { company } = loadConfig(childRoot, undefined, { env }).config;

    assert.ok(warnings.some((line) => line.includes('typed-co') && line.includes('does not load')), warnings.join('\n'));
    assert.strictEqual(company.name, 'Typed Co', 'the brands-file line stands in');
  });

  test('two brands that name each other as company: each load ends, with the other\'s facts', (t) => {
    const { root, env } = ownHome(homeFixture('company-cycle', {
      'a/config/omega.json5': `{ brand: { id: 'brand-a', name: 'Brand A', url: 'https://brand-a.test' }, company: { id: 'brand-b' }, cloud: { config: { projectId: 'brand-a-prod' } } }`,
      'b/config/omega.json5': `{ brand: { id: 'brand-b', name: 'Brand B', url: 'https://brand-b.test' }, company: { id: 'brand-a' }, cloud: { config: { projectId: 'brand-b-prod' } } }`,
    }));
    recordBrand({ id: 'brand-a', root: path.join(root, 'a'), name: 'Brand A', url: 'https://brand-a.test' }, { env });
    recordBrand({ id: 'brand-b', root: path.join(root, 'b'), name: 'Brand B', url: 'https://brand-b.test' }, { env });
    const warnings = captureConsole(t, ['warn']);

    const a = loadConfig(path.join(root, 'a'), undefined, { env }).config.company;
    const b = loadConfig(path.join(root, 'b'), undefined, { env }).config.company;

    assert.deepStrictEqual({ name: a.name, cloud: a.cloud }, { name: 'Brand B', cloud: { config: { projectId: 'brand-b-prod' } } });
    assert.deepStrictEqual({ name: b.name, cloud: b.cloud }, { name: 'Brand A', cloud: { config: { projectId: 'brand-a-prod' } } });
    assert.deepStrictEqual(warnings, [], "the parent's own load finds its company in the same registry");
  });

  test('a sub-brand\'s load never rewrites its parent\'s line in the brands file', () => {
    const { parentRoot, childRoot, env } = ownHome({ ...makeCompanyFixture('company-parent-line'), parent: undefined });
    // A line the parent's own load would refresh: an old name and an old stamp.
    const line = { root: parentRoot, name: 'ITW Old Name', url: 'https://itwcreativeworks.com', updatedAt: '2026-01-01T00:00:00.000Z' };
    seedRegistry({ 'itw-creative-works': line }, env);

    loadConfig(childRoot, undefined, { env });

    assert.deepStrictEqual(readRegistry({ env })['itw-creative-works'], line);
  });

  test('the company CONFIG layer is the parent company tree, under the brand file', () => {
    const { parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-config-layer'));

    const { config, files } = loadConfig(childRoot, undefined, { env });

    assert.strictEqual(config.monitoring.providers.sentry.org, 'itw');
    assert.strictEqual(config.probe.fromCompanyShared, true);
    assert.strictEqual(files.company, path.join(parentRoot, 'company', 'config', 'omega.json5'));
  });

  test('a typed company.name/url/images is refused at the authored brand file', () => {
    const { root, env } = ownHome(homeFixture('company-typed', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'itw-creative-works', url: 'https://itwcreativeworks.com' }, targets: { web: { type: 'web' } } }`,
      'brand/targets/web/package.json': `{ "name": "acme-web" }`,
    }));

    assert.throws(() => loadConfig(path.join(root, 'brand', 'targets', 'web'), 'web', { env }), { message: /company\.url .* is resolved from the company, delete it/ });
  });

  test('a typed company.credit is refused at the authored brand file', () => {
    const { root, env } = ownHome(homeFixture('company-typed-credit', {
      'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: 'itw-creative-works', credit: true }, targets: { web: { type: 'web' } } }`,
      'brand/targets/web/package.json': `{ "name": "acme-web" }`,
    }));

    assert.throws(() => loadConfig(path.join(root, 'brand', 'targets', 'web'), 'web', { env }), { message: /company\.credit .* is resolved from the company, delete it/ });
  });

  test('a typed company.cloud is refused by name, in a brand file and in a company file', () => {
    const brand = ownHome(makeCompanyFixture('company-typed-cloud-brand', {
      'child/config/omega.json5': `{ brand: { id: 'playground', name: 'OMEGA Playground' }, company: { id: 'itw-creative-works', ${TYPED_CLOUD} }, targets: { web: { type: 'web' } } }`,
    }));
    assert.throws(() => loadConfig(path.join(brand.childRoot, 'targets', 'web'), 'web', { env: brand.env }), { message: /company\.cloud/ });

    const company = ownHome(makeCompanyFixture('company-typed-cloud-company', {
      'parent/company/config/omega.json5': `{ company: { ${TYPED_CLOUD} } }`,
    }));
    assert.throws(() => loadConfig(path.join(company.childRoot, 'targets', 'web'), 'web', { env: company.env }), { message: /company\.cloud/ });
  });

  // The local layer is exempt from the typed-company refusal on purpose: a
  // target's config/omega.json5 may be a STAGED compose, which freezes the
  // resolved company in by design (the deployed runtime has no registry).
  test('a target-level compose output carries the resolved facts, and still loads', () => {
    const { childRoot, env } = ownHome(makeCompanyFixture('company-frozen'));
    const { config } = composeTargetConfig(path.join(childRoot, 'targets', 'web'), 'web', { env });
    assert.strictEqual(config.company.name, 'ITW Creative Works');

    // Uploaded: no registry, no company tree, and the frozen facts still read.
    const upload = writeTree({
      'config/omega.json5': JSON.stringify(config, null, 2),
    }, 'omega-config-company-frozen-upload-');
    const deployed = ownHome({ home: path.join(upload, 'empty-home') });

    assert.deepStrictEqual(loadConfig(upload, 'web', { env: deployed.env }).config.company, {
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
  test('the runner reads the generated layer when the registry has no line', () => {
    // No registry line: the runner has no machine map and no company tree.
    const { childRoot, env } = ownHome({ ...makeCompanyFixture('company-generated'), parent: undefined });
    fs.writeFileSync(path.join(childRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: { monitoring: { providers: { sentry: { org: 'itw' } } } },
      company: { id: 'itw-creative-works', name: 'ITW Creative Works', url: 'https://itwcreativeworks.com', images: { wordmark: '/wordmark.png' }, cloud: { config: PARENT_CLOUD_CONFIG } },
    }));

    const company = resolveCompany(childRoot, undefined, { env });
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.root, null);
    assert.strictEqual(company.file('.env'), null, 'off-laptop nothing ever reads company/');

    const { config, files } = loadConfig(childRoot, undefined, { env });
    assert.strictEqual(config.monitoring.providers.sentry.org, 'itw');
    assert.strictEqual(config.company.url, 'https://itwcreativeworks.com');
    assert.deepStrictEqual(config.company.cloud.config, PARENT_CLOUD_CONFIG, 'the runner reads back the parent\'s block, never its own');
    assert.strictEqual(files.company, path.join(childRoot, COMPANY_RESOLVED_FILE));
  });

  test('the runner\'s company tree is the folder the deploy carried, so a shared file resolves there', () => {
    const { childRoot, env } = ownHome({ ...makeCompanyFixture('company-generated-tree'), parent: undefined });
    const carried = path.join(childRoot, COMPANY_RESOLVED_DIR);
    const brandmark = path.join(carried, 'assets', 'logo', 'brandmark.svg');
    fs.writeFileSync(path.join(childRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: {},
      company: { id: 'itw-creative-works', name: 'ITW Creative Works', url: 'https://itwcreativeworks.com', images: {} },
    }));
    fs.mkdirSync(path.dirname(brandmark), { recursive: true });
    fs.writeFileSync(brandmark, '<svg/>');

    assert.strictEqual(resolveCompany(childRoot, undefined, { env }).dir, carried);
    assert.deepStrictEqual(levelFile('assets/logo/brandmark.svg', { brandRoot: childRoot, env }), { path: brandmark, level: 'company' });
  });

  test('a registry hit beats the generated layer: on the laptop the tree is the truth', () => {
    const { parentRoot, childRoot, env } = ownHome(makeCompanyFixture('company-generated-stale'));

    fs.writeFileSync(path.join(childRoot, COMPANY_RESOLVED_FILE), JSON.stringify({
      config: {},
      company: { id: 'itw-creative-works', name: 'Stale Inc', url: 'https://stale.test', images: {} },
    }));

    const company = resolveCompany(childRoot, undefined, { env });
    assert.strictEqual(company.name, 'ITW Creative Works');
    assert.strictEqual(company.root, parentRoot);
  });

  // ─── The retirements ───
  test('the retired company keys fail the load like any unknown key, naming migrate', () => {
    const base = { brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' } };
    const fails = (config, path) => validateConfig({ ...base, ...config }).errors
      .some((error) => error.startsWith(`config.${path} is not a key the schema declares`) && error.includes('npx omega migrate'));

    assert.ok(fails({ brand: { ...base.brand, company: 'Acme Holdings Inc' } }, 'brand.company'));
    for (const value of ['self', false]) assert.ok(fails({ parent: value }, 'parent'), `parent: ${value}`);
  });

  test('a company file still carrying `brands` fails the child brand\'s load, naming the key and migrate', () => {
    const { childRoot, env } = ownHome(makeCompanyFixture('company-brands-key', {
      'parent/company/config/omega.json5': `{ brands: ['..'] }`,
    }));

    const { errors } = loadConfig(childRoot, undefined, { env });

    assert.ok(errors.some((error) => error.startsWith('config.brands is not a key the schema declares') && error.includes('npx omega migrate')), errors.join('\n'));
  });

  test('company.webhooks: default true, and an explicit false is carried into the resolved section', () => {
    const { childRoot, env } = ownHome(makeCompanyFixture('company-webhooks'));

    assert.strictEqual(loadConfig(childRoot, undefined, { env }).config.company.webhooks, true, 'default');

    fs.writeFileSync(path.join(childRoot, 'config', 'omega.json5'), `{
    brand: { id: 'playground', name: 'OMEGA Playground', url: 'https://playground.omegajs.dev' },
    company: { id: 'itw-creative-works', webhooks: false },
    targets: { web: { type: 'web' } },
  }`);

    const resolved = loadConfig(childRoot, undefined, { env }).config.company;
    assert.strictEqual(resolved.webhooks, false, 'the brand opted its shared provider account out');
    assert.strictEqual(resolved.id, 'itw-creative-works', 'and the rest of the section still resolves');
  });

  // What a company keeps on a computer is named by this id, so its brands and it share one file
  test('companyBrandId: a sub-brand and its company\'s own brand answer the company\'s id, a brand of no company its own', () => {
    const { childRoot, parentRoot, env } = ownHome(makeCompanyFixture('company-brand-id'));
    const standalone = writeTree({ 'config/omega.json5': `{ brand: { id: 'acme' } }` }, 'omega-config-company-brand-id-alone-');
    const idOf = (root) => companyBrandId(loadConfig(root, undefined, { env }).config);

    assert.deepStrictEqual([childRoot, parentRoot, standalone].map(idOf), ['itw-creative-works', 'itw-creative-works', 'acme']);
  });
});
