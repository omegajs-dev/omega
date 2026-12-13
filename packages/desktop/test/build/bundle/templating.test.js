// Build-layer tests for lib/templating.js (render, buildPageVars, renderPage)
// and the html task that renders every view through them.

require('../../../dist/vendor/devkit/test/temp-home.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');

const DIST = path.join(__dirname, '..', '..', '..', 'dist');
const HTML_TASK = path.join(DIST, 'gulp', 'tasks', 'html.js');

/**
 * Run the real html task over `views` (relative path to contents) in a staged
 * project. The task and the build module read the project root at REQUIRE
 * time, so each run loads both fresh with cwd pinned to the project.
 * @returns {Promise<{tmp: string, failure: *}>} the project and what the task completed with.
 */
async function runHtml(views) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-html-task-'));
  fs.writeFileSync(path.join(tmp, 'package.json'), '{ "name": "staged-desktop", "version": "3.1.4" }');
  fs.mkdirSync(path.join(tmp, 'config'));
  fs.writeFileSync(path.join(tmp, 'config', 'omega.json5'), "{ brand: { id: 'staged', name: 'Staged Brand' }, targets: { desktop: { type: 'desktop' } } }");
  for (const [relative, contents] of Object.entries(views)) {
    fs.mkdirSync(path.dirname(path.join(tmp, relative)), { recursive: true });
    fs.writeFileSync(path.join(tmp, relative), contents);
  }

  // The process has one cwd and the task reads it with no root in its place: borrow it, hand it back.
  const oldCwd = process.cwd();
  const flush = () => {
    for (const key of Object.keys(require.cache)) {
      if (key === HTML_TASK || key === path.join(DIST, 'build.js')) delete require.cache[key];
    }
  };

  flush();
  try {
    process.chdir(tmp);
    return await withEnv(['OMEGA_BUILD_OUTPUT'], async () => {
      const task = require(HTML_TASK);
      const failure = await new Promise((resolve) => task(resolve));
      return { tmp, failure };
    });
  } finally {
    process.chdir(oldCwd);
    flush();
  }
}

describe('templating: render + buildPageVars', () => {
  const step = steps();

  test('templating exports the expected surface', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    assert.strictEqual(typeof t.initialize, 'function');
    assert.strictEqual(typeof t.render, 'function');
    assert.strictEqual(typeof t.buildPageVars, 'function');
    assert.strictEqual(typeof t.renderPage, 'function');
  }));

  test('render replaces {{ var }} tokens with vars', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    const out = t.render('Hello {{ name }}!', { name: 'Ian' });
    assert.strictEqual(out, 'Hello Ian!');
  }));

  test('render supports dot-notation paths', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    const out = t.render('{{ brand.name }} v{{ app.version }}', { brand: { name: 'MyApp' }, app: { version: '1.2.3' } });
    assert.strictEqual(out, 'MyApp v1.2.3');
  }));

  test('render leaves unknown tokens intact (does not throw)', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    const out = t.render('Hello {{ missing }}!', {});
    // node-powertools returns the original token when not found.
    assert.strictEqual(typeof out, 'string');
  }));

  test('buildPageVars produces brand/app/page/theme/cacheBust from an omega-like object', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    const fakeOmega = { config: { brand: { name: 'MyApp', id: 'myapp' }, app: { productName: 'MyApp' } } };
    const vars = t.buildPageVars('settings', { cacheBust: '12345' }, fakeOmega);
    assert.strictEqual(vars.page.name, 'settings');
    assert.strictEqual(vars.page.title, 'MyApp');
    assert.strictEqual(vars.brand.id, 'myapp');
    assert.strictEqual(vars.theme.appearance, 'system');
    assert.strictEqual(vars.cacheBust, '12345');
    assert.strictEqual(vars.content, '');
  }));

  test('buildPageVars accepts a content slot', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    const vars = t.buildPageVars('main', { content: '<h1>Hi</h1>' }, { config: {} });
    assert.strictEqual(vars.content, '<h1>Hi</h1>');
  }));

  test('renderPage end-to-end: page template + body content', step(() => {
    const t = require(path.join(__dirname, '..', '..', '..', 'dist', 'lib', 'templating.js'));
    const tpl = '<title>{{ page.title }}</title><body>{{ content }}</body>';
    const vars = t.buildPageVars('main', {
      content: 'Hello {{ brand.name }}',
      cacheBust: '1',
    }, { config: { brand: { name: 'MyApp' }, app: { productName: 'MyApp' } } });
    // Note: content has its own {{ brand.name }}: this test verifies that the OUTER render
    // does not double-render the body. Templating call sites (gulp/html) handle the two-pass
    // explicitly: render body first, then page.
    // For this test, we just check the page-level render applied correctly.
    const final = t.renderPage(tpl, vars);
    assert.ok(final.includes('<title>MyApp</title>'), `expected ${JSON.stringify(final)} to include ${JSON.stringify('<title>MyApp</title>')}`);
    assert.ok(final.includes('<body>Hello {{ brand.name }}</body>'), `expected ${JSON.stringify(final)} to include ${JSON.stringify('<body>Hello {{ brand.name }}</body>')}`);
  }));

  test('html task: a view with an unresolved {{ missing }} token fails the build, naming the view and the token', step(async () => {
    const { tmp, failure } = await runHtml({
      'src/views/orphan/index.html': '<h1>{{ brand.name }}</h1>\n<p>{{ missing }}</p>\n',
    });
    try {
      assert.ok(failure instanceof Error);
      assert.ok(failure.message.includes('src/views/orphan/index.html'), `expected ${JSON.stringify(failure.message)} to include ${JSON.stringify('src/views/orphan/index.html')}`);
      assert.ok(failure.message.includes('{{ missing }}'), `expected ${JSON.stringify(failure.message)} to include ${JSON.stringify('{{ missing }}')}`);
      assert.strictEqual(fs.existsSync(path.join(tmp, 'dist', 'views', 'orphan', 'index.html')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));

  test('html task: a fully resolved view renders into dist/views through the page template', step(async () => {
    const { tmp, failure } = await runHtml({
      'src/views/main/index.html': '<h1>{{ app.productName }}</h1>\n',
    });
    try {
      assert.ok(!failure);
      const page = fs.readFileSync(path.join(tmp, 'dist', 'views', 'main', 'index.html'), 'utf8');
      assert.ok(page.includes('<h1>Staged Brand</h1>'), `expected ${JSON.stringify(page)} to include ${JSON.stringify('<h1>Staged Brand</h1>')}`);
      assert.ok(page.includes('main.bundle.js'), `expected ${JSON.stringify(page)} to include ${JSON.stringify('main.bundle.js')}`);
      assert.ok(!page.includes('{{'), `expected ${JSON.stringify(page)} not to include ${JSON.stringify('{{')}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }));
});
