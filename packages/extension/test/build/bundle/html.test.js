// Build-layer tests for gulp/tasks/html.js: a view renders through the two-step
// page template, and a `{{ }}` token still unresolved in a rendered page fails the
// build naming the file and the token. Each test stages a temp project and runs
// the task fresh inside it (utils/package-project.js).

const path = require('path');
const fs   = require('fs');
const gulp = require('gulp');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/extension/test');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'html.js');

const CONFIG = `{ brand: { id: 'staged', name: 'Staged Brand', url: 'https://staged.example.com' }, targets: { extension: { type: 'extension' } } }`;

/**
 * Run the html task over the views in `files`, in a staged project, in build mode so its watcher stands down.
 * @param {object} files - relative path to contents, the project's views.
 * @returns {Promise<{tmp: string, failure: *}>} the project and what the task completed with.
 */
async function runHtml(files) {
  const tmp = stageProject({ config: CONFIG, files });
  // A failed task is also emitted on the gulp instance, where gulp's CLI listens;
  // with no listener the emit throws instead of the series completing with it
  const listener = () => {};
  gulp.on('error', listener);
  try {
    // The lane keys the task's build module reads at load.
    const env = ownEnv({ OMEGA_ENVIRONMENT: undefined, OMEGA_BUILD_MODE: 'true' });
    const failure = await inProject(tmp, (task) => new Promise((resolve) => task(resolve)), TASK_PATH, { env });
    return { tmp, failure };
  } finally {
    gulp.off('error', listener);
  }
}

describe('html task: views render through the page template, and a leftover token fails the build', () => {
  test('a view with an unresolved {{ missing }} token fails the build, naming the file and the token', async () => {
    const { failure } = await runHtml({
      'src/views/orphan/index.html': '<h1>{{ brand.name }}</h1>\n<p>{{ missing }}</p>\n',
    });
    assert.ok(failure instanceof Error);
    assert.ok(failure.message.includes('orphan'), `expected ${JSON.stringify(failure.message)} to include ${JSON.stringify('orphan')}`);
    assert.ok(failure.message.includes('missing'), `expected ${JSON.stringify(failure.message)} to include ${JSON.stringify('missing')}`);
  });

  test('a fully resolved view renders into dist/views with its tokens filled', async () => {
    const { tmp, failure } = await runHtml({
      'src/views/popup/index.html': '<h1>{{ brand.name }}</h1>\n',
    });
    assert.ok(!failure);
    const page = fs.readFileSync(path.join(tmp, 'dist', 'views', 'popup', 'index.html'), 'utf8');
    assert.ok(page.includes('<h1>Staged Brand</h1>'), `expected ${JSON.stringify(page)} to include ${JSON.stringify('<h1>Staged Brand</h1>')}`);
    assert.ok(!page.includes('{{'), `expected ${JSON.stringify(page)} not to include ${JSON.stringify('{{')}`);
  });

  test('a config that names no look builds its pages on `system`', async () => {
    const { tmp, failure } = await runHtml({ 'src/views/popup/index.html': '<p>{{ theme.appearance }}</p>\n' });

    assert.ok(!failure);
    const page = fs.readFileSync(path.join(tmp, 'dist', 'views', 'popup', 'index.html'), 'utf8');
    assert.ok(page.includes('<p>system</p>'), page);
  });
});
