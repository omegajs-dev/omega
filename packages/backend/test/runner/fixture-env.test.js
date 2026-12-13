/**
 * Test: the self-test fixture's `.env` seeding (`ensureFixtureEnv`), and its
 * dep links (`linkFixtureDeps`), which a fixture inside the package never gets.
 *
 * The seeder appends every env-schema REQUIRED key the fixture's `.env` does
 * not already set, and "already set" is what dotenv reads, the reader every
 * OMEGA loader uses, so a value in a form another reader skips is never
 * duplicated. Offline by construction: a temp fixture, only the seeder runs.
 *
 * Run (from packages/backend): npm test -- test/runner/fixture-env.test.js
 */
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const jetpack = require('fs-jetpack');

const TestCommand = require('../../dist/cli/commands/test.js');
const { baseMissingKeys } = require('../../dist/vendor/config/index.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

// The package's gitignored scratch folder: a fixture made here sits inside the package.
const PACKAGE_TEMP = path.resolve(__dirname, '..', '..', '.temp');

/** Run the seeder against a temp fixture holding `existing` (null: no .env). */
function seed(existing) {
  const fixture = mkTmp('omega-fixture-env-');
  const envPath = path.join(fixture, '.env');
  if (existing !== null) jetpack.write(envPath, existing);

  new TestCommand({ firebaseProjectPath: fixture, argv: {}, options: {} }).ensureFixtureEnv(fixture);
  return { fixture, envPath };
}

describe('the self-test fixture .env seeding', () => {
  test('a-required-key-set-in-a-quote-wrapped-form-is-not-duplicated', () => {
    // dotenv reads `""wrapped""` as `"wrapped"`; util.parseEnv reads it empty
    const { fixture, envPath } = seed('OMEGA_ADMIN_KEY=""wrapped""\n');
    try {
      const content = jetpack.read(envPath);
      assert.strictEqual(content.match(/^\s*(?:export\s+)?OMEGA_ADMIN_KEY\s*=/gm).length, 1);
      assert.strictEqual(dotenv.parse(content).OMEGA_ADMIN_KEY, '"wrapped"');
    } finally {
      jetpack.remove(fixture);
    }
  });

  test('every-required-key-reads-back-through-dotenv-after-the-run', () => {
    const { fixture, envPath } = seed(null);
    try {
      const read = dotenv.parse(jetpack.read(envPath));
      for (const { key } of baseMissingKeys({}, { target: 'backend', verb: 'start' })) {
        assert.ok(read[key], `${key} is not set after the run`);
      }
    } finally {
      jetpack.remove(fixture);
    }
  });

  test('a-second-run-changes-nothing', () => {
    const { fixture, envPath } = seed('MINE="keep"\n');
    try {
      const first = jetpack.read(envPath);
      new TestCommand({ firebaseProjectPath: fixture, argv: {}, options: {} }).ensureFixtureEnv(fixture);
      assert.strictEqual(jetpack.read(envPath), first);
    } finally {
      jetpack.remove(fixture);
    }
  });
});

describe('the self-test fixture dep links', () => {
  test('a link of a fixture inside the package plants no link', () => {
    fs.mkdirSync(PACKAGE_TEMP, { recursive: true });
    const fixture = fs.mkdtempSync(path.join(PACKAGE_TEMP, 'fixture-links-'));
    jetpack.write(path.join(fixture, 'package.json'), { name: 'backend-fixture' });
    try {
      const unlink = new TestCommand({ firebaseProjectPath: fixture, argv: {}, options: {} }).linkFixtureDeps(fixture);
      const planted = fs.existsSync(path.join(fixture, 'node_modules'));
      unlink();
      assert.strictEqual(planted, false, 'a link back to the package is a cycle a recursive walk loops on');
    } finally {
      jetpack.remove(fixture);
    }
  });
});
