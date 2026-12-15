/**
 * Every suite file runs on a throwaway omega home and Claude config folder of its
 * own, taken by the test door it loads, so no suite has to ask for one.
 *
 * Each suite here is a child whose HOME is a folder the case made, its brand list
 * holding one brand as a developer's does: "the real list" is a file the case owns.
 *
 * Run: npm test -- test/runner/env/temp-home.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, describeRun, writeTree, runKitFixture, machineEnv, seededMachine } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const DOOR = require.resolve('@omega.js/devkit/test');
const CONFIG = require.resolve('@omega.js/config');

/** Whether `inner` sits inside the folder `outer`. */
function isInside(outer, inner) {
  const relative = path.relative(outer, inner);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** A machine of the case's own, its list holding one brand. */
const machine = () => seededMachine('devkit-temp-home-');

/**
 * Run a suite that only loads the door, on `home`, then `body`; it answers what it saw.
 * @param {string} home - The machine's HOME
 * @param {string} [body] - Source run after the door loaded, adding to `seen`
 * @returns {{ home: ?string, claude: ?string, list: object }} Its OMEGA_HOME, CLAUDE_CONFIG_DIR and brand list, plus what `body` added
 */
function suiteOn(home, body = '') {
  const report = path.join(mkTmp('devkit-temp-home-report-'), 'seen.json');
  const script = `
    require(${JSON.stringify(DOOR)});
    const fs = require('node:fs');
    const config = require(${JSON.stringify(CONFIG)});
    const seen = { home: process.env.OMEGA_HOME ?? null, claude: process.env.CLAUDE_CONFIG_DIR ?? null, list: config.readRegistry() };
    ${body}
    fs.writeFileSync(process.argv[1], JSON.stringify(seen));
  `;
  const result = run(process.execPath, ['-e', script, report], { env: machineEnv(home) });
  assert.strictEqual(result.status, 0, describeRun(result));
  return JSON.parse(fs.readFileSync(report, 'utf8'));
}

describe('temp-home', () => {
  test('a suite that only loads the door and records a brand leaves the list under HOME as it was, and its own list holds the brand', () => {
    const { root, home, list, bytes } = machine();
    const brand = path.join(root, 'suite-brand');
    fs.mkdirSync(brand);

    const seen = suiteOn(home, `
      config.recordBrand({ id: 'suite-brand', root: ${JSON.stringify(brand)}, name: 'Suite', url: 'https://suite.example' });
      seen.after = config.readRegistry();
    `);

    assert.deepStrictEqual(fs.readFileSync(list), bytes, 'the list under HOME keeps its bytes');
    assert.strictEqual(seen.after['suite-brand']?.root, brand, 'the suite\'s own list holds the brand');
  });

  test('the suite\'s Claude config folder sits inside its throwaway home, and a program it starts sees both', () => {
    const { home } = machine();

    const seen = suiteOn(home, `
      const { execFileSync } = require('node:child_process');
      const probe = 'process.stdout.write(JSON.stringify([process.env.OMEGA_HOME ?? null, process.env.CLAUDE_CONFIG_DIR ?? null]))';
      seen.program = JSON.parse(execFileSync(process.execPath, ['-e', probe], { encoding: 'utf8' }));
    `);

    assert.ok(seen.home && !isInside(home, seen.home), `the omega home is a throwaway one, not under HOME: ${seen.home}`);
    assert.ok(seen.claude && isInside(seen.home, seen.claude), `CLAUDE_CONFIG_DIR ${seen.claude} sits inside the throwaway home ${seen.home}`);
    assert.deepStrictEqual(seen.program, [seen.home, seen.claude], 'the started program sees both folders');
  });

  test('two suite files of one run each get a home of their own, and both are gone when the files end', () => {
    const { home } = machine();
    const suite = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(DOOR)});

test('notes its home', () => {
  const seen = { home: process.env.OMEGA_HOME ?? null, claude: process.env.CLAUDE_CONFIG_DIR ?? null };
  fs.writeFileSync(path.join(__dirname, path.basename(__filename, '.test.js') + '.json'), JSON.stringify(seen));
});
`;
    const dir = writeTree({ 'first.test.js': suite, 'second.test.js': suite }, 'devkit-temp-home-run-');

    const { status, output } = runKitFixture(dir, [], machineEnv(home));

    assert.strictEqual(status, 0, output);
    const [first, second] = ['first', 'second'].map((name) => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8')));
    assert.ok(first.home && second.home, `each suite ran on a home: ${first.home}, ${second.home}`);
    assert.notStrictEqual(first.home, second.home, 'each suite file has a home of its own');
    for (const seen of [first, second]) {
      assert.strictEqual(fs.existsSync(seen.home), false, `${seen.home} is gone after its file ended`);
    }
  });

  test('a plain runner run starts the suite on an empty list, whatever the list under HOME holds', () => {
    const { home } = machine();

    assert.deepStrictEqual(suiteOn(home).list, {});
  });
});
