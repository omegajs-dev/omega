/**
 * levels.js: the ONE answer to "which level's file wins". The same relative
 * path at the brand, the company and the framework root resolves to the
 * strongest level holding it; a company not on this machine is a level with no
 * root, and a path that is absolute or climbs out of its level is a caller defect.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree, captureConsole } = require('@omega.js/devkit/test');
const path = require('node:path');

const { levelFile } = require('../../src/index.js');
const { ownHome } = require('../lib/_machine-home.js');

// A company brand carrying `company/<files>`, a brand naming it with `<brandFiles>`,
// a framework root with `<frameworkFiles>`, and the case's own machine home.
function levelFixture(name, { company = {}, brand = {}, framework = {}, companyId = 'acme-co' } = {}) {
  const prefixed = (prefix, files) => Object.fromEntries(Object.entries(files).map(([rel, body]) => [`${prefix}/${rel}`, body]));
  const root = writeTree({
    'parent/config/omega.json5': `{ brand: { id: 'acme-co' }, company: { id: 'self' } }`,
    'brand/config/omega.json5': `{ brand: { id: 'acme' }, company: { id: '${companyId}' } }`,
    ...prefixed('parent/company', company),
    ...prefixed('brand', brand),
    ...prefixed('framework', framework),
  }, `omega-config-levels-${name}-`);

  const { env } = ownHome({
    home: path.join(root, 'home'),
    parent: { id: 'acme-co', root: path.join(root, 'parent'), name: 'Acme Co', url: 'https://acme.test' },
  });

  return {
    env,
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
