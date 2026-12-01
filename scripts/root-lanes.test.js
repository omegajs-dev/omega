/**
 * root-lanes.js tests: the root run's lanes narrow to the packages lane on a
 * CI run, keep every lane otherwise, and each lane names a real root script.
 * Run: npx workkit test scripts/root-lanes.test.js
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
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
    expect(lanesFor({ CI: 'true' })).toStrictEqual(['npm run test:packages']);
  });

  test('root-lanes: GITHUB_ACTIONS set with no CI runs the packages lane alone', () => {
    expect(lanesFor({ GITHUB_ACTIONS: 'true' })).toStrictEqual(['npm run test:packages']);
  });

  test('root-lanes: CI unset or empty runs the packages lane first, then every emulator lane', () => {
    expect(lanesFor({})).toStrictEqual(EVERY_LANE);
    expect(lanesFor({ CI: '' })).toStrictEqual(EVERY_LANE);
  });

  test('root-lanes: every lane runs a script the root package.json defines', () => {
    const { scripts } = JSON.parse(fs.readFileSync(ROOT_PACKAGE, 'utf8'));

    for (const lane of LANES) {
      const name = lane.match(/^npm run (\S+)$/)?.[1];
      expect(name, `"${lane}" is not an npm run command`).toBeDefined();
      expect(scripts, `"${lane}" names no root script`).toHaveProperty([name]);
    }
  });
});
