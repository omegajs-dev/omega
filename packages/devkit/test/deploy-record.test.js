/**
 * Deploy record (cp196): brand-root-resolved `<target>` under the `deploy`
 * section of .omega/state.json — written by deploy verbs, read by the
 * testing service to split never-deployed (nudge) from deployed-but-down
 * (error). state.json is the ONE sectioned record file (#479): a brand still
 * carrying the interim .omega/deploys.json (0.45.0) has it adopted once,
 * loudly, and a brand still carrying retired config-shaped keys beside its
 * records keeps them untouched.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { recordDeploy, readDeployRecord } = require('../src/deploy-record.js');
const { stripAnsi } = require('../src/attach-log-file.js');

function makeBrand() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-record-'));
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

function writeLegacyDeploys(root, records) {
  fs.mkdirSync(path.join(root, '.omega'), { recursive: true });
  fs.writeFileSync(path.join(root, '.omega', 'deploys.json'), JSON.stringify(records));
}

// Capture the adoption notices a call prints; returns { result, lines }.
function capture(fn) {
  const original = console.log;
  const lines = [];
  console.log = (...args) => lines.push(stripAnsi(args.map(String).join(' ')));
  try {
    return { result: fn(), lines };
  } finally {
    console.log = original;
  }
}

describe('deploy-record', () => {
  test('recordDeploy resolves to the brand root from a target dir; readDeployRecord sees it from anywhere', () => {
    const root = makeBrand();
    const targetDir = path.join(root, 'targets', 'web');

    expect(readDeployRecord({ dir: targetDir, target: 'web' })).toBe(null);

    const written = recordDeploy({ dir: targetDir, target: 'web', detail: { method: 'dispatch' } });
    expect(written.at, 'stamped').toBeTruthy();
    expect(written.method).toBe('dispatch');

    const records = readRecords(root);
    expect(records.web.method, 'record lands at the BRAND root, not the target').toBe('dispatch');

    expect(readDeployRecord({ dir: root, target: 'web' }).method).toBe('dispatch');
    expect(readDeployRecord({ dir: targetDir, target: 'backend' }), 'target-scoped').toBe(null);

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('the record key is the target NAME, so sibling web targets never share a stamp (#886)', () => {
    const root = makeBrand();

    recordDeploy({ dir: root, target: 'web', detail: { method: 'dispatch' } });
    recordDeploy({ dir: root, target: 'admin', detail: { method: 'direct' } });

    expect(Object.keys(readRecords(root)).sort(), 'per-target records, distinct keys').toStrictEqual(['admin', 'web']);

    expect(readDeployRecord({ dir: root, target: 'web' }).method).toBe('dispatch');
    expect(readDeployRecord({ dir: root, target: 'admin' }).method).toBe('direct');
    expect(readDeployRecord({ dir: root, target: 'cdn' }), 'a name the brand never deployed').toBe(null);

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('recordDeploy preserves other targets', () => {
    const root = makeBrand();

    recordDeploy({ dir: root, target: 'backend' });
    recordDeploy({ dir: root, target: 'web' });

    const records = readRecords(root);
    expect(records.backend.at, 'other targets survive').toBeTruthy();
    expect(records.web.at).toBeTruthy();

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a foreign top-level state.json section survives a record write untouched (#479)', () => {
    const root = makeBrand();
    writeState(root, { install: { lastCheck: '2026-08-22T00:00:00.000Z', packages: ['web'] } });

    recordDeploy({ dir: root, target: 'web', detail: { method: 'direct' } });

    const state = readState(root);
    expect(state.install, 'other fact kinds are read-through, never rewritten').toStrictEqual({ lastCheck: '2026-08-22T00:00:00.000Z', packages: ['web'] });
    expect(state.deploy.web.method, 'the deploy section is the only one this module writes').toBe('direct');

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a standalone .omega/deploys.json is adopted into state.json, LOUDLY, and the old file goes (#479)', () => {
    const root = makeBrand();
    writeLegacyDeploys(root, { backend: { at: '2026-08-01T00:00:00.000Z', method: 'firebase' } });

    const { result, lines } = capture(() => readDeployRecord({ dir: root, target: 'backend' }));

    expect(result.method, 'the old record is not lost').toBe('firebase');
    expect(readRecords(root).backend, 'adopted whole, stamps intact').toStrictEqual({ at: '2026-08-01T00:00:00.000Z', method: 'firebase' });
    expect(fs.existsSync(path.join(root, '.omega', 'deploys.json')), 'the old file is removed').toBe(false);

    expect(lines.length, 'ONE line, not a per-record chorus').toBe(1);
    expect(lines[0], 'the log-tag convention').toMatch(/\[@omega\.js\/devkit:deploy-record\]/);
    expect(lines[0], 'names what was adopted').toMatch(/deploys\.json/);
    expect(lines[0], 'names where it landed').toMatch(/state\.json/);
    expect(lines[0], 'says the old file went').toMatch(/removed/);

    const quiet = capture(() => recordDeploy({ dir: root, target: 'web' }));
    expect(quiet.lines, 'adoption is ONE-TIME — the next write is silent').toStrictEqual([]);
    expect(readRecords(root).backend.method, 'the adopted record survives the next write').toBe('firebase');

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('an EMPTY legacy deploys.json is cleaned up silently — no "Adopted 0" line (#479)', () => {
    const root = makeBrand();
    writeLegacyDeploys(root, {});

    const { lines } = capture(() => recordDeploy({ dir: root, target: 'web' }));

    expect(fs.existsSync(path.join(root, '.omega', 'deploys.json')), 'the empty husk still goes').toBe(false);
    expect(lines, 'nothing was adopted, so nothing is announced').toStrictEqual([]);

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('an unmigrated brand reads its records in place — retired keys untouched, nothing announced (#479)', () => {
    const root = makeBrand();
    writeState(root, {
      edge: { zoneId: 'zone-abc' },
      search: { propertyUrl: 'sc-domain:fixture-brand.test' },
      deploy: { backend: { at: '2026-07-17T00:00:00.000Z', method: 'firebase' } },
    });

    const { result, lines } = capture(() => readDeployRecord({ dir: root, target: 'backend' }));
    expect(result.method, 'the record is already home — read in place, no adoption').toBe('firebase');
    expect(lines, 'nothing moved, so nothing is announced').toStrictEqual([]);

    const quiet = capture(() => recordDeploy({ dir: root, target: 'web', detail: { method: 'direct' } }));
    expect(quiet.lines, 'the write is silent too').toStrictEqual([]);

    const state = readState(root);
    expect(state.deploy.backend.method, 'the existing record survives the write').toBe('firebase');
    expect(state.deploy.web.method).toBe('direct');
    expect(state.edge, 'retired content is the state-retirement migration\'s to move, never this module\'s').toStrictEqual({ zoneId: 'zone-abc' });
    expect(state.search).toStrictEqual({ propertyUrl: 'sc-domain:fixture-brand.test' });

    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a record already in state.json wins over the legacy file it adopts beside', () => {
    const root = makeBrand();
    recordDeploy({ dir: root, target: 'web', detail: { method: 'direct' } });
    writeLegacyDeploys(root, { web: { at: '2021-01-01T00:00:00.000Z', method: 'stale-file' }, desktop: { at: 'd' } });

    capture(() => {
      expect(readDeployRecord({ dir: root, target: 'web' }).method, 'the newer write is the record').toBe('direct');
    });

    expect(readDeployRecord({ dir: root, target: 'desktop' }).at, 'the rest of the old file is still adopted').toBe('d');

    fs.rmSync(root, { recursive: true, force: true });
  });
});
