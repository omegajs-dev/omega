// A staged extension project for the gulp tasks' build-layer tests.
//
// A task module reads its project (package.json / config / dist) from cwd at
// REQUIRE time, so each test stages a temp project, chdirs into it, and requires
// the task fresh.
const path = require('path');
const { writeTree } = require('@omega.js/devkit/test');
const { isInside } = require('@omega.js/devkit/typed-path');

const SRC       = path.join(__dirname, '..', '..');
const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'package.js');

// Stage a temp extension project, removed when the process exits (the kit's mkTmp).
// `files` is a relative-path → contents map written verbatim (dist/manifest.json, the minted icons, …).
function stageProject(opts = {}) {
  return writeTree({
    'package.json': opts.pkg ?? `{ "name": "staged-ext", "version": "3.1.4" }`,
    ...(opts.config === undefined ? {} : { 'config/omega.json5': opts.config }),
    ...opts.files,
  }, 'extension-package-task-');
}

// Run `fn(task)` with cwd pinned to `dir` and the task module loaded fresh.
// `taskPath` names the module (absolute, or relative to the package's src),
// the package task by default.
async function inProject(dir, fn, taskPath = TASK_PATH) {
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (isInside(SRC, key)) delete require.cache[key];
    }
  };

  flush();
  try {
    process.chdir(dir);
    return await fn(require(path.resolve(SRC, taskPath)));
  } finally {
    process.chdir(oldCwd);
    flush();
  }
}

const MANIFEST = (extra) => `{ manifest_version: 3, name: 'Staged', ${extra} }`;

module.exports = { SRC, stageProject, inProject, MANIFEST };
