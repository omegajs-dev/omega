/**
 * scaffold-copies tests: a scaffolded file has one source.
 *
 * A framework's defaults tree (`src/defaults/`, web's `scaffold/`) holds the one
 * source of the `test/README.md` every target of that framework carries, and devkit
 * the one of a brand root's `.gitattributes`. The framework owns the Default section,
 * the copy's owner the Custom one. A copy whose Default section drifts from its source
 * was edited by hand, or never written, and fails here. So does a Realtime rules file
 * whose omega block stayed at an older version.
 *
 * Run: npm test -- scripts/scaffold-copies.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { mergeLineBasedFiles, hasSectionMarkers } = require(path.join(ROOT, 'packages', 'devkit', 'src', 'merge-line-files.js'));
const { ensureGitattributes } = require(path.join(ROOT, 'packages', 'devkit', 'src', 'gitattributes.js'));
const { RULES_VERSION } = require(path.join(ROOT, 'packages', 'backend', 'src', 'cli', 'utils', 'compile-rules.js'));

const DOC = 'test/README.md';
const RULES_TEMPLATE = 'packages/backend/templates/database.rules.json';

// Where a framework's defaults tree lives: web ships its as `scaffold/`.
const TREES = [path.join('src', 'defaults'), 'scaffold'];

// The frameworks that scaffold the doc, by the source their defaults tree ships.
function sources() {
  return fs.readdirSync(path.join(ROOT, 'packages'))
    .flatMap((name) => TREES.map((tree) => ({ framework: `@omega.js/${name}`, file: path.join(ROOT, 'packages', name, tree, DOC) })))
    .filter(({ file }) => fs.existsSync(file));
}

// Every tracked brand-target copy, with the framework its target depends on.
function copies() {
  return trackedFiles(ROOT, [`brands/*/targets/*/${DOC}`], { untracked: false })
    .map((relative) => {
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, relative.slice(0, -DOC.length), 'package.json'), 'utf8'));
      const deps = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
      return { relative, deps };
    });
}

describe('scaffold-copies', () => {
  test('every scaffold source speaks the markdown marker grammar', () => {
    const found = sources();
    assert.deepStrictEqual(found.map(({ framework }) => framework).sort(), ['@omega.js/backend', '@omega.js/desktop', '@omega.js/extension', '@omega.js/web']);
    for (const { file } of found) {
      assert.ok(hasSectionMarkers(fs.readFileSync(file, 'utf8'), 'README.md'), `${path.relative(ROOT, file)} carries no Default/Custom markers, so the merge would wipe every copy`);
    }
  });

  test('every tracked copy is exactly what the scaffold walk writes from its source', () => {
    const bySource = new Map(sources().map(({ framework, file }) => [framework, fs.readFileSync(file, 'utf8')]));
    const found = copies();
    assert.ok(found.length > 0, 'no tracked copy found: the glob is wrong');
    for (const { relative, deps } of found) {
      const owners = deps.filter((dep) => bySource.has(dep));
      assert.strictEqual(owners.length, 1, `${relative}: its target depends on no framework (or several) that scaffolds ${DOC}`);
      const copy = fs.readFileSync(path.join(ROOT, relative), 'utf8');
      const walked = mergeLineBasedFiles(copy, bySource.get(owners[0]), 'README.md');
      assert.strictEqual(copy, walked, `${relative} drifted from its source: edit the source in its framework's defaults tree, never the copy`);
    }
  });

  test('every database.rules.json in the repo holds omega\'s block at the version a verb writes today', () => {
    // The template's own number is a placeholder, which a verb fills in
    const found = trackedFiles(ROOT, ['*database.rules.json'], { untracked: false }).filter((file) => file !== RULES_TEMPLATE);
    assert.ok(found.length > 1, 'only the template found: the glob is wrong');

    const versions = found.map((file) => [file, fs.readFileSync(path.join(ROOT, file), 'utf8').match(/=+ OMEGA Rules \(v([\d.]+)\) =+/)?.[1]]);
    assert.deepStrictEqual(versions, found.map((file) => [file, RULES_VERSION]));
  });

  test('every in-repo brand\'s root .gitattributes is exactly what its writer writes', () => {
    const brands = trackedFiles(ROOT, [':(glob)brands/*/config/omega.json5'], { untracked: false }).map((file) => file.split('/')[1]);
    assert.ok(brands.length > 0, 'no brand found: the glob is wrong');

    // A dry run says what a real one would do, `present` being nothing
    const verdicts = brands.map((name) => [name, ensureGitattributes(path.join(ROOT, 'brands', name), { dryRun: true })]);
    assert.deepStrictEqual(verdicts, brands.map((name) => [name, 'present']), 'edit the list in packages/devkit/src/gitattributes.js, never the Default section of a copy');
  });
});
