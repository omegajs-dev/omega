// A staged extension project for the gulp tasks' build-layer tests.
//
// A task module reads its project (package.json / config / dist) from cwd at
// REQUIRE time, so each test stages a temp project, chdirs into it, and requires
// the task fresh.
const path = require('path');
const { writeTree } = require('@omega.js/devkit/test');
const { createInProject } = require('@omega.js/devkit/test/in-project');

const SRC = path.join(__dirname, '..', '..');

// Stage a temp extension project, removed when the process exits (the kit's mkTmp).
// `files` is a relative-path → contents map written verbatim (dist/manifest.json, the minted icons, …).
function stageProject(opts = {}) {
  return writeTree({
    'package.json': opts.pkg ?? `{ "name": "staged-ext", "version": "3.1.4" }`,
    ...(opts.config === undefined ? {} : { 'config/omega.json5': opts.config }),
    ...opts.files,
  }, 'omega-extension-project-');
}

// A call that names no module loads the package task.
const inProject = createInProject(SRC, 'gulp/tasks/package.js');

const MANIFEST = (extra) => `{ manifest_version: 3, name: 'Staged', ${extra} }`;

module.exports = { SRC, stageProject, inProject, MANIFEST };
