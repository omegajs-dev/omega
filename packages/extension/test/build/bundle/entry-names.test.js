// The name a brand's own script is built under, which its pages and its manifest load it by: a script in
// `bundles/`, for one that belongs to no single page, comes out as `<name>.bundle.js`. The real `bundle`
// task runs over a staged project.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, ownEnv } = require('@omega.js/extension/test');
const { stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

describe('entry names: what a brand\'s script is built as', () => {
  test('`bundles/extra.js` is built as `bundles/extra.bundle.js`', async () => {
    const project = stageProject({
      config: '{ brand: { id: \'staged\', name: \'Staged\' }, targets: { extension: { type: \'extension\' } } }',
      files: { 'src/assets/js/bundles/extra.js': 'globalThis.extra = true;\n' },
    });
    const env = ownEnv({ OMEGA_ENVIRONMENT: 'testing', OMEGA_BUILD_MODE: undefined, OMEGA_AUDIT_FORCE: undefined });

    const failure = await inProject(project, (task) => new Promise((resolve) => task.bundleTask(resolve)), 'gulp/tasks/bundle.js', { env });

    assert.ok(!failure, String(failure));
    const built = fs.readdirSync(path.join(project, 'dist', 'assets', 'js', 'bundles'));
    assert.deepStrictEqual(built.filter((file) => file.startsWith('extra') && file.endsWith('.js')), ['extra.bundle.js']);
  });
});
