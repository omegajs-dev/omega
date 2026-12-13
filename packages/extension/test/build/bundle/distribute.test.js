// Build-layer tests for gulp/tasks/distribute.js: the static-image lane. No image
// task exists in this framework, so a consumer's images copy as-is to dist/; the
// exclusions that DO have an owning task (bundle, sass, the html task) stay.
// The task reads its project from cwd at REQUIRE time, so each test stages a temp
// project, chdirs into it, and requires the task fresh (utils/package-project.js).

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');
const { SRC, stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

const TASK_PATH = path.join(SRC, 'gulp', 'tasks', 'distribute.js');

describe('distribute task: the static-image lane', () => {
  test('consumer images reach dist/ byte-for-byte (no build:pre copy hook needed)', async () => {
    // A real PNG header: proves the bytes survive the stream untouched
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    const tmp = stageProject({
      files: {
        'src/manifest.json': `{ manifest_version: 3, name: 'Staged' }`,
        'src/assets/images/mascot.png': png,
        'src/assets/images/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      },
    });

    try {
      await inProject(tmp, async (task) => {
        await task.distribute();

        const mascot = path.join(tmp, 'dist', 'assets', 'images', 'mascot.png');
        assert.strictEqual(fs.existsSync(mascot), true);
        assert.strictEqual(fs.readFileSync(mascot).equals(png), true);
        assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'images', 'logo.svg')), true);
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('the exclusions with an owning task stay excluded (js, scss, views html)', async () => {
    const tmp = stageProject({
      files: {
        'src/manifest.json': `{ manifest_version: 3, name: 'Staged' }`,
        'src/assets/js/components/popup/index.js': `// the bundle task owns this\n`,
        'src/assets/css/main.scss': `// the sass task owns this\n`,
        'src/views/popup/index.html': `<!-- the html task owns this -->\n`,
      },
    });

    try {
      await inProject(tmp, async (task) => {
        await task.distribute();

        assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'js', 'components', 'popup', 'index.js')), false);
        assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'css', 'main.scss')), false);
        assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'views', 'popup', 'index.html')), false);
        // …and the manifest, which no other task copies, still lands
        assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'manifest.json')), true);
      }, TASK_PATH);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
