/**
 * root-lanes.js tests: the root run's lanes narrow to the packages lane on a
 * CI run, keep every lane otherwise, and each lane names a real root script.
 * Run: npx workkit test scripts/root-lanes.test.js
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { LANES, lanesFor } = require('./root-lanes');

const ROOT_PACKAGE = path.join(__dirname, '..', 'package.json');

const EVERY_LANE = [
  'npm run test:packages',
  'npm run test:corpus',
  'npm run test:e2e',
  'npm run test:e2e-extension',
  'npm run test:e2e-desktop',
  'npm run test:verts',
  'npm run test:auth',
  'npm run test:flows',
  'npm run test:journey',
];

describe('root-lanes', () => {
  test('root-lanes: CI set runs the packages lane alone, no emulator lane', () => {
    assert.deepStrictEqual(lanesFor({ CI: 'true' }), ['npm run test:packages']);
  });

  test('root-lanes: GITHUB_ACTIONS set with no CI runs the packages lane alone', () => {
    assert.deepStrictEqual(lanesFor({ GITHUB_ACTIONS: 'true' }), ['npm run test:packages']);
  });

  test('root-lanes: CI unset or empty runs the packages lane first, then every emulator lane', () => {
    assert.deepStrictEqual(lanesFor({}), EVERY_LANE);
    assert.deepStrictEqual(lanesFor({ CI: '' }), EVERY_LANE);
  });

  test('root-lanes: every lane runs a script the root package.json defines', () => {
    const { scripts } = JSON.parse(fs.readFileSync(ROOT_PACKAGE, 'utf8'));

    for (const lane of LANES) {
      const name = lane.match(/^npm run (\S+)$/)?.[1];
      assert.notStrictEqual(name, undefined, `"${lane}" is not an npm run command`);
      assert.ok(Object.hasOwn(scripts, name), `"${lane}" names no root script`);
    }
  });
});
