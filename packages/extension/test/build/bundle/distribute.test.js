// Build-layer tests for gulp/tasks/distribute.js: a consumer's images copy as they
// are, a static text file takes the config's `{{ }}` tokens, and a file another task
// owns stays out. The task reads its project from cwd at REQUIRE time, so each test
// stages a temp project and requires the task inside it (utils/package-project.js).

const path = require('path');
const fs   = require('fs');
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/extension/test');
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

    await inProject(tmp, async (task) => {
      await task.distribute();

      const mascot = path.join(tmp, 'dist', 'assets', 'images', 'mascot.png');
      assert.strictEqual(fs.existsSync(mascot), true);
      assert.strictEqual(fs.readFileSync(mascot).equals(png), true);
      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'images', 'logo.svg')), true);
    }, TASK_PATH);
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

    await inProject(tmp, async (task) => {
      await task.distribute();

      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'js', 'components', 'popup', 'index.js')), false);
      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'assets', 'css', 'main.scss')), false);
      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'views', 'popup', 'index.html')), false);
      // …and the manifest, which no other task copies, still lands
      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'manifest.json')), true);
    }, TASK_PATH);
  });
});

describe('distribute task: the tokens of a static file', () => {
  const MANIFEST = `{ manifest_version: 3, name: '{{ brand.name }}' }\n`;

  // Distribute `files` for a brand called `name`; answers a reader of what landed in dist/.
  async function distributed(files, name = 'Staged Brand') {
    const tmp = stageProject({
      config: JSON.stringify({ brand: { id: 'staged', name }, targets: { extension: { type: 'extension' } } }),
      files: { 'src/manifest.json': MANIFEST, ...files },
    });
    await inProject(tmp, (task) => task.distribute(), TASK_PATH);
    return { tmp, shipped: (file) => fs.readFileSync(path.join(tmp, 'dist', file), 'utf8') };
  }

  test('a static html or json file reaches dist/ with the brand\'s name in place of its token', async () => {
    const { shipped } = await distributed({
      'src/assets/about.html': `<h1>About {{ brand.name }}</h1>\n`,
      'src/assets/data.json': `{ "title": "{{ brand.name }}" }\n`,
    });

    assert.strictEqual(shipped('assets/about.html'), `<h1>About Staged Brand</h1>\n`);
    assert.strictEqual(shipped('assets/data.json'), `{ "title": "Staged Brand" }\n`);
  });

  test('text in square brackets ships as written', async () => {
    const text = `Read about [ site.brand.name ].\n`;
    const { shipped } = await distributed({ 'src/assets/notes.md': text });

    assert.strictEqual(shipped('assets/notes.md'), text);
  });

  test('a token nothing resolves ships as written, and the build warns naming the file and the token', async (t) => {
    const warned = captureConsole(t, ['warn']);
    const text = `Read about {{ brand.nme }}.\n`;
    const { shipped } = await distributed({ 'src/assets/notes.md': text });

    assert.strictEqual(shipped('assets/notes.md'), text);
    const naming = warned.filter((line) => line.includes('src/assets/notes.md') && line.includes('{{ brand.nme }}'));
    assert.strictEqual(naming.length, 1, `one warning names both, of ${JSON.stringify(warned)}`);
  });

  test('the manifest passes through with its token, so a brand name with an apostrophe compiles whole', async () => {
    const { tmp, shipped } = await distributed({}, `Ian's Clipper`);
    assert.strictEqual(shipped('manifest.json'), MANIFEST);

    await inProject(tmp, (task) => task.compileManifest(path.join(tmp, 'out'), 'chrome'));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'out', 'manifest.json'), 'utf8')).name, `Ian's Clipper`);
  });
});
