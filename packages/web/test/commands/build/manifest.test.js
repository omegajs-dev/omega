/**
 * The build manifest: `writeBuildMeta` emits /build.json on every build.
 * It is what the /status page's "Build manifest" card reads, and what
 * @omega.js/client's version check polls, so every field the page shows is
 * pinned here: what the site is, what it is made of, what skin it wears, where
 * it lives, and which commit it came from.
 *
 * The service worker's CONFIG is not here: it loads the one `/build.js`
 * the engine writes, the same snapshot every page loads.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk } = require('@omega.js/web/test');

const { setEnvironment } = require('../../../dist/vendor/config/environment.js');
const { writeBuildMeta } = require('../../../dist/service-worker.js');

const { WEB, CORE_DIR, BASE_THEME, CLIENT_DIR, CLIENT_ENTRY } = require('../../lib/web-target.js');

const SITE_DATA = {
  brand: { id: 'contract', name: 'Contract' },
  theme: { id: 'newsflash' },
  repo: { provider: 'github', owner: 'Omega-JS-Stack' },
  cloud: { config: { projectId: 'demo-contract' } },
};

/** Build the meta into a throwaway dir and read the emitted /build.json back. */
function emit(overrides = {}) {
  // The lane NAMES the environment, and the manifest records that one answer
  // rather than a loose option of its own: `omega build` is production.
  setEnvironment(overrides.environment || 'production');

  const outDir = mkTmp('omega-build-meta-');
  const returned = writeBuildMeta({
    siteData: SITE_DATA,
    outDir,
    version: '2.4.0',
    clientEntry: CLIENT_ENTRY,
    manifest: { js: { main: '/assets/js/main-A.js' }, css: { main: '/assets/css/main-b.css' } },
    ...overrides,
  });

  return { returned, outDir, json: JSON.parse(fs.readFileSync(path.join(outDir, 'build.json'), 'utf8')) };
}

describe('build-manifest', () => {
  test('the manifest carries the whole build story, and /build.json IS what it returned', () => {
    const { returned, json } = emit();

    assert.deepStrictEqual(json, returned, 'the page reads exactly what the builder computed');
    assert.strictEqual(json.brand, 'contract');
    assert.strictEqual(json.name, 'Contract');
    assert.strictEqual(json.environment, 'production');
    assert.strictEqual(json.version, '2.4.0');
    assert.strictEqual(json.theme, 'newsflash', 'which skin the site was built in');
    assert.deepStrictEqual(json.assets, { js: '/assets/js/main-A.js', css: '/assets/css/main-b.css' });
    assert.deepStrictEqual(json.firebase, { projectId: 'demo-contract' });
    assert.match(json.timestamp, /^\d{4}-\d{2}-\d{2}T/, 'the key the client version check reads');
    assert.strictEqual(json.buildTime, json.timestamp);
    assert.strictEqual(typeof json.cacheBreaker, 'number');
  });

  test('packages: the frameworks the site is actually made of, read from their manifests', () => {
    const { json } = emit();
    const web = JSON.parse(fs.readFileSync(path.join(WEB, 'package.json'), 'utf8'));
    const client = JSON.parse(fs.readFileSync(path.join(CLIENT_DIR, 'package.json'), 'utf8'));

    assert.strictEqual(json.packages['@omega.js/web'], web.version, 'the framework reports its OWN version, never a hardcoded one');
    assert.strictEqual(json.packages['@omega.js/client'], client.version);
    assert.match(json.packages.firebase, /^\d+\.\d+\.\d+/, 'the firebase the SW and the page agree on');
    assert.strictEqual(json.packages.node, process.version.replace(/^v/, ''), 'which node built it');
  });

  test('packages: an unresolvable client still leaves a usable manifest', () => {
    const { json } = emit({ clientEntry: path.join(mkTmp('omega-build-meta-nowhere-'), 'index.js') });

    assert.strictEqual(json.packages['@omega.js/client'], undefined, 'nothing invented for a package that is not there');
    assert.match(json.packages.firebase, /^\d+\.\d+\.\d+/, 'the pinned fallback keeps page and worker in step');
  });

  // The manifest links where the site is AUTHORED, so it names the SOURCE
  // monorepo (`<brand.id>-omega`), never the website repo the built site is
  // pushed to. Both derive from the one `repo.owner`.
  test('repo: the SOURCE repo, derived through @omega.js/config', () => {
    assert.deepStrictEqual(emit().json.repo, { user: 'Omega-JS-Stack', name: 'contract-omega' }, 'owner from repo.owner, name derived as `<brand.id>-omega`');
    assert.strictEqual(emit({ siteData: { brand: { id: 'contract' } } }).json.repo, null, 'no owner, no repo link: never half a URL');
    assert.strictEqual(emit({ siteData: { repo: { owner: 'Omega-JS-Stack' } } }).json.repo, null, 'and no brand.id is half an address too');
  });

  test('commit: the sha when the consumer is a repo, null when it is not', () => {
    // A repo of the case's own: an installed package sits in a brand's repo, or in none.
    const site = mkTmp('omega-site-repo-');
    const git = (...args) => runOk('git', args, { cwd: site }).trim();
    git('init', '-q');
    git('config', 'user.email', 'manifest@example.com');
    git('config', 'user.name', 'Manifest Test');
    // The developer's own signing and hooks never reach this commit.
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.hooksPath', '/dev/null');
    git('commit', '-q', '--allow-empty', '-m', 'fixture');

    assert.strictEqual(emit({ consumerDir: site }).json.commit, git('rev-parse', '--short', 'HEAD'), 'the commit the site was built from');

    // A tarball install, a CI checkout with no .git, a brand that never ran
    // `git init`: all EXPECTED, so the manifest says null and the build lives.
    const bare = mkTmp('omega-no-git-');
    assert.strictEqual(emit({ consumerDir: bare }).json.commit, null);
    assert.strictEqual(emit().json.commit, null, 'no site folder named, no commit');
  });

  test('the manifest is the ONLY file this writes: /build.js belongs to the engine', () => {
    const { outDir } = emit();

    // One snapshot, one writer: no second `self.OMEGA_BUILD_JSON` file for the
    // service worker, carrying a DIFFERENT shape from the one every page reads.
    assert.deepStrictEqual(fs.readdirSync(outDir), ['build.json']);
  });

  test('the status page reads every manifest field the builder emits', () => {
    const page = fs.readFileSync(path.join(CORE_DIR, 'js', 'pages', 'status', 'index.js'), 'utf8');
    const layout = fs.readFileSync(path.join(BASE_THEME, '_layouts', 'frontend', 'pages', 'status.html'), 'utf8');

    for (const [field, slot] of [
      ['timestamp', 'build-time'],
      ['environment', 'build-environment'],
      ['version', 'build-version'],
      ['theme', 'build-theme'],
      ['packages', 'build-packages'],
      ['repo', 'build-repo'],
      ['commit', 'build-commit'],
    ]) {
      assert.match(page, new RegExp(`data\\.${field}\\b`), `the page JS reads ${field}`);
      assert.match(page, new RegExp(`'#${slot}'`), `the page JS names the #${slot} slot`);
      assert.ok(layout.includes(`id="${slot}"`), `the layout carries the #${slot} slot`);
    }
  });
});
