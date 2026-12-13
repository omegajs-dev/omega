/**
 * env-names ratchet: ONE name says a test run is on, `OMEGA_ENVIRONMENT=testing`,
 * read by `isTesting()`.
 *
 * The three retired names (`OMEGA_TEST_MODE`, `OMEGA_TEST_RUNNER`, `OMEGA_CASE_RUNNER`)
 * stay out of code and docs. Every file in `SCOPES` is read; a retired name may appear
 * only in a file the allow-list names, and the list is empty. The register of retired
 * shapes and the three tests proving a retired name is ignored name them for good: they
 * stand outside it. The kit's four retired deadline names are held out of the whole tree.
 *
 * Run: npm test -- scripts/env-names.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SELF = path.relative(ROOT, __filename);

const RETIRED = /\bOMEGA_(?:TEST_MODE|TEST_RUNNER|CASE_RUNNER)\b/;

const RETIRED_TIMEOUTS = /\b(?:SPAWN|CASE|SUITE|TEST)_DEADLINE\b/;

const SCOPES = ['packages/*/src/**', 'packages/*/test/**', 'packages/*/README.md', 'scripts/*.js', 'brands/*/test/**', 'test/**', 'docs/**'];

// The register of retired shapes names them by design, the exemption config's
// repo.owner ratchet makes too, and the tests proving a retired name is ignored
// set one on purpose; none is a file waiting on a group.
const STANDING = new Set([
  'docs/shared/breaking-changes.md',
  'packages/config/test/env/cascade.test.js',
  'packages/monitoring/test/env.test.js',
  'packages/backend/test/runtime/environment.test.js',
]);

// Empty by design: every group has converted its files. A line here would be a
// file waiting on a conversion, and none is owed.
const ALLOWED = new Set([]);

// Every tracked or new file under the pathspecs, through git so ignored build output
// and self-referencing node_modules links are never walked.
function scannedFiles(pathspecs) {
  return trackedFiles(ROOT, pathspecs)
    .filter((file) => file !== SELF)
    .filter((file) => !file.split('/').some((part) => part === 'node_modules' || part === 'dist'))
    .filter((file) => fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile());
}

function namesRetired(file) {
  return RETIRED.test(fs.readFileSync(path.join(ROOT, file), 'utf8'));
}

describe('env-names', () => {
  test('the pattern catches each retired name and nothing that merely shares a prefix', () => {
    for (const name of ['OMEGA_TEST_MODE', 'OMEGA_TEST_RUNNER', 'OMEGA_CASE_RUNNER']) {
      assert.match(`process.env.${name} = '1';`, RETIRED, name);
    }
    assert.doesNotMatch("process.env.OMEGA_ENVIRONMENT = 'testing';", RETIRED);
    assert.doesNotMatch('OMEGA_TEST_MODES OMEGA_CASE_RUNNERS', RETIRED);
  });

  test('no file outside the allow-list names a retired test env name', () => {
    const offenders = scannedFiles(SCOPES.map((glob) => `:(glob)${glob}`))
      .filter((file) => !STANDING.has(file) && !ALLOWED.has(file))
      .filter(namesRetired);

    assert.deepStrictEqual(offenders, [], `these files name OMEGA_TEST_MODE, OMEGA_TEST_RUNNER or OMEGA_CASE_RUNNER; set and read OMEGA_ENVIRONMENT=testing / isTesting() instead:\n  ${offenders.join('\n  ')}`);
  });

  test('no file but the changelog and the register of retired shapes names a retired kit deadline', () => {
    const offenders = scannedFiles(['.'])
      .filter((file) => !['CHANGELOG.md', 'docs/shared/breaking-changes.md'].includes(file))
      .filter((file) => RETIRED_TIMEOUTS.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));

    assert.deepStrictEqual(offenders, [], `these files name a retired kit deadline; take SPAWN_TIMEOUT, CASE_TIMEOUT or SUITE_TIMEOUT from the test door, or set WORKKIT_SUITE_TIMEOUT in ms:\n  ${offenders.join('\n  ')}`);
  });

  test('every allow-list entry still names one, so a converted file leaves the list', () => {
    const stale = [...ALLOWED].filter((file) => !fs.existsSync(path.join(ROOT, file)) || !namesRetired(file));

    assert.deepStrictEqual(stale, [], `these allow-list entries name no retired env name any more; delete their lines:\n  ${stale.join('\n  ')}`);
  });
});
