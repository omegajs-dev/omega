/**
 * `omega deploy --direct` plan tests: the pure repo/domain derivation.
 *
 * The push target is the WEBSITE repo:
 * `<brand.id>-<target name>` under `repo.owner`, holding the built site alone,
 * so the SOURCE monorepo (`<brand.id>-omega`, where the dispatch lane sends
 * its workflow_dispatch) can stay private. The cname comes from the target's
 * url. The build+push path is exercised live against the playground via the
 * manager's pipeline command, not here.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, mkTmp, ownEnv,
} = require('@omega.js/web/test');

const { buildDirectPlan, pushDist } = require('../../../dist/commands/deploy.js');
const { WEB } = require('../../lib/web-target.js');
// The Pages domain derivation is the config's ONE `pagesHost`: the plan
// and the build both ask it, so this file pins WHAT the lanes do with it and
// packages/config/test/brand/repo.test.js pins the derivation itself.
const { pagesHost } = require('../../../dist/vendor/config/index.js');

// The target NAME is the one thing a plan reads off the filesystem (the
// target's folder inside its brand), so every plan below runs from a real one.
// An env naming no prefix and no repo keeps the machine this runs on out of it.
const NO_ADDRESS = ownEnv(['OMEGA_PATH_PREFIX', 'GITHUB_REPOSITORY']);
const BRAND_ROOT = mkTmp('omega-plan-brand-');
fs.mkdirSync(path.join(BRAND_ROOT, 'config'), { recursive: true });
fs.writeFileSync(path.join(BRAND_ROOT, 'config', 'omega.json5'), '{ brand: { id: "b", name: "B" }, targets: { web: { type: "web" }, admin: { type: "web" } } }');
for (const name of ['web', 'admin']) {
  fs.mkdirSync(path.join(BRAND_ROOT, 'targets', name), { recursive: true });
}

/** Plan options for a target of this brand: its dir names it, its env says nothing. */
const inTarget = (name) => ({ env: NO_ADDRESS, cwd: path.join(BRAND_ROOT, 'targets', name) });

const WEB_TARGET = inTarget('web');
const TARGETS = { web: { type: 'web' }, admin: { type: 'web' } };

