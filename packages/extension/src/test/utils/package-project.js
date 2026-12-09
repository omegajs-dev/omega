// A staged extension project for the gulp tasks' build-layer tests.
//
// A task module reads its project (package.json / config / dist) from cwd at
// REQUIRE time, so each test stages a temp project, chdirs into it, and requires
// the task fresh.
const path = require('path');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');

// Every staged project, removed when the process exits. Not the kit's mkTmp: its door
// loads the kit's stdout guard, and these suites run on the devkit case runner's own.
const staged = [];
process.once('exit', () => staged.forEach((dir) => dir.remove()));

const SRC       = path.join(__dirname, '..', '..');
const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'package.js');

// Stage a temp extension project, removed when the process exits. `files` is a
// relative-path → contents map written verbatim (dist/manifest.json, the minted icons, …).
function stageProject(opts = {}) {
  const dir = makeTempDir('extension-package-task-');
  staged.push(dir);
  const files = {
    'package.json': opts.pkg ?? `{ "name": "staged-ext", "version": "3.1.4" }`,
    ...(opts.config === undefined ? {} : { 'config/omega.json5': opts.config }),
    ...opts.files,
  };
  for (const [relative, contents] of Object.entries(files)) dir.write(relative, contents);
  return dir.path();
}

// Run `fn(task)` with cwd pinned to `dir` and the task module loaded fresh.
// `taskPath` names the module (absolute, or relative to the package's src),
// the package task by default.
async function inProject(dir, fn, taskPath = TASK_PATH) {
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(SRC + path.sep)) delete require.cache[key];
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
