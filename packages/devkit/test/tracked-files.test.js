/**
 * `trackedFiles(cwd, pathspecs, options)` from the door, against a real git
 * repo: committed and new files list, ignored ones never do, `untracked: false`
 * keeps the index alone, and a failed listing throws as `runOk` does.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp, runOk, trackedFiles, writeTree } = require('@omega.js/devkit/test');

// A repo with one indexed file, one new file and one ignored file.
function stageRepo() {
  const root = writeTree({ '.gitignore': 'ignored.txt\n', 'kept.js': '1', 'ignored.txt': 'x' }, 'omega-tracked-files-');
  runOk('git', ['init', '-q'], { cwd: root });
  runOk('git', ['add', '.gitignore', 'kept.js'], { cwd: root });
  fs.writeFileSync(path.join(root, 'fresh.js'), '2');
  return root;
}

describe('trackedFiles', () => {
  test('lists indexed and new files under the pathspecs, never an ignored one', () => {
    const root = stageRepo();

    assert.deepStrictEqual(trackedFiles(root, ['*.js', '*.txt']).sort(), ['fresh.js', 'kept.js']);
  });

  test('untracked: false lists the index alone', () => {
    const root = stageRepo();

    assert.deepStrictEqual(trackedFiles(root, ['*.js'], { untracked: false }), ['kept.js']);
  });

  test('a cwd outside any repo throws the git command and how it ended', () => {
    const dir = mkTmp('omega-tracked-files-bare-');

    assert.throws(() => trackedFiles(dir, ['*.js']), { message: /^git ls-files -z .* failed: status 128, signal null, timedOut false: fatal: not a git repository/ });
  });
});
