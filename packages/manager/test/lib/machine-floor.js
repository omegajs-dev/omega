/**
 * The floor under a suite that drives code able to run `claude` or `gh`, to
 * install a package, or to write `~/.claude` or `~/.omega`. A case hands the
 * code an env of its own; a call that misses it falls to `process.env`, whose
 * temp home the test door took, and which this points at a `claude`, a `gh` and
 * an `npu` (the way an install goes first) that only fail. The suite fails if
 * one is reached.
 *
 * Required first in a file: every env copied from `process.env` later has it.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, applyEnv, mkTmp } = require('@omega.js/devkit/test');

const log = path.join(mkTmp('omega-machine-floor-'), 'reached.log');

// A folder each: the fakes take a program off PATH by dropping the folder that holds it
const folders = ['claude', 'gh', 'npu'].map((name) => {
  const dir = mkTmp(`omega-machine-floor-${name}-`);
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\necho "the suite reached the process's own ${name}: $*" >&2\nexit 97\n`, { mode: 0o755 });
  return dir;
});
applyEnv({ PATH: [...folders, process.env.PATH].join(path.delimiter) });

after(() => {
  const reached = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  assert.deepStrictEqual(reached, [], 'a call missed its env and reached the process\'s own claude, gh or npu');
});
