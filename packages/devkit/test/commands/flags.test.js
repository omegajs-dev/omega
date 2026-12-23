/**
 * The flags that take no value, across all five CLIs: each has one home, and
 * two of them are the two switches. `--dry-run` shows the plan on a verb that
 * acts by default, `--execute` does the work on a verb that reports by default.
 * No other spelling of either side is declared. The lists are the real exports.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const path = require('path');

const { SHARED_SWITCHES } = require('../../src/argv.js');
const { VERBS } = require('../../src/verbs.js');

const PACKAGES = path.join(__dirname, '..', '..', '..');

const TABLES = {
  '@omega.js/manager': require(path.join(PACKAGES, 'manager', 'src', 'cli-run.js')).BOOLEAN_FLAGS,
  '@omega.js/web': require(path.join(PACKAGES, 'web', 'src', 'cli-run.js')).BOOLEAN_FLAGS,
  '@omega.js/backend': require(path.join(PACKAGES, 'backend', 'src', 'cli', 'flags.js')).BOOLEAN_FLAGS,
  '@omega.js/desktop': require(path.join(PACKAGES, 'desktop', 'src', 'cli-run.js')).BOOLEAN_FLAGS,
  '@omega.js/extension': require(path.join(PACKAGES, 'extension', 'src', 'cli-run.js')).BOOLEAN_FLAGS,
};

// Words that are no spelling of the two switches
const RETIRED = ['apply', 'write', 'check'];

describe('flags', () => {
  test('flags: each flag that takes no value has one home: one CLI, the shared list, or a verb that takes a path', () => {
    const pathVerbs = [...new Set(VERBS.flatMap((verb) => verb.paths?.switches ?? []))];
    const homes = new Map();
    for (const [home, flags] of Object.entries({ ...TABLES, shared: SHARED_SWITCHES, 'path verbs': pathVerbs })) {
      for (const flag of flags) homes.set(flag, [...(homes.get(flag) ?? []), home]);
    }
    assert.deepStrictEqual([...homes].filter(([, declaring]) => declaring.length > 1), []);
  });

  test('flags: no list declares another spelling of --dry-run or --execute', () => {
    for (const [home, flags] of Object.entries({ ...TABLES, shared: SHARED_SWITCHES })) {
      assert.ok(Array.isArray(flags), `${home} exports its list`);
      for (const flag of RETIRED) {
        assert.ok(!flags.includes(flag), `${home} declares --${flag}: the switches are --dry-run and --execute only`);
      }
    }
  });

  test('flags: --execute is the manager\'s alone (migrate and the --migration lane report by default)', () => {
    const declaring = Object.keys(TABLES).filter((cli) => TABLES[cli].includes('execute'));
    assert.deepStrictEqual(declaring, ['@omega.js/manager']);
  });

  test('flags: --dry-run is shared by every CLI (each owns a verb that acts by default and plans under it)', () => {
    // `update` is owned by all five, and each honors --dry-run for it
    assert.ok(SHARED_SWITCHES.includes('dry-run'));
  });
});
