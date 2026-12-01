/**
 * Test-script wiring pin: a package on the kit's runner, like the `test:packages`
 * lane's `scripts/` command, runs `workkit test`; any other runs devkit's `cli.js`,
 * and none spells `node --test`.
 */

// Console bytes on a suite's result pipe can end its file under node 24. A suite
// on the kit's runner is guarded because it loads the door, `@omega.js/devkit/test`,
// which applies the stdout guard.

// The four frameworks are own entries: their `test` script runs the package's own
// CLI file (its `omega test`), never devkit's cli.js, and spells no `--test`.
const { describe, test, expect } = require('@omega.js/devkit/test');
const path = require('path');
const jetpack = require('fs-jetpack');

const ROOT = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');
const CLI = path.join(PACKAGES_DIR, 'devkit', 'src', 'test', 'cli.js');

// The packages whose `test` script is their own CLI file's `omega test`.
const OWN_ENTRY = ['web', 'backend', 'desktop', 'extension'];

// The packages already on the kit's runner, and the one script that starts it.
const ON_THE_KIT = ['account', 'analytics', 'client', 'config', 'devkit', 'manager', 'mcp-router', 'monitoring', 'template-kit'];
const KIT_RUN = 'workkit test';
// A package that builds first runs its own prepare step ahead of the runner.
const KIT_RUNS = [KIT_RUN, `npm run prepare && ${KIT_RUN}`];

// The runner flag itself, not its `--test-timeout`/`--test-concurrency` kin.
const RUNS_NODE_TEST = /(^|\s)--test(\s|$)/;

/** Every package dir name with a manifest, from a flat listing (a tree walk can hit dist symlink loops). */
function packageNames() {
  return jetpack.list(PACKAGES_DIR)
    .filter((name) => jetpack.exists(path.join(PACKAGES_DIR, name)) === 'dir')
    .filter((name) => jetpack.exists(path.join(PACKAGES_DIR, name, 'package.json')) === 'file')
    .sort();
}

/** A package's manifest. */
function manifest(name) {
  return JSON.parse(jetpack.read(path.join(PACKAGES_DIR, name, 'package.json')));
}

/** A package's `test` script, or undefined. */
function testScript(name) {
  return manifest(name).scripts?.test;
}

/** Whether a package's command runs its own CLI file: a token that resolves, from its dir, to its `./cli` export. */
function runsOwnCli(name, command) {
  const dir = path.join(PACKAGES_DIR, name);
  const cli = manifest(name).exports?.['./cli'];
  return Boolean(cli) && command.split(/\s+/).some((token) => path.resolve(dir, token) === path.resolve(dir, cli));
}

/** Whether a command runs the devkit runner: a token that resolves, from `dir`, to its cli. */
function runsCli(dir, command) {
  return command.split(/\s+/).some((token) => path.resolve(dir, token) === CLI);
}

describe('stdout-guard-wiring', () => {
  test('every package test script runs the devkit runner and spells no --test, apart from the listed own entries and the packages on the kit\'s runner, whose script is workkit test', () => {
    const offenders = [];
    for (const name of packageNames().filter((entry) => !OWN_ENTRY.includes(entry))) {
      const command = testScript(name);
      if (!command) offenders.push(`packages/${name}: no test script`);
      else if (ON_THE_KIT.includes(name) ? !KIT_RUNS.includes(command) : !runsCli(path.join(PACKAGES_DIR, name), command) || RUNS_NODE_TEST.test(command)) offenders.push(`packages/${name}: ${command}`);
    }

    expect(offenders, `these test scripts run neither packages/devkit/src/test/cli.js alone nor, on the kit, ${KIT_RUN}:\n  ${offenders.join('\n  ')}`).toStrictEqual([]);
  });

  test('every own entry\'s test script runs its own CLI file, never the devkit cli, and spells no --test', () => {
    const names = packageNames();
    const offenders = [];
    for (const name of OWN_ENTRY) {
      const command = names.includes(name) ? testScript(name) : undefined;
      if (!command) offenders.push(`packages/${name}: no package, or no test script`);
      else if (!runsOwnCli(name, command) || runsCli(path.join(PACKAGES_DIR, name), command) || RUNS_NODE_TEST.test(command)) offenders.push(`packages/${name}: ${command}`);
    }

    expect(offenders, `these own entries do not run their own CLI file alone:\n  ${offenders.join('\n  ')}`).toStrictEqual([]);
  });

  test('the root test:packages lane runs scripts/ through the kit\'s runner and spells no --test', () => {
    const lane = JSON.parse(jetpack.read(path.join(ROOT, 'package.json'))).scripts['test:packages'];
    // `node scripts/lane.js <label> "<command>" ...`: the first quoted command is the scripts/ run
    const command = (lane.match(/"([^"]*)"/) || [])[1] || '';

    expect(command, `test:packages does not run scripts/ through the kit's runner: ${command}`).toBe(`${KIT_RUN} scripts`);
  });
});
