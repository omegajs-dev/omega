// Build-layer proof for a window's own sheet: it reads the theme's variables through
// `config`, and its bundle holds its own rules alone, on a real fixture project
// through the real sass task. The extension framework carries the identical pin.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/desktop/test');
const { inProject, endOf } = require('../../lib/_in-project.js');

describe('page sheet: a window\'s sheet reads the theme and repeats none of it', () => {
  test('a sheet with one rule that takes the theme\'s corner radius builds to that rule', async () => {
    const dir = writeTree({
      'config/omega.json5': '{ brand: { id: "fixture", name: "Fixture" }, targets: { desktop: { type: "desktop" } } }',
      'src/assets/scss/pages/settings.scss': '@use \'config\' as *;\n.my-card { border-radius: $border-radius; }\n',
    }, 'desktop-page-sheet-');

    assert.strictEqual(await inProject(dir, endOf, 'gulp/tasks/sass.js'), null);

    const css = fs.readFileSync(path.join(dir, 'dist', 'assets', 'css', 'components', 'settings.bundle.css'), 'utf8');
    // Never printed whole: a bundle that repeats Bootstrap has about 286,000 characters
    assert.ok(css.replace(/\s+/g, '') === '.my-card{border-radius:0.625rem;}', `the bundle has ${css.length} characters, and starts with ${css.slice(0, 200)}`);
  });
});
