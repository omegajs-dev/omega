// Build-layer proof for a view's own sheet: it reads the theme's variables through
// `config`, and its bundle holds its own rules alone, on a real fixture project
// through the real sass task. The desktop framework carries the identical pin.

const fs = require('fs');
const path = require('path');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/extension/test');
const { stageProject, inProject } = require('../../../dist/test/utils/package-project.js');

describe('page sheet: a view\'s sheet reads the theme and repeats none of it', () => {
  test('a sheet with one rule that takes the theme\'s corner radius builds to that rule', async () => {
    const dir = stageProject({
      config: '{ brand: { id: "fixture", name: "Fixture" }, targets: { extension: { type: "extension" } } }',
      files: {
        // The task stops on a project without these two, which every scaffold has
        'src/assets/css/main.scss': '',
        'src/assets/css/bundles/.gitkeep': '',
        'src/assets/css/components/pages/settings.scss': '@use \'config\' as *;\n.my-card { border-radius: $border-radius; }\n',
      },
    });

    await inProject(dir, ({ sass }) => promisify(sass)(), 'gulp/tasks/sass.js');

    const css = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'components', 'pages', 'settings.bundle.css'), 'utf8')
      .replace(/\/\*# sourceMappingURL=.*\*\//, '');
    // Never printed whole: a bundle that repeats Bootstrap has about 286,000 characters
    assert.ok(css.replace(/\s+/g, '') === '.my-card{border-radius:0.625rem;}', `the bundle has ${css.length} characters, and starts with ${css.slice(0, 200)}`);
  });
});
