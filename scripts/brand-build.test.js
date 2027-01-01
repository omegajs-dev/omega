/**
 * brand-build.js tests: whether a brand was built green after a commit, read from the log that
 * `omega build` leaves at its root.
 *
 * Every case has a brand of its own, and its log comes from the real walk over its targets, the
 * runner alone a stand-in.
 *
 * Run: npm test -- scripts/brand-build.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, seeded, ownEnv } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const buildCommand = require('../packages/manager/src/commands/build.js');
const { discoverTargets } = require('../packages/manager/src/lib/brand.js');
const { stageTargets, runFanout } = require('../packages/manager/test/lib/fanout-walk.js');
const { commitIn, newRepo } = require('./brand-check-fixtures.js');
const { buildState } = require('./brand-build.js');

const PAGE = 'targets/web/src/pages/index.md';
const MINUTE = 60000;

// ─── Fixtures ────────────────────────────────────────────────────────────────

const seedBrand = seeded((dir) => {
  stageTargets(dir, { web: { type: 'web' }, backend: { type: 'backend' } });
  newRepo(dir, {
    'package.json': { name: 'fixture-brand', private: true, workspaces: ['targets/*'] },
    '.gitignore': 'node_modules/\ndist/\nlogs/\n',
    'CHANGELOG.md': '# Changelog\n',
    'docs/next-deploy.md': '# Next deploy\n',
    [PAGE]: '# Home\n',
  });
});

/** A moment as git writes the time of a commit, in the zone so many hours from UTC. */
function commitTime(ms, hours) {
  const zone = `${hours < 0 ? '-' : '+'}${String(Math.abs(hours)).padStart(2, '0')}:00`;
  return `${new Date(ms + hours * 60 * MINUTE).toISOString().slice(0, 19)}${zone}`;
}

/** A case's own brand of a website and a backend: its build, a change after it, and what the check says of it. */
function brandOf(t, env = ownEnv()) {
  const root = mkTmp('omega-brand-build-');
  seedBrand(root);
  const log = path.join(root, 'logs', 'build.log');
  const EARLIER = commitTime(Date.now() - MINUTE, 14);
  // The clock of a file moves in steps, so the change is dated a second after the log
  const dateAfter = (file) => {
    const later = new Date(fs.statSync(log).mtimeMs + 1000);
    fs.appendFileSync(file, 'One line more.\n');
    fs.utimesSync(file, later, later);
  };

  return {
    root,
    build: (options, seams) => runFanout(t, buildCommand, root, options, seams),
    dateAfter,
    changeAfter: (file) => dateAfter(path.join(root, file)),
    // The brand names its company, and all of its folder is committed
    joins(id) {
      const config = path.join(root, 'config', 'omega.json5');
      jetpack.write(config, { ...jetpack.read(config, 'json'), company: { id } });
      commitIn(root, {});
    },
    state: (since = EARLIER) => buildState(root, { since, targets: discoverTargets(root, { env }), env }),
  };
}

// ─── The log ─────────────────────────────────────────────────────────────────

describe('brand-build: the log of the build', () => {
  test('a brand with no log was never built', (t) => {
    assert.strictEqual(brandOf(t).state(), 'never built');
  });

  test('a log from before the commit says so, and one from after it with both targets passed is green, whatever zone git wrote', async (t) => {
    const brand = brandOf(t);
    await brand.build();

    assert.match(brand.state(commitTime(Date.now() + MINUTE, -12)), /^built before \S/);
    assert.strictEqual(brand.state(commitTime(Date.now() - MINUTE, 14)), null);
  });

  test('a target that failed is named with a log to read', async (t) => {
    const brand = brandOf(t);
    await brand.build({}, { fail: ['backend'] });

    assert.match(brand.state(), /^backend failed to build, see \S*build\.log$/);
  });

  test('a target that is not in the log was not built', async (t) => {
    const brand = brandOf(t);
    await brand.build({ target: 'web' });

    assert.strictEqual(brand.state(), 'backend was not built');
  });

  test('a log with no summary: its build did not end', async (t) => {
    const brand = brandOf(t);
    await brand.build({}, { stop: ['web'] });

    assert.strictEqual(brand.state(), 'its build did not end');
  });

  test('a dry run built nothing', async (t) => {
    const brand = brandOf(t);
    await brand.build({ 'dry-run': true, dryRun: true });

    assert.match(brand.state(), /^(?:never built|(?:backend|web) was not built)$/);
  });
});

// ─── After the build ─────────────────────────────────────────────────────────

describe('brand-build: a file that changed after the build', () => {
  test('a page that changed, and a new one, is named, one of a website\'s own docs too', async (t) => {
    for (const file of [PAGE, 'targets/web/src/pages/about.md', 'targets/web/src/pages/docs/install.md']) {
      const brand = brandOf(t);
      fs.mkdirSync(path.join(brand.root, path.dirname(file)), { recursive: true });
      await brand.build();
      brand.changeAfter(file);

      assert.strictEqual(brand.state(), `${file} changed after the build`);
    }
  });

  test('a CHANGELOG.md and a file in docs/ leave the build green, the brand\'s and a target\'s', async (t) => {
    const brand = brandOf(t);
    fs.mkdirSync(path.join(brand.root, 'targets', 'web', 'docs'));
    await brand.build();
    for (const file of ['CHANGELOG.md', 'targets/web/CHANGELOG.md', 'docs/next-deploy.md', 'targets/web/docs/notes.md']) brand.changeAfter(file);

    assert.strictEqual(brand.state(), null);
  });

  test('code its company shares with its backend is named, in the company\'s own repo and for each of its brands', async (t) => {
    const SHARED = 'company/targets/backend/src/routes/articles/get.js';
    const home = mkTmp('omega-brand-build-home-');
    const env = ownEnv({ OMEGA_HOME: home });
    const parent = brandOf(t, env);
    const child = brandOf(t, env);
    jetpack.write(path.join(home, 'brands.json'), { parent: { root: parent.root, name: 'Parent', url: 'https://parent.example' } });
    jetpack.write(path.join(parent.root, SHARED), 'export default () => 1;\n');
    parent.joins('self');
    child.joins('parent');
    for (const brand of [parent, child]) {
      await brand.build();
      assert.strictEqual(brand.state(), null);
    }

    // The build of the child is the later one, so the change is dated after both
    child.dateAfter(path.join(parent.root, 'company/targets/backend/README.md'));
    assert.deepStrictEqual([parent.state(), child.state()], [null, null], 'a file beside the shared code is in no build');
    child.dateAfter(path.join(parent.root, SHARED));
    assert.deepStrictEqual([parent.state(), child.state()], [`${SHARED} changed after the build`, `${path.join(parent.root, SHARED)} changed after the build`]);
  });

  test('a file the build itself wrote leaves it green', async (t) => {
    const brand = brandOf(t);
    await brand.build({}, { during: (name) => jetpack.write(path.join(brand.root, 'targets', name, 'src', 'written.json'), { by: name }) });

    assert.strictEqual(brand.state(), null);
  });
});
