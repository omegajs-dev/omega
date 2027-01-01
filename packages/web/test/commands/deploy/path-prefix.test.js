/**
 * `omega deploy` AUTOFILLS the base path (`OMEGA_PATH_PREFIX`), so an ordinary
 * gh-pages brand never sees an env var:
 *
 *   brand.url set   → `/` (the CNAME deploy writes cannot carry a path)
 *   brand.url unset → `/<name>/`, the project address's path, where `<name>` is
 *                     the WEBSITE repo (`<brand.id>-<target>`)
 *
 * An explicitly exported value always wins: publisher machinery supplies its
 * own. Normalization stays in src/path-prefix.js, never a second copy.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv } = require('@omega.js/web/test');

const { buildDirectPlan, deployPathPrefix, targetPathPrefix } = require('../../../dist/commands/deploy.js');
const { resolvePathPrefix } = require('../../../dist/path-prefix.js');
const { scaffoldDefaults } = require('../../../dist/scaffold.js');
const { WEB } = require('../../lib/web-target.js');

const quiet = { log() {}, warn() {}, error() {} };

/** A target dir carrying a standalone omega.json5 (the real loader reads it). */
function tmpTarget(config) {
  const dir = mkTmp('omega-deploy-prefix-');
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'omega.json5'), config);
  return dir;
}

// The website repo the prefix derives from is `<brand.id>-<target name>`, and
// the target name comes from the dir a deploy runs in: a standalone project's
// dir names nothing, so it reads the `web` its own scaffold declares.
const TARGETS = { targets: { web: { type: 'web' } } };
const STANDALONE = mkTmp('omega-prefix-standalone-');

// An env that names no prefix and no repo but what `vars` says, whatever the
// machine's shell holds.
const envOf = (vars) => ownEnv({ OMEGA_PATH_PREFIX: undefined, GITHUB_REPOSITORY: undefined, ...vars });

/** The prefix a deploy of the standalone project derives from `config` and `vars`. */
const prefixOf = (config, vars) => deployPathPrefix(config, { env: envOf(vars), cwd: STANDALONE });

