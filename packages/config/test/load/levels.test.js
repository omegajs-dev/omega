/**
 * levels.js: the ONE answer to "which level's file wins". The same relative
 * path at the brand, the company and the framework root resolves to the
 * strongest level holding it; a company not on this machine is a level with no
 * root, and a path that is absolute or climbs out of its level is a caller defect.
 * `levelTree` also answers where a file of one folder is written, and `typedFile`
 * finds the file of a path typed in `.env`, a full one included. `shownValue` is what a
 * line may print of such a value.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree, captureConsole } = require('@omega.js/devkit/test');
const path = require('node:path');

const { levelFile, levelDir, levelTree, typedFile, shownValue } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// A company brand carrying `company/<files>`, a brand naming it with `<brandFiles>`, its
// target and a framework root with theirs, and the case's own machine home. A null
// `companyId` is a brand naming no company.
function levelFixture(name, { target = {}, company = {}, brand = {}, framework = {}, companyId = 'acme-co' } = {}) {
  const prefixed = (prefix, files) => Object.fromEntries(Object.entries(files).map(([rel, body]) => [`${prefix}/${rel}`, body]));
  const root = writeTree({
    'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
    'brand/config/omega.json5': companyId ? `{ brand: { id: 'acme' }, company: { id: '${companyId}' } }` : `{ brand: { id: 'acme' } }`,
    ...prefixed('parent/company', company),
    ...prefixed('brand', brand),
    ...prefixed('brand/targets/website', target),
    ...prefixed('framework', framework),
  }, `omega-config-levels-${name}-`);

  const { env } = ownHome({
    home: path.join(root, 'home'),
    parent: { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' },
  });

  return {
    env,
    targetRoot: path.join(root, 'brand', 'targets', 'website'),
    brandRoot: path.join(root, 'brand'),
    companyDir: path.join(root, 'parent', 'company'),
    frameworkRoot: path.join(root, 'framework'),
  };
}

describe('levels', () => {
  test('levelFile: the brand file wins over the company and the framework file at one path', () => {
    const files = { 'workers/proxy.js': 'x' };
    const { env, brandRoot, frameworkRoot } = levelFixture('brand-wins', { company: files, brand: files, framework: files });

    const found = levelFile(path.join('workers', 'proxy.js'), { brandRoot, frameworkRoot, env });

    assert.deepStrictEqual(found, { path: path.join(brandRoot, 'workers', 'proxy.js'), level: 'brand' });
  });

  test('levelFile: with no brand file the company file wins, with only the framework file the framework wins', () => {
    const files = { 'workers/proxy.js': 'x' };
    const both = levelFixture('company-wins', { company: files, framework: files });
    const onlyFramework = levelFixture('framework-only', { framework: files });

    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { brandRoot: both.brandRoot, frameworkRoot: both.frameworkRoot, env: both.env }),
      { path: path.join(both.companyDir, 'workers', 'proxy.js'), level: 'company' },
    );
    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { brandRoot: onlyFramework.brandRoot, frameworkRoot: onlyFramework.frameworkRoot, env: onlyFramework.env }),
      { path: path.join(onlyFramework.frameworkRoot, 'workers', 'proxy.js'), level: 'framework' },
    );
  });

  test('levelFile: the target file wins over the brand, the company and the framework file at one path', () => {
    const files = { 'workers/proxy.js': 'x' };
    const { env, targetRoot, brandRoot, frameworkRoot } = levelFixture('target-wins', { target: files, company: files, brand: files, framework: files });

    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { targetRoot, brandRoot, frameworkRoot, env }),
      { path: path.join(targetRoot, 'workers', 'proxy.js'), level: 'target' },
    );
  });

  // The target sits inside a brand whose company holds the file, so a lookup of either would answer it
  test('levelFile: a target without the file and no brand root falls to the framework, with no company asked', () => {
    const files = { 'workers/proxy.js': 'x' };
    const { env, targetRoot, frameworkRoot } = levelFixture('target-lacks', { company: files, brand: files, framework: files });

    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { targetRoot, frameworkRoot, env }),
      { path: path.join(frameworkRoot, 'workers', 'proxy.js'), level: 'framework' },
    );
  });

  test('levelFile: a company folder handed in is the company level, whatever the brand names', () => {
    const { env, brandRoot, companyDir } = levelFixture('company-handed', { companyId: null, company: { 'workers/proxy.js': 'x' } });

    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { brandRoot, companyRoot: companyDir, env }),
      { path: path.join(companyDir, 'workers', 'proxy.js'), level: 'company' },
    );
  });

  test('levelFile: a null company root means no company, so the framework answers, or null with none', () => {
    const files = { 'workers/proxy.js': 'x' };
    const { env, brandRoot, frameworkRoot } = levelFixture('company-none', { company: files, framework: files });
    const relPath = path.join('workers', 'proxy.js');

    assert.deepStrictEqual(
      levelFile(relPath, { brandRoot, companyRoot: null, frameworkRoot, env }),
      { path: path.join(frameworkRoot, 'workers', 'proxy.js'), level: 'framework' },
    );
    assert.strictEqual(levelFile(relPath, { brandRoot, companyRoot: null, env }), null);
  });

  test('levelFile: a company not on this machine is skipped, and the brand or the framework still answers', (t) => {
    captureConsole(t, ['warn']);
    const files = { 'workers/proxy.js': 'x' };
    const withBrand = levelFixture('ghost-brand', { companyId: 'ghost-co', brand: files, framework: files });
    const withoutBrand = levelFixture('ghost-framework', { companyId: 'ghost-co', framework: files });

    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { brandRoot: withBrand.brandRoot, frameworkRoot: withBrand.frameworkRoot, env: withBrand.env }),
      { path: path.join(withBrand.brandRoot, 'workers', 'proxy.js'), level: 'brand' },
    );
    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { brandRoot: withoutBrand.brandRoot, frameworkRoot: withoutBrand.frameworkRoot, env: withoutBrand.env }),
      { path: path.join(withoutBrand.frameworkRoot, 'workers', 'proxy.js'), level: 'framework' },
    );
  });

  test('levelFile: with a list of names the level decides before the list order', () => {
    const { env, brandRoot } = levelFixture('list', {
      company: { 'assets/fonts/Inter.otf': 'company' },
      brand: { 'assets/fonts/Inter.ttf': 'brand' },
    });
    const names = ['.otf', '.ttf'].map((ext) => path.join('assets', 'fonts', `Inter${ext}`));

    assert.deepStrictEqual(levelFile(names, { brandRoot, env }), { path: path.join(brandRoot, 'assets', 'fonts', 'Inter.ttf'), level: 'brand' });
  });

  test('levelFile: a path no level holds answers null', () => {
    const { env, brandRoot, frameworkRoot } = levelFixture('none', { company: { 'workers/other.js': 'x' } });

    assert.strictEqual(levelFile(path.join('workers', 'proxy.js'), { brandRoot, frameworkRoot, env }), null);
  });

  test('levelFile: a brand folder named like a script holds no file, so the framework file wins', () => {
    const { env, brandRoot, frameworkRoot } = levelFixture('folder', { brand: { 'workers/proxy.js/notes.md': 'x' }, framework: { 'workers/proxy.js': 'x' } });

    assert.deepStrictEqual(
      levelFile(path.join('workers', 'proxy.js'), { brandRoot, frameworkRoot, env }),
      { path: path.join(frameworkRoot, 'workers', 'proxy.js'), level: 'framework' },
    );
  });

  test('levelDir: the strongest level holding the folder wins, and a file of that name never hides it', () => {
    const theme = { 'themes/acme/_theme.js': 'x' };
    const roots = ({ targetRoot, brandRoot, frameworkRoot, env }) => ({ targetRoot, brandRoot, frameworkRoot, env });
    const everywhere = levelFixture('dir-target', { target: theme, brand: theme, company: theme, framework: theme });
    const company = levelFixture('dir-company', { brand: { 'themes/acme': 'a file' }, company: theme, framework: theme });
    const relPath = path.join('themes', 'acme');

    assert.deepStrictEqual(levelDir(relPath, roots(everywhere)), { path: path.join(everywhere.targetRoot, relPath), level: 'target' });
    assert.deepStrictEqual(levelDir(relPath, roots(company)), { path: path.join(company.companyDir, relPath), level: 'company' });
    assert.strictEqual(levelDir(path.join('themes', 'ghost'), roots(company)), null);
  });

  // A caller recording its reads needs to see every folder asked, the absent ones too
  test('levelDir: a caller\'s own check is asked of each level in turn until one holds the folder', () => {
    const { env, targetRoot, brandRoot, companyDir, frameworkRoot } = levelFixture('dir-check', { company: { 'themes/acme/_theme.js': 'x' } });
    const relPath = path.join('themes', 'acme');
    const asked = [];

    levelDir(relPath, {
      targetRoot, brandRoot, frameworkRoot, env,
      isDir: (dir) => { asked.push(dir); return dir.startsWith(companyDir); },
    });

    assert.deepStrictEqual(asked, [targetRoot, brandRoot, companyDir].map((root) => path.join(root, relPath)));
  });

  test('levelTree: each file is the brand\'s own, else its company\'s, and is written where it is held', () => {
    const { env, brandRoot, companyDir } = levelFixture('tree-held', {
      brand: { 'vault/both.key': 'x', 'vault/brand.key': 'x' },
      company: { 'vault/both.key': 'x', 'vault/company.key': 'x' },
    });
    const ofBrand = (name) => path.join(brandRoot, 'vault', name);
    const ofCompany = (name) => path.join(companyDir, 'vault', name);

    // No company handed in: the tree finds it from the brand
    const tree = levelTree('vault', { brandRoot, env });

    assert.deepStrictEqual(tree.dirs, [path.join(brandRoot, 'vault'), path.join(companyDir, 'vault')]);
    assert.deepStrictEqual(tree.find('both.key'), { path: ofBrand('both.key'), level: 'brand' });
    assert.deepStrictEqual(tree.find('company.key'), { path: ofCompany('company.key'), level: 'company' });
    assert.deepStrictEqual(['both.key', 'brand.key', 'company.key'].map((name) => tree.path(name)), [ofBrand('both.key'), ofBrand('brand.key'), ofCompany('company.key')]);
  });

  test('levelTree: a file no level holds goes to the company\'s folder, or to the brand\'s with no company on this machine', (t) => {
    captureConsole(t, ['warn']);
    const company = { 'config/omega.json5': '{}' };
    const { env, brandRoot, companyDir } = levelFixture('tree-new', { company });
    const ghost = levelFixture('tree-ghost', { company, companyId: 'ghost-co' });
    const ofCompany = levelTree('vault', { brandRoot, env });
    const alone = levelTree('vault', { brandRoot: ghost.brandRoot, env: ghost.env });
    const handedNone = levelTree('vault', { brandRoot, companyRoot: null, env });

    assert.strictEqual(ofCompany.find('new.key'), null);
    assert.strictEqual(ofCompany.path('new.key'), path.join(companyDir, 'vault', 'new.key'));
    assert.strictEqual(alone.path('new.key'), path.join(ghost.brandRoot, 'vault', 'new.key'));
    assert.deepStrictEqual(alone.dirs, [path.join(ghost.brandRoot, 'vault')]);
    assert.strictEqual(handedNone.path('new.key'), path.join(brandRoot, 'vault', 'new.key'));
  });

  // No company root is handed in: the lookup finds the company from the brand
  test('typedFile: a relative path is the target\'s file, else the brand\'s, else the company\'s', () => {
    const typed = '.omega/certificates/apple/other.p12';
    const files = { [typed]: 'x' };
    const everywhere = levelFixture('typed-target', { target: files, brand: files, company: files });
    const shared = levelFixture('typed-brand', { brand: files, company: files });
    const companyOnly = levelFixture('typed-company', { company: files });
    const pathIn = ({ targetRoot, brandRoot, env }) => typedFile(typed, { targetRoot, brandRoot, env }).path;

    assert.strictEqual(pathIn(everywhere), path.join(everywhere.targetRoot, typed));
    assert.strictEqual(pathIn(shared), path.join(shared.brandRoot, typed));
    assert.strictEqual(pathIn(companyOnly), path.join(companyOnly.companyDir, typed));
  });

  test('typedFile: a path no level holds answers null and every place asked, the target\'s first', () => {
    const typed = 'certs/gone.p12';
    const { env, targetRoot, brandRoot, companyDir } = levelFixture('typed-none', { company: { 'certs/other.p12': 'x' } });
    const placesIn = (roots) => roots.map((root) => path.join(root, typed));

    assert.deepStrictEqual(typedFile(typed, { targetRoot, brandRoot, env }), { path: null, places: placesIn([targetRoot, brandRoot, companyDir]) });
    assert.deepStrictEqual(typedFile(typed, { targetRoot, brandRoot, companyRoot: null, env }), { path: null, places: placesIn([targetRoot, brandRoot]) });
  });

  test('typedFile: a full path answers itself, and is the one place asked when it names no file', () => {
    const { env, targetRoot, brandRoot, frameworkRoot } = levelFixture('typed-full', { framework: { 'certs/other.p12': 'x' } });
    const held = path.join(frameworkRoot, 'certs', 'other.p12');
    const gone = path.join(frameworkRoot, 'certs', 'gone.p12');

    assert.strictEqual(typedFile(held, { targetRoot, brandRoot, env }).path, held);
    assert.deepStrictEqual(typedFile(gone, { targetRoot, brandRoot, env }), { path: null, places: [gone] });
  });

  test('shownValue: the name of a file is shown, and any other value by its length alone', () => {
    const longest = `${'a'.repeat(1020)}.p12`;
    for (const value of ['certs/app.p12', '/Users/someone/keys/AuthKey_ABC123.p8', 'C:\\certs\\ev.pfx', 'my certs/service account.json', longest]) {
      assert.strictEqual(shownValue(value), value);
    }

    const others = [
      ['certs/app', 9],
      ['hunter2.secret', 14],
      ['first line\nkey.p8', 17],
      [`a${longest}`, 1025],
    ];
    for (const [value, length] of others) {
      assert.strictEqual(shownValue(value), `a value of ${length} characters, not shown because it looks like no file name`);
    }
  });

  test('levelFile: a name too long for any file is held by no level', () => {
    const { env, brandRoot, frameworkRoot } = levelFixture('too-long');

    assert.strictEqual(levelFile(`${'a'.repeat(5000)}.p12`, { brandRoot, frameworkRoot, env }), null);
  });

  test('levelFile: an empty path names no file, so it throws', () => {
    const { env, brandRoot } = levelFixture('empty');

    assert.throws(() => levelFile('', { brandRoot, env }), { message: 'Level path "" names no file' });
  });

  test('levelFile: an absolute path or one that climbs out of its level throws naming it', () => {
    const { env, brandRoot } = levelFixture('outside');
    const absolute = path.join(brandRoot, 'workers', 'proxy.js');

    assert.throws(() => levelFile(absolute, { brandRoot, env }), { message: `Level path ${absolute} must be relative and stay inside its level` });
    assert.throws(() => levelFile(path.join('..', 'x'), { brandRoot, env }), { message: `Level path ${path.join('..', 'x')} must be relative and stay inside its level` });
  });
});