describe('deploy-direct', () => {
  // The whole point: the site is pushed to a repo of its own, so nothing
  // about the push depends on what the SOURCE repo is called or who may read it.
  test('direct plan: the push target is the website repo `<brand.id>-<target>`, cname from the target url', () => {
    const plan = buildDirectPlan({
      repo: { provider: 'github', owner: 'Org' },
      brand: { id: 'b', url: 'https://www.example.com/landing' },
      targets: TARGETS,
    }, WEB_TARGET);

    assert.strictEqual(plan.owner, 'Org');
    assert.strictEqual(plan.name, 'b-web', 'the repo name is derived, never typed');
    assert.strictEqual(plan.repo, 'Org/b-web');
    assert.strictEqual(plan.pushUrl, 'https://github.com/Org/b-web.git');
    assert.strictEqual(plan.branch, 'gh-pages');
    assert.strictEqual(plan.cname, 'www.example.com');
  });

  test('direct plan: a custom-domain plan carries the domain root prefix and its CNAME, unchanged', () => {
    const plan = buildDirectPlan({
      repo: { owner: 'Org' },
      brand: { id: 'b', url: 'https://www.example.com' },
      targets: TARGETS,
    }, WEB_TARGET);

    assert.strictEqual(plan.cname, 'www.example.com');
    assert.strictEqual(plan.url, 'https://www.example.com', 'the address the deploy reports');
    assert.strictEqual(plan.pathPrefix, '/', 'a CNAME cannot carry a path, so the build stays at the domain root');
  });

  test('direct plan: NO brand.url → a gh-pages PROJECT site (derived address, no CNAME, the project path as prefix)', () => {
    const plan = buildDirectPlan({
      repo: { owner: 'Omega-JS-Stack' },
      brand: { id: 'omega' },
      targets: TARGETS,
    }, WEB_TARGET);

    assert.strictEqual(plan.repo, 'Omega-JS-Stack/omega-web');
    assert.strictEqual(plan.pushUrl, 'https://github.com/Omega-JS-Stack/omega-web.git');
    assert.strictEqual(plan.branch, 'gh-pages');
    assert.strictEqual(plan.cname, '', 'no custom domain → no CNAME step');
    assert.strictEqual(plan.url, 'https://omega-js-stack.github.io/omega-web/', 'the default project address');
    assert.strictEqual(plan.pathPrefix, '/omega-web/', 'the build mounts everything under the project path');
  });

  // The loader fills an unset brand.url with the Pages address before any plan
  // runs, so a config that reaches the plan without it derives that same address.
  test('direct plan: no brand.url plans the Pages project site from the repo', () => {
    const plan = buildDirectPlan({ repo: { owner: 'Dreamr-Design' }, brand: { id: 'dreamr' }, targets: TARGETS }, WEB_TARGET);

    assert.strictEqual(plan.url, 'https://dreamr-design.github.io/dreamr-web/');
    assert.strictEqual(plan.pathPrefix, '/dreamr-web/');
  });

  // A hand-set Pages address is the value the loader would derive, so it must
  // plan the very same project site: no CNAME, the project path, the same address.
  test('direct plan: a hand-set brand.url equal to the Pages address plans the same project site the loader would derive', () => {
    const plan = buildDirectPlan({
      repo: { owner: 'Omega-JS-Stack' },
      brand: { id: 'omega', url: 'https://omega-js-stack.github.io/omega-web' },
      targets: TARGETS,
    }, WEB_TARGET);

    assert.strictEqual(plan.cname, '', 'still a project site: no CNAME claiming <owner>.github.io');
    assert.strictEqual(plan.pathPrefix, '/omega-web/', 'still mounted under the project path: assets keep resolving');
    assert.strictEqual(plan.url, 'https://omega-js-stack.github.io/omega-web/', 'the same address it published to before');
  });

  test('direct plan: a *.github.io brand.url names the mount, the repo only fills the gaps', () => {
    const plan = buildDirectPlan({
      repo: { owner: 'Omega-JS-Stack' },
      brand: { id: 'omega', url: 'https://omega-js-stack.github.io/workkit/' },
      targets: TARGETS,
    }, WEB_TARGET);

    assert.strictEqual(plan.repo, 'Omega-JS-Stack/omega-web', 'the repo is still the derived one');
    assert.strictEqual(plan.pathPrefix, '/workkit/', 'the path brand.url carries IS the base path');
    assert.strictEqual(plan.url, 'https://omega-js-stack.github.io/workkit/', 'and the address agrees with it');
  });

  test('the deploy path writes a CNAME only for the domain shape, and reports the plan address', () => {
    const source = fs.readFileSync(path.join(WEB, 'dist', 'commands', 'deploy.js'), 'utf8');

    assert.match(source, /if \(plan\.cname\) \{\s*\n\s*fs\.writeFileSync\(path\.join\(dist, 'CNAME'\), plan\.cname\);/, 'the CNAME step is skipped for a project site');
    assert.match(source, /Deployed \u2014 \$\{plan\.url\} serves/, 'the deploy reports the address it published to');
  });

  // The FIRST deploy of a brand creates the gh-pages branch on a repo
  // nothing has configured yet, so the lane that made the branch is the lane that
  // points Pages at it (and at the domain). The manage walk reconciles the same
  // two facts, which is why a machine without `gh` warns instead of failing.
  test('the deploy path configures Pages on what it just pushed', () => {
    const source = fs.readFileSync(path.join(WEB, 'dist', 'commands', 'deploy.js'), 'utf8');

    assert.match(source, /require\('\.\.\/vendor\/devkit\/github-repo\.js'\)\.ensurePages\(\{/,'through the ONE github-repo helper, never a second gh call');
    assert.match(source, /ensurePages\(\{[\s\S]{0,220}owner: plan\.owner,[\s\S]{0,220}branch: plan\.branch,[\s\S]{0,220}cname: plan\.cname/, 'with the repo, branch and domain the push used');
    assert.ok(source.indexOf('pushDist(plan') < source.indexOf('ensurePages('), 'after the push: Pages cannot be configured before the branch exists');
  });

  // The token stays off the push URL: there it would sit in a child's argv
  // (readable machine-wide), in git's error output and in the message
  // `execFileSync` throws, a plaintext credential in any log outside Actions'
  // masking. It reaches git through that one process's config env alone.
  test('the push never carries the token in its argv, and a failure never prints it', async () => {
    const plan = { pushUrl: 'https://github.com/Org/b-web.git', branch: 'gh-pages', repo: 'Org/b-web' };
    const calls = [];

    await pushDist(plan, {
      cwd: '/tmp/dist',
      env: { GH_TOKEN: 'ghs_supersecret' },
      execFn: (file, args, options) => { calls.push({ file, args, options }); return ''; },
    });

    const [call] = calls;
    assert.deepStrictEqual(call.args, ['push', '-q', '-f', 'https://github.com/Org/b-web.git', 'gh-pages'], 'the plain url, no credentials');
    assert.ok(!JSON.stringify(call.args).includes('ghs_supersecret'), 'no argv element carries the token');

    // The credential travels as git config, for this child process only.
    const header = `AUTHORIZATION: basic ${Buffer.from('x-access-token:ghs_supersecret').toString('base64')}`;
    assert.strictEqual(call.options.env.GIT_CONFIG_COUNT, '1');
    assert.strictEqual(call.options.env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
    assert.strictEqual(call.options.env.GIT_CONFIG_VALUE_0, header);

    // A failing push: git's message is rethrown scrubbed, in both the raw form
    // and the base64 the header carries. It rejects, as the real push does.
    const thrown = await pushDist(plan, {
      cwd: '/tmp/dist',
      env: { GH_TOKEN: 'ghs_supersecret' },
      execFn: async () => { throw new Error(`Command failed: git push https://x-access-token:ghs_supersecret@github.com/Org/b-web.git (${header})`); },
    }).catch((error) => error);

    assert.match(thrown.message, /Pushing to Org\/b-web failed/, 'the failure names the repo it was pushing to');
    assert.ok(!thrown.message.includes('ghs_supersecret'), 'the raw token is scrubbed out of the failure');
    assert.ok(!thrown.message.includes(Buffer.from('x-access-token:ghs_supersecret').toString('base64')), 'and so is its base64');
  });

  test('a push a stop ended throws that stop, with its exit code, and not a failed push', async () => {
    const stopped = Object.assign(new Error('stopped by SIGINT'), { stopped: 'SIGINT', exitCode: 130 });

    const thrown = pushDist({ pushUrl: 'https://github.com/Org/b-web.git', branch: 'gh-pages', repo: 'Org/b-web' }, {
      env: {},
      token: 'ghs_supersecret',
      execFn: async () => { throw stopped; },
    });

    await assert.rejects(thrown, (error) => error === stopped);
  });

  // No token around (a developer with neither GH_TOKEN nor `gh auth`): the push
  // runs plainly and git asks for credentials itself.
  test('the push adds no git config when no token resolves', async () => {
    const calls = [];

    await pushDist({ pushUrl: 'https://github.com/Org/b-web.git', branch: 'gh-pages', repo: 'Org/b-web' }, {
      env: {},
      token: null,
      execFn: (file, args, options) => { calls.push(options); return ''; },
    });

    assert.strictEqual(calls[0].env.GIT_CONFIG_COUNT, undefined, 'no half-configured credential env');
    assert.strictEqual(calls[0].env.GIT_CONFIG_VALUE_0, undefined);
  });

  // The OTHER CNAME writer: every production build emits dist/CNAME so both
  // deploy lanes publish it. It asks the same one derivation, so a project site's
  // brand.url can never make a build claim `<owner>.github.io`.
  test('the production build writes a CNAME only for a real custom domain, never *.github.io', () => {
    const source = fs.readFileSync(path.join(WEB, 'dist', 'commands', 'build.js'), 'utf8');

    assert.match(source, /const cname = pagesHost\(siteData, targetNameFromDir\(paths\.root\) \|\| 'web'\);\s*\n\s*if \(cname\) \{/, 'the build asks the ONE derivation whether a custom domain exists');
    assert.strictEqual(pagesHost({ brand: { id: 'b', url: 'https://omega-js-stack.github.io/omega-brand' }, targets: { web: { type: 'web' } } }, 'web'), '', 'so a project-site url writes no CNAME at all');
  });

  // The environment and the git remote both name the repo the checkout
  // SITS IN (the source repo on a runner, the enclosing monorepo in a nested
  // brand). Neither is the website repo, so neither is consulted: a
  // config that names no owner refuses, and says which key to set.
  test('direct plan: a config that names no owner REFUSES, and no ambient repo can stand in', () => {
    const message = (() => {
      try {
        buildDirectPlan({ brand: { id: 'b', url: 'https://x.y' }, targets: TARGETS }, { env: ownEnv({ GITHUB_REPOSITORY: 'Acme/site' }), cwd: WEB_TARGET.cwd });
        return '';
      } catch (error) {
        return error.message;
      }
    })();

    assert.match(message, /repo\.owner/, 'the one key to set is named');
    assert.match(message, /website repo/, 'and what it addresses');
    assert.ok(message.includes('Set repo.owner and brand.id in config/omega.json5: the website repo is <brand.id>-<target name> under that owner.'), 'the shared line names the website role');
    assert.doesNotMatch(message, /GITHUB_REPOSITORY|remote/, 'neither the CI environment nor a git remote is offered: both name the wrong repo');
  });

  test('direct plan: a target the config does not declare refuses, listing the ones it does', () => {
    assert.throws(() => buildDirectPlan({ repo: { owner: 'Org' }, brand: { id: 'b' }, targets: { site: { type: 'web' } } }, WEB_TARGET), { message: /No target "web" is declared[\s\S]*site/ });
  });

  test('direct plan: a second web target pushes to ITS OWN repo, the first untouched', () => {
    const config = {
      repo: { owner: 'Org' },
      brand: { id: 'acme', url: 'https://acme.test' },
      targets: TARGETS,
    };

    // The resolved config's top-level `url` is THIS target's own public url; the
    // loader fills it (a bare `admin: { type: 'web' }` is admin.<brand host>).
    const admin = buildDirectPlan({ ...config, url: 'https://admin.acme.test' }, inTarget('admin'));
    assert.strictEqual(admin.repo, 'Org/acme-admin', 'one repo per web target');
    assert.strictEqual(admin.cname, 'admin.acme.test', 'the gh-pages CNAME names the target host');
    assert.strictEqual(admin.url, 'https://admin.acme.test');
    assert.strictEqual(admin.pathPrefix, '/', 'a custom domain mounts at the root');

    const main = buildDirectPlan(config, WEB_TARGET);
    assert.strictEqual(main.repo, 'Org/acme-web');
    assert.strictEqual(main.cname, 'acme.test', 'the target named for its type is the brand host, unchanged');
  });

  // Through the REAL loader: the resolved url and the target name are
  // what the plan reads, so the two derivations are pinned against a real file.
  test('direct plan: the composed config of a named target resolves to its own host and repo', () => {
    const { loadConfig } = require('../../../dist/vendor/config/index.js');

    const root = mkTmp('omega-deploy-named-');

    fs.mkdirSync(path.join(root, 'config'), { recursive: true });
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), `{
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
  repo: { provider: 'github', owner: 'Acme-Org' },
  targets: { web: { type: 'web' }, admin: { type: 'web' } },
}`);
    for (const dir of ['web', 'admin']) {
      fs.mkdirSync(path.join(root, 'targets', dir), { recursive: true });
      fs.writeFileSync(path.join(root, 'targets', dir, 'package.json'), '{}');
    }

    const planFor = (dir) => {
      const targetDir = path.join(root, 'targets', dir);
      const { config, errors } = loadConfig(targetDir, 'web');
      assert.deepStrictEqual(errors, [], `${dir} config is valid`);
      return { plan: buildDirectPlan(config, { env: NO_ADDRESS, cwd: targetDir }), config };
    };

    const admin = planFor('admin');
    assert.strictEqual(admin.plan.repo, 'Acme-Org/acme-admin');
    assert.strictEqual(admin.plan.cname, 'admin.acme.test');
    assert.strictEqual(pagesHost(admin.config, 'admin'), 'admin.acme.test', "so does `omega build`'s dist/CNAME");

    const main = planFor('web');
    assert.strictEqual(main.plan.repo, 'Acme-Org/acme-web');
    assert.strictEqual(main.plan.cname, 'acme.test');
    assert.strictEqual(main.plan.url, 'https://acme.test');
  });

  // A fatal config finding is a refusal, not a plan: it stops the direct lane
  // before the build, the CNAME write and the push, and it stops a DRY RUN too:
  // a plan printed from a config nothing will read is a lie about what would happen.
  test('deploy --direct: a fatal config finding stops the lane before any deploy work', async (t) => {
    const dir = mkTmp('omega-deploy-invalid-');
    const previous = process.cwd();
    t.after(() => process.chdir(previous));

    // Everything a plan needs IS here (owner + brand.id + brand.url), so the retired
    // key is the only reason to refuse.
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'omega.json5'), `{
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
  repo: { provider: 'github', owner: 'Org' },
  payment: { processors: { stripe: {} } },
  targets: { web: { type: 'web' } },
}`);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'acme-website', private: true }));

    process.chdir(dir);
    await assert.rejects(require('../../../dist/commands/deploy.js')({ direct: true, dryRun: true }), { message: /config\/omega\.json5 is invalid:[\s\S]*payment\.processors\.stripe is not a key the schema declares/ }, 'the findings surface as a thrown fatal, not a silently-ignored array');
  });

  // Both deploy lanes publish a PRODUCTION site, so the config they read is
  // the production one. The overlay that composes is named by the lane, never by
  // the machine, which answers `development` in a terminal.
  test('deploy --direct: the PRODUCTION overlay is the config the lane reads', async (t) => {
    const dir = mkTmp('omega-deploy-overlay-');
    const previous = process.cwd();
    t.after(() => process.chdir(previous));

    // The base is clean and the development overlay is clean, so ONLY the
    // production overlay can produce this refusal.
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'config', 'omega.json5'), `{
  brand: { id: 'acme', name: 'Acme', url: 'https://acme.test' },
  repo: { provider: 'github', owner: 'Org' },
  targets: { web: { type: 'web' } },
}`);
    fs.writeFileSync(path.join(dir, 'config', 'omega.production.json5'), '{ payment: { processors: { stripe: {} } } }');
    fs.writeFileSync(path.join(dir, 'config', 'omega.development.json5'), "{ theme: { id: 'classy' } }");
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'acme-website', private: true }));

    const env = ownEnv({ OMEGA_ENVIRONMENT: undefined, ENVIRONMENT: 'development' });
    process.chdir(dir);

    await assert.rejects(require('../../../dist/commands/deploy.js')({ direct: true, dryRun: true, env }), { message: /config\/omega\.json5 is invalid:[\s\S]*payment\.processors\.stripe is not a key the schema declares/ }, 'the production overlay is a layer of the deploy config, so its retired key refuses the lane');
  });
});
