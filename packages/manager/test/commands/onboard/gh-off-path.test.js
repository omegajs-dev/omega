/**
 * The onboard test seams on a machine whose git sits beside its gh (ubuntu's
 * /usr/bin, Homebrew's bin): taking gh off PATH keeps git reachable, and a git
 * withOrigin cannot spawn names the spawn error, never `undefined`.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, runOk, ownEnv, applyEnv, withOrigin } = require('@omega.js/devkit/test');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { ghOnPath } = require('../../lib/fake-gh.js');

/**
 * The machine's real git binary, asked of git before any case narrows PATH:
 * the first `git` on PATH may be a wrapper script that needs its own PATH.
 */
const REAL_GIT = path.join(run('git', ['--exec-path']).stdout.trim(), 'git');

// The whole file runs on a PATH with no git and no gh, which withOrigin reads from the process
applyEnv({ PATH: mkTmp('omega-no-git-') });

describe('fake-gh', () => {
  test('withoutGh: on a PATH whose only git sits beside gh, gh is not found and git --version still runs', () => {
    assert.ok(REAL_GIT, 'this machine has a git on PATH');
    const shared = mkTmp('omega-fake-gh-shared-');
    fs.writeFileSync(path.join(shared, 'gh'), '#!/bin/sh\necho "gh version 0.0.0 (shared)"\n', { mode: 0o755 });
    fs.symlinkSync(REAL_GIT, path.join(shared, 'git'));

    const env = ghOnPath(ownEnv({ PATH: shared })).withoutGh();

    const gh = childProcess.spawnSync('gh', ['--version'], { encoding: 'utf8', env });
    assert.strictEqual(gh.error && gh.error.code, 'ENOENT', 'gh is off PATH');
    assert.match(runOk('git', ['--version'], { env }), /^git version /, 'git still spawns');
  });

  test('withOrigin: a git that cannot start names ENOENT, never undefined', () => {
    const dir = mkTmp('omega-seam-git-');

    assert.throws(() => withOrigin(dir, 'https://github.com/someone/acme-omega.git'), (error) => {
      assert.match(error.message, /ENOENT/);
      assert.strictEqual(error.message.includes('undefined'), false, error.message);
      return true;
    });
  });
});
