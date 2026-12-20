/**
 * Deploy record: brand-root-resolved `<target>` under the `deploy`
 * section of .omega/state.json, written by deploy verbs, read by the
 * testing service to split never-deployed (nudge) from deployed-but-down
 * (error). state.json is the ONE record file this module reads, and every
 * section beside `deploy` stays untouched.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { recordDeploy, readDeployRecord } = require('../../../src/deploy-record.js');

function makeBrand() {
  const root = mkTmp('deploy-record-');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"brand"}');
  fs.mkdirSync(path.join(root, 'targets', 'web'), { recursive: true });
  fs.writeFileSync(path.join(root, 'targets', 'web', 'package.json'), '{"name":"brand-web"}');
  return root;
}

function readState(root) {
  return JSON.parse(fs.readFileSync(path.join(root, '.omega', 'state.json'), 'utf8'));
}

function readRecords(root) {
  return readState(root).deploy;
}

function writeState(root, state) {
  fs.mkdirSync(path.join(root, '.omega'), { recursive: true });
  fs.writeFileSync(path.join(root, '.omega', 'state.json'), JSON.stringify(state));
}

describe('deploy-record', () => {
  test('recordDeploy resolves to the brand root from a target dir; readDeployRecord sees it from anywhere', () => {
    const root = makeBrand();
    const targetDir = path.join(root, 'targets', 'web');

    assert.strictEqual(readDeployRecord({ dir: targetDir, target: 'web' }), null);

    const written = recordDeploy({ dir: targetDir, target: 'web', detail: { method: 'dispatch' } });
    assert.ok(written.at, 'stamped');
    assert.strictEqual(written.method, 'dispatch');

    const records = readRecords(root);
    assert.strictEqual(records.web.method, 'dispatch', 'record lands at the BRAND root, not the target');

    assert.strictEqual(readDeployRecord({ dir: root, target: 'web' }).method, 'dispatch');
    assert.strictEqual(readDeployRecord({ dir: targetDir, target: 'backend' }), null, 'target-scoped');
  });

  test('the record key is the target NAME, so sibling web targets never share a stamp', () => {
    const root = makeBrand();

    recordDeploy({ dir: root, target: 'web', detail: { method: 'dispatch' } });
    recordDeploy({ dir: root, target: 'admin', detail: { method: 'direct' } });

    assert.deepStrictEqual(Object.keys(readRecords(root)).sort(), ['admin', 'web'], 'per-target records, distinct keys');

    assert.strictEqual(readDeployRecord({ dir: root, target: 'web' }).method, 'dispatch');
    assert.strictEqual(readDeployRecord({ dir: root, target: 'admin' }).method, 'direct');
    assert.strictEqual(readDeployRecord({ dir: root, target: 'cdn' }), null, 'a name the brand never deployed');
  });

  test('recordDeploy preserves other targets', () => {
    const root = makeBrand();

    recordDeploy({ dir: root, target: 'backend' });
    recordDeploy({ dir: root, target: 'web' });

    const records = readRecords(root);
    assert.ok(records.backend.at, 'other targets survive');
    assert.ok(records.web.at);
  });

  test('a foreign top-level state.json section survives a record write untouched', () => {
    const root = makeBrand();
    writeState(root, { install: { lastCheck: '2026-08-22T00:00:00.000Z', packages: ['web'] } });

    recordDeploy({ dir: root, target: 'web', detail: { method: 'direct' } });

    const state = readState(root);
    assert.deepStrictEqual(state.install, { lastCheck: '2026-08-22T00:00:00.000Z', packages: ['web'] }, 'other fact kinds are read-through, never rewritten');
    assert.strictEqual(state.deploy.web.method, 'direct', 'the deploy section is the only one this module writes');
  });

  test('a state.json holding other sections reads its records in place: the rest untouched, nothing announced', (t) => {
    const root = makeBrand();
    writeState(root, {
      edge: { zoneId: 'zone-abc' },
      search: { propertyUrl: 'sc-domain:fixture-brand.test' },
      deploy: { backend: { at: '2026-07-17T00:00:00.000Z', method: 'firebase' } },
    });

    const lines = captureConsole(t);
    const result = readDeployRecord({ dir: root, target: 'backend' });
    assert.strictEqual(result.method, 'firebase', 'the record is read in place');
    assert.deepStrictEqual(lines, [], 'nothing moved, so nothing is announced');

    const quiet = captureConsole(t);
    recordDeploy({ dir: root, target: 'web', detail: { method: 'direct' } });
    assert.deepStrictEqual(quiet, [], 'the write is silent too');

    const state = readState(root);
    assert.strictEqual(state.deploy.backend.method, 'firebase', 'the existing record survives the write');
    assert.strictEqual(state.deploy.web.method, 'direct');
    assert.deepStrictEqual(state.edge, { zoneId: 'zone-abc' }, 'a section other than deploy is never this module\'s');
    assert.deepStrictEqual(state.search, { propertyUrl: 'sc-domain:fixture-brand.test' });
  });
});
