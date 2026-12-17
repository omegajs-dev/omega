/**
 * The package's own `omega test` takes a throwaway omega home in its verb, before
 * the runner starts, whatever the list under HOME holds: its suites start on a
 * copy of that verb's empty brand list, and what a suite starts sees the same
 * folders. The own run is the real verb on a copy of the package (its package.json,
 * its dist and one suite of the case's), run on a machine whose HOME the case made.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  describe, test, writeTree, runTestVerb, machineEnv, seededMachine, marksOf, VERB_TIMEOUT, VERB_CASE_TIMEOUT,
} = require('@omega.js/extension/test');
const { PACKAGE_ROOT } = require('../../../lib/_extension-target.js');

// The monorepo's installed modules, which the copy's dist resolves its own through.
const ROOT_MODULES = path.join(PACKAGE_ROOT, '..', '..', 'node_modules');
const CONFIG = path.join(PACKAGE_ROOT, 'dist', 'vendor', 'config', 'index.js');
const SUITE_FILE = 'test/home/own-home.test.js';
const CASE = 'notes its home';
const skip = fs.existsSync(ROOT_MODULES) ? false : 'needs the monorepo\'s root node_modules, which an installed package has not';

// The case's suite: it writes the home it runs on, its list, and what a program it starts sees.
const SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('@omega.js/extension/test');
const { readRegistry } = require(${JSON.stringify(CONFIG)});

test(${JSON.stringify(CASE)}, () => {
  const probe = 'process.stdout.write(JSON.stringify([process.env.OMEGA_HOME ?? null, process.env.CLAUDE_CONFIG_DIR ?? null]))';
  const seen = {
    home: process.env.OMEGA_HOME ?? null,
    claude: process.env.CLAUDE_CONFIG_DIR ?? null,
    list: Object.keys(readRegistry()),
    started: JSON.parse(execFileSync(process.execPath, ['-e', probe], { encoding: 'utf8' })),
  };
  fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify(seen));
});
`;

/** A copy of the package whose own `test/` holds the case's suite alone. */
function ownPackage() {
  const dir = writeTree({ [SUITE_FILE]: SUITE }, 'extension-own-home-');
  fs.cpSync(path.join(PACKAGE_ROOT, 'package.json'), path.join(dir, 'package.json'));
  fs.cpSync(path.join(PACKAGE_ROOT, 'dist'), path.join(dir, 'dist'), { recursive: true });
  fs.symlinkSync(ROOT_MODULES, path.join(dir, 'node_modules'), 'junction');
  return dir;
}

describe('the package\'s own run', { skip }, () => {
  test('the verb, its suites and what they start are on a throwaway home, never the one under HOME', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const { home, list, bytes } = seededMachine('extension-own-home-machine-');
    const dir = ownPackage();

    const run = await runTestVerb(path.join(dir, 'dist', 'cli-run.js'), dir, [SUITE_FILE], { env: machineEnv(home, { NO_COLOR: '1' }), timeout: VERB_TIMEOUT });

    assert.strictEqual(run.timedOut, false, run.output);
    assert.ok(marksOf(run.output, SUITE_FILE).includes(`✓ ${CASE}`), run.output);
    const seen = JSON.parse(fs.readFileSync(path.join(dir, 'test', 'home', 'seen.json'), 'utf8'));
    assert.ok(seen.home && !seen.home.startsWith(home), `the suite's home is a throwaway one, not under HOME: ${seen.home}`);
    assert.deepStrictEqual(seen.list, [], 'the suite\'s list copies the verb\'s, which starts empty');
    assert.deepStrictEqual(seen.started, [seen.home, seen.claude], 'a program the suite starts sees both folders');
    assert.deepStrictEqual(fs.readFileSync(list), bytes, 'the list under HOME keeps its bytes');
  });
});