describe('deploy-path-prefix', () => {
  test('brand.url set → the domain root: a CNAME cannot carry a path', () => {
    assert.strictEqual(prefixOf({ brand: { id: 'b', url: 'https://omegajs.dev' }, repo: { owner: 'Org' }, ...TARGETS }), '/');
    assert.strictEqual(prefixOf({ brand: { id: 'b', url: 'http://www.example.com/landing' } }), '/');
  });

  test('brand.url unset → the Pages project address, named by the WEBSITE repo', () => {
    assert.strictEqual(prefixOf({ repo: { owner: 'Org' }, brand: { id: 'b' }, ...TARGETS }), '/b-web/');
    assert.strictEqual(prefixOf({ repo: { owner: 'Org' }, brand: { id: 'my-brand' }, ...TARGETS }), '/my-brand-web/', 'the same repo the direct plan pushes to');
    assert.strictEqual(prefixOf({ brand: { id: 'b' }, ...TARGETS }), '/', 'no owner, no repo to name a path with: the domain root');
  });

  // A *.github.io brand.url is the PROJECT ADDRESS, not a custom domain:
  // the path it carries is the mount, so following the deploy's advice cannot
  // move the build to the domain root.
  test('a *.github.io brand.url names its own mount: the path it carries IS the base path', () => {
    assert.strictEqual(prefixOf({ brand: { url: 'https://owner.github.io/workkit' } }), '/workkit/');
    assert.strictEqual(prefixOf({ brand: { id: 'b', url: 'https://owner.github.io/workkit/' }, repo: { owner: 'Org' }, ...TARGETS }), '/workkit/', 'the URL names the mount, not the repo');
    assert.strictEqual(prefixOf({ brand: { id: 'b', url: 'https://owner.github.io' }, repo: { owner: 'Org' }, ...TARGETS }), '/b-web/', 'a bare Pages host names no project: the website repo does');
    assert.strictEqual(prefixOf({ brand: { url: 'https://owner.github.io/workkit' } }, { OMEGA_PATH_PREFIX: '/other' }), '/other', 'an explicit export still wins');
  });

  test('a website\'s own url counts ahead of another brand.url, for the base path and for the address it publishes to', () => {
    const own = 'https://acme.github.io/shop';
    const plan = buildDirectPlan({
      url: own,
      brand: { id: 'acme', url: 'https://acme.test' },
      repo: { owner: 'Acme' },
      targets: { web: { type: 'web', url: own } },
    }, { env: envOf(), cwd: STANDALONE });

    assert.deepStrictEqual([plan.pathPrefix, plan.url], ['/shop/', 'https://acme.github.io/shop/']);
  });

  // GITHUB_REPOSITORY names the repo the RUN checked out (the source monorepo),
  // never the website repo this site is published to, so it never names the
  // mount: a run that read it would mount the build under the source repo's
  // name and 404 every asset.
  test('GITHUB_REPOSITORY names the source repo, so it names nothing here', () => {
    assert.strictEqual(prefixOf({ brand: { id: 'b' }, ...TARGETS }, { GITHUB_REPOSITORY: 'omegajs-dev/b-omega' }), '/');
    assert.strictEqual(prefixOf({ repo: { owner: 'Org' }, brand: { id: 'b' }, ...TARGETS }, { GITHUB_REPOSITORY: 'omegajs-dev/b-omega' }), '/b-web/', 'the website repo names it instead');
    assert.strictEqual(prefixOf({ ...TARGETS }), '/', 'nothing to derive → the domain root, the default prefix');
  });

  test('an explicitly exported OMEGA_PATH_PREFIX wins the autofill; a blank one is unset', () => {
    const project = { repo: { owner: 'Org' }, brand: { id: 'b' }, ...TARGETS };
    assert.strictEqual(prefixOf(project, { OMEGA_PATH_PREFIX: '/workkit' }), '/workkit', 'the publisher value wins');
    assert.strictEqual(prefixOf({ brand: { url: 'https://omegajs.dev' } }, { OMEGA_PATH_PREFIX: '/workkit' }), '/workkit');
    assert.strictEqual(prefixOf(project, { OMEGA_PATH_PREFIX: '/' }), '/', 'an explicit root is a value, not an absence');
    assert.strictEqual(prefixOf(project, { OMEGA_PATH_PREFIX: '   ' }), '/b-web/', 'blank is unset: an empty Actions secret must not suppress the autofill');
    assert.strictEqual(prefixOf(project), '/b-web/');
  });

  test('the value normalizes through resolvePathPrefix, the ONE normalizer', () => {
    assert.strictEqual(prefixOf({ repo: { owner: 'Org' }, brand: { id: '  spaced  ' }, ...TARGETS }), '/spaced-web/');

    // What the build receives is what resolvePathPrefix normalizes: the two agree exactly.
    const derived = prefixOf({ repo: { owner: 'Org' }, brand: { id: 'site' }, ...TARGETS });
    assert.strictEqual(resolvePathPrefix(derived), '/site-web', 'the build mounts the site under /site-web');
    assert.strictEqual(resolvePathPrefix(prefixOf({ brand: { url: 'https://omegajs.dev' } })), '', 'a domain-root deploy runs no prefix pass at all');
  });

  test('targetPathPrefix: the target-dir entry point loads the composed config (the CI lane calls this)', () => {
    const project = tmpTarget("{ brand: { id: 'acme', name: 'Acme' }, repo: { owner: 'Acme-Org' }, targets: { web: { type: 'web' } } }\n");
    assert.strictEqual(targetPathPrefix(project, { env: envOf() }), '/acme-web/', 'no brand.url → the project address of the website repo');

    const domain = tmpTarget("{ brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' }, targets: { web: { type: 'web' } } }\n");
    assert.strictEqual(targetPathPrefix(domain, { env: envOf() }), '/', 'brand.url → the domain root');
    assert.strictEqual(targetPathPrefix(domain, { env: envOf({ OMEGA_PATH_PREFIX: '/workkit' }) }), '/workkit', 'explicit still wins');
  });

  test('the --direct lane sets the variable around the build it runs itself', () => {
    // The plan carries the derived value: the address it publishes to and
    // the path the build mounts under come from the one derivation
    const project = { repo: { owner: 'Org' }, brand: { id: 'b' }, ...TARGETS };
    const planned = (vars) => buildDirectPlan(project, { env: envOf(vars), cwd: STANDALONE }).pathPrefix;
    assert.deepStrictEqual([planned(), planned({ OMEGA_PATH_PREFIX: '/workkit' })], ['/b-web/', '/workkit'], 'the plan derives it');

    const source = fs.readFileSync(path.join(WEB, 'dist', 'commands', 'deploy.js'), 'utf8');
    assert.match(source, /OMEGA_PATH_PREFIX: plan\.pathPrefix/, 'the direct build env carries the plan value');
    assert.match(source, /npm run build -- --cached-only[\s\S]{0,120}env[,:} ]/, 'that env reaches the build exec');
  });

  test('the scaffolded CI workflow derives the same value before its build step', () => {
    const root = mkTmp('omega-deploy-prefix-ci-');
    scaffoldDefaults({ outputDir: root, logger: quiet });

    const workflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'build.yml'), 'utf8');
    assert.match(workflow, /require\('@omega\.js\/web\/deploy'\)\.targetPathPrefix\(\)/, 'CI calls the ONE derivation, not a copy of the rule');
    assert.match(workflow, /OMEGA_PATH_PREFIX=.*>> "\$GITHUB_ENV"/, 'the derived value becomes the job env for the build');
    assert.ok(workflow.indexOf('OMEGA_PATH_PREFIX') < workflow.indexOf('name: Build and deploy'), 'derived BEFORE the build+deploy step that consumes it');
    assert.ok(workflow.indexOf('sfw npm ci') !== -1 && workflow.indexOf('sfw npm ci') < workflow.indexOf('OMEGA_PATH_PREFIX'), 'derived AFTER the install that puts @omega.js/web on disk');
  });

  test('the package exports the deploy module CI requires by name', () => {
    const pkg = require('../../../package.json');
    assert.strictEqual(pkg.exports['./deploy'], './dist/commands/deploy.js', 'the workflow one-liner resolves in a published install');
  });

  // The CI lane calls this REMOTELY to decide where the build mounts, so a config
  // with fatal findings must not quietly yield a base path: the run that consumed
  // it would publish a site mounted from a config nothing reads. It fails where
  // it is called, one step before the build refuses the same file.
  test('targetPathPrefix: a fatal config finding is a refusal, never a base path', () => {
    const broken = tmpTarget("{ brand: { id: 'acme', name: 'Acme' }, payment: { processors: { stripe: {} } }, targets: { web: { type: 'web' } } }\n");

    assert.throws(() => targetPathPrefix(broken, { env: envOf() }), { message: /config\/omega\.json5 is invalid:[\s\S]*payment\.processors\.stripe is not a key the schema declares/ });
    assert.throws(() => targetPathPrefix(broken, { env: envOf({ OMEGA_PATH_PREFIX: '/workkit' }) }), { message: /payment\.processors\.stripe is not a key the schema declares/ }, 'an explicit prefix does not buy a broken config a pass: the build refuses it anyway');
  });
});
