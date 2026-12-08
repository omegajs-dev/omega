/**
 * The onboard test seams on a machine whose git sits beside its gh (ubuntu's
 * /usr/bin, Homebrew's bin): taking gh off PATH keeps git reachable, and a git
 * the seam cannot spawn names the spawn error, never `undefined`.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { git } = require('./onboard-seams.js');
const { activate } = require('./fake-gh.js');

/**
 * The machine's real git binary, asked of git before any case narrows PATH:
 * the first `git` on PATH may be a wrapper script that needs its own PATH.
 */
const REAL_GIT = path.join(childProcess.execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git');

/** A temp dir for one case, removed after it. */
function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Narrow PATH to `entries` for one case, handing the original back after it. */
function usePath(t, entries) {
  const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  process.env.PATH = entries.join(path.delimiter);
}

describe('fake-gh', () => {
  test('withoutGh: on a PATH whose only git sits beside gh, gh is not found and git --version still runs', (t) => {
    assert.ok(REAL_GIT, 'this machine has a git on PATH');
    const shared = tempDir(t, 'omega-fake-gh-shared-');
    fs.writeFileSync(path.join(shared, 'gh'), '#!/bin/sh\necho "gh version 0.0.0 (shared)"\n', { mode: 0o755 });
    fs.symlinkSync(REAL_GIT, path.join(shared, 'git'));
    // Registered ahead of usePath's restore: Node runs after functions oldest first, so the original PATH comes back last.
    let undoGh = () => {};
    t.after(() => undoGh());
    usePath(t, [shared]);
    const { withoutGh } = activate();

    undoGh = withoutGh();

    const gh = childProcess.spawnSync('gh', ['--version'], { encoding: 'utf8' });
    assert.strictEqual(gh.error && gh.error.code, 'ENOENT', 'gh is off PATH');
    const version = childProcess.spawnSync('git', ['--version'], { encoding: 'utf8' });
    assert.strictEqual(version.error, undefined, 'git still spawns');
    assert.strictEqual(version.status, 0, version.stderr);
    assert.match(version.stdout, /^git version /);
  });

  test('the seam\'s git: a spawn that cannot start names ENOENT, never undefined', (t) => {
    const dir = tempDir(t, 'omega-seam-git-');
    usePath(t, [tempDir(t, 'omega-no-git-')]);

    let message = null;
    try {
      git(dir, 'init', '-q');
    } catch (error) {
      message = error.message;
    }

    assert.match(message, /^git init -q failed: /, 'the seam throws');
    assert.match(message, /ENOENT/);
    assert.strictEqual(message.includes('undefined'), false, message);
  });
});
