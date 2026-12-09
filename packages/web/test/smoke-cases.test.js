/**
 * `smokeCases()` from @omega.js/web/test: the five smoke checks a brand's
 * scaffolded `test/smoke.test.js` registers, run as that file runs, against a
 * real production build of a fixture target and against copies of it broken one way each.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, before, run, runOk, mkTmp, seeded, SPAWN_DEADLINE } = require('@omega.js/web/test');
const { webTarget, childEnv, CLI_RUN } = require('./lib/web-target.js');

const DOOR = require.resolve('@omega.js/web/test');

// A production build takes several spawn deadlines on a loaded pool.
const BUILD_DEADLINE = SPAWN_DEADLINE * 4;

const SMOKE = {
  pages: 'the build wrote pages',
  notFound: '404.html renders through the theme root layout',
  bundle: "the manifest's js.main bundle exists",
  links: 'every internal link resolves',
  audit: 'the built output audits clean',
};

// The fixture target, built once per process by the real build verb, copied whole per case.
const built = seeded((dir) => {
  fs.cpSync(webTarget({}, 'omega-web-smoke-fixture-'), dir, { recursive: true });
  runOk(process.execPath, [CLI_RUN, 'build'], { cwd: dir, env: childEnv(), deadline: BUILD_DEADLINE });
});

// A copy of the built fixture holding the scaffold's one-call smoke suite, as a brand's target holds it.
function site() {
  const dir = mkTmp('omega-web-smoke-cases-');
  built(dir);
  fs.mkdirSync(path.join(dir, 'test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test', 'smoke.test.js'), `require(${JSON.stringify(DOOR)}).smokeCases();\n`);
  return dir;
}

// The smoke suite run alone in <dir>, as its own process, each case's outcome read off Node's TAP report.
function runSmoke(dir) {
  const result = run(process.execPath, ['--test-reporter=tap', path.join('test', 'smoke.test.js')], {
    cwd: dir,
    env: childEnv(),
  });
  const lines = result.stdout.split('\n').map((line) => line.trim());
  const outcome = (name) => {
    const line = lines.find((each) => /^(not )?ok \d+ - /.test(each) && each.endsWith(` - ${name}`));
    if (!line) return 'missing';
    return line.startsWith('not ok') ? 'fail' : 'pass';
  };
  return { ...result, outcome };
}

// Every smoke case's outcome, by name, in the order SMOKE lists them.
const outcomes = (result) => Object.fromEntries(Object.values(SMOKE).map((name) => [name, result.outcome(name)]));

// Every smoke case passing, but the one named <failing>.
const allPassBut = (failing) => Object.fromEntries(Object.values(SMOKE).map((name) => [name, name === failing ? 'fail' : 'pass']));

describe('smokeCases', () => {
  // The first build pays its cost here, under the build's own deadline, never a case's.
  before(() => built(mkTmp('omega-web-smoke-seed-')), { timeout: BUILD_DEADLINE });

  test('against a built fixture site, every smoke case passes', () => {
    const result = runSmoke(site());

    assert.deepStrictEqual(outcomes(result), allPassBut(null), result.output);
    assert.strictEqual(result.status, 0, result.output);
  });

  test('a broken internal link fails the link case by its URL, and only that case', () => {
    const dir = site();
    fs.appendFileSync(path.join(dir, 'dist', 'about.html'), '<a href="/no-such-page">Nowhere</a>');

    const result = runSmoke(dir);

    assert.deepStrictEqual(outcomes(result), allPassBut(SMOKE.links), result.output);
    assert.ok(result.output.includes('/no-such-page'), result.output);
    assert.notStrictEqual(result.status, 0, result.output);
  });

  test('a js.main bundle missing from dist fails the bundle case, and only that case', () => {
    const dir = site();
    // The manifest names a bundle the build never wrote; the pages keep their real script, so every link still resolves.
    const file = path.join(dir, '.omega', 'asset-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...manifest, js: { ...manifest.js, main: '/assets/js/main-NEVER-BUILT.js' } }));

    const result = runSmoke(dir);

    assert.deepStrictEqual(outcomes(result), allPassBut(SMOKE.bundle), result.output);
    assert.notStrictEqual(result.status, 0, result.output);
  });
});
