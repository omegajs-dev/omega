/**
 * scaffold-guard — the refusal every framework's ensure-target runs before it
 * writes ([#699](https://github.com/Omega-JS-Stack/omega/issues/699)). Real
 * directories in an os.tmpdir() scratch, no mocks.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { assertScaffoldable, nearestManifest } = require('../src/scaffold-guard.js');

/**
 * A scratch repo: `.git` at the root to bound the walk, plus whatever manifests
 * the case needs.
 * @param {Object<string, object>} manifests - Repo-relative dir → package.json contents
 * @returns {string} The repo root
 */
function stageRepo(manifests) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-guard-'));
  fs.mkdirSync(path.join(root, '.git'));
  for (const [dir, manifest] of Object.entries(manifests)) {
    const full = path.join(root, dir);
    fs.mkdirSync(full, { recursive: true });
    fs.writeFileSync(path.join(full, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return root;
}

describe('scaffold-guard', () => {
  test('assertScaffoldable: a workspace root is refused by name and reason', () => {
    const root = stageRepo({ '.': { name: 'omega', private: true, workspaces: ['packages/*'] } });

    assert.throws(() => assertScaffoldable(root), (error) => {
      expect(error.message).toMatch(/refusing to scaffold into/);
      expect(error.message.includes(root), `names the directory: ${error.message}`).toBeTruthy();
      expect(error.message).toMatch(/declares "workspaces"/);
      expect(error.message).toMatch(/Nothing was scaffolded/);
      return true;
    });
  });

  test('assertScaffoldable: the refusal is FLAGGED, so every CLI prints it as a refusal (#706)', () => {
    const root = stageRepo({ '.': { name: 'omega', workspaces: ['packages/*'] } });

    assert.throws(() => assertScaffoldable(root), (error) => {
      expect(error.refusal, 'the flag the router and the bins print by, instead of a stack').toBe(true);
      return true;
    });
  });

  test('assertScaffoldable: an UNPARSEABLE manifest up the walk refuses too, crafted (#706)', () => {
    // A corrupt package.json used to throw a raw SyntaxError out of the guard —
    // loud, but naming neither the file nor the refusal. And it must never READ as
    // "not a workspace root": scaffolding on a guess is the accident this stops.
    const root = stageRepo({});
    fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "broken", ');

    assert.throws(() => assertScaffoldable(root), (error) => {
      expect(error.refusal).toBe(true);
      expect(error.message).toMatch(/refusing to scaffold into/);
      expect(error.message.includes(path.join(root, 'package.json')), `names the unreadable file: ${error.message}`).toBeTruthy();
      expect(error.message).toMatch(/Nothing was scaffolded/);
      return true;
    });
  });

  test('assertScaffoldable: a directory INSIDE a workspace root is refused too (nearest manifest)', () => {
    const root = stageRepo({ '.': { name: 'omega', workspaces: ['packages/*'] } });
    const scratchDir = path.join(root, 'scratch', 'deep');
    fs.mkdirSync(scratchDir, { recursive: true });

    expect(() => assertScaffoldable(scratchDir)).toThrow(/refusing to scaffold into/);
  });

  test('assertScaffoldable: a workspace MEMBER scaffolds — it carries its own manifest', () => {
    const root = stageRepo({
      '.': { name: 'acme', workspaces: ['targets/*'] },
      'targets/app': { name: 'acme-app', devDependencies: { '@omega.js/desktop': '*' } },
    });

    expect(() => assertScaffoldable(path.join(root, 'targets', 'app'))).not.toThrow();
  });

  test('assertScaffoldable: a fresh directory with no manifest above it still scaffolds (bootstrap)', () => {
    const root = stageRepo({});
    const fresh = path.join(root, 'my-app');
    fs.mkdirSync(fresh);

    expect(() => assertScaffoldable(fresh)).not.toThrow();
  });

  test('nearestManifest: the walk stops at the nearest .git — a manifest outside the repo is never adopted', () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'scaffold-guard-outer-'));
    fs.writeFileSync(path.join(outer, 'package.json'), JSON.stringify({ name: 'outer', workspaces: ['*'] }));
    const repo = path.join(outer, 'repo');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });

    expect(nearestManifest(repo)).toBe(null);
    expect(() => assertScaffoldable(repo)).not.toThrow();
  });
});
