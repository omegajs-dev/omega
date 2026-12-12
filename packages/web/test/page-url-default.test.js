/**
 * A page under `src/pages/` with no permalink serves at its file path (#954):
 * `pages/notes.md` is `/notes`, a nested page keeps its folders, and an
 * `index` file serves its folder. The emitted file follows the URL contract
 * exactly as an explicit permalink does (`notes.html` on disk, `page.url`
 * extensionless, no trailing slash), and an explicit permalink still wins.
 * A paginated page serves page 1 at its file path and page N under it
 * (`/chapters`, `/chapters/2`), one flat `.html` per page.
 *
 * One mini site holds the static pages and a second the paginated one, so a
 * failure in either never masks the other. Each page prints the `page.url`
 * its template sees: the cases pin both the file written and the URL served.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/web/test');

const { setEnvironment } = require('../dist/vendor/config/environment.js');
const { configureOmega } = require('../dist/index.js');
const { pageUrlFromPath } = require('../dist/page-url.js');
const { BARE } = require('./lib/build.js');
const { WEB } = require('./lib/web-target.js');

const bareData = JSON.parse(fs.readFileSync(path.join(BARE, 'site-data.json'), 'utf8'));
const NAME = 'page-url-default';
const OUT = path.join(WEB, '.omega', `${NAME}-out`);

// Each page renders the URL its own template sees.
const page = (frontmatter) => ['---', ...frontmatter, '---', '<p id="page-url">{{ page.url }}</p>', ''].join('\n');

const PAGES = {
  'pages/notes.md': page(['meta:', '  title: Notes']),
  'pages/guides/intro.md': page(['meta:', '  title: Intro']),
  'pages/index.md': page(['meta:', '  title: Home']),
  'pages/moved.md': page(['permalink: /elsewhere', 'meta:', '  title: Moved']),
};

const PAGINATED = {
  'pages/chapters.md': page(['pagination:', '  data: chapters', '  size: 1', 'meta:', '  title: Chapters']),
  '_data/chapters.json': JSON.stringify(['one', 'two']),
};

const SITES = { static: PAGES, paginated: PAGINATED };
const built = {};

/**
 * Build one named consumer once (lib/build.js shape, keeping each result's
 * output path) and index the results by their source file, one entry per output.
 * @param {string} site - a SITES key
 * @returns {Promise<Map<string, Array<{ file: string, url: string, rendered: string }>>>}
 */
function build(site) {
  const files = SITES[site];
  built[site] = built[site] || (async () => {
    const consumerDir = writeTree(files, 'omega-page-url-');

    setEnvironment('development');
    const Eleventy = require('@11ty/eleventy').default;
    const out = path.join(OUT, site);
    const elev = new Eleventy(consumerDir, out, {
      quietMode: true,
      configPath: false,
      config: (eleventyConfig) => {
        eleventyConfig.setUseTemplateCache(false);
        return configureOmega(eleventyConfig, {
          consumerDir,
          siteData: bareData,
          farmDir: path.join(WEB, '.omega', `${NAME}-${site}-farm`),
          assetManifest: { js: { pages: {} }, css: { main: '/assets/css/main-TEST.css', pages: {}, layouts: {} } },
        });
      },
    });

    const results = await elev.toJSON();
    const bySource = new Map();
    for (const result of results) {
      const source = path.relative(consumerDir, path.resolve(result.inputPath)).split(path.sep).join('/');
      if (!(source in files)) continue;
      if (!bySource.has(source)) bySource.set(source, []);
      bySource.get(source).push({
        file: typeof result.outputPath === 'string' ? path.relative(out, result.outputPath).split(path.sep).join('/') : result.outputPath,
        url: result.url,
        rendered: (String(result.content).match(/<p id="page-url">([^<]*)<\/p>/) || [])[1],
      });
    }
    return bySource;
  })();
  return built[site];
}

/** The first output a source page built, or undefined. */
const outputOf = async (source) => ((await build('static')).get(source) || [])[0];

describe('page-url-default', () => {
  test('#954: pageUrlFromPath derives the URL from the path under pages/', () => {
    assert.strictEqual(pageUrlFromPath('_posts/2024-01-01-hello.md'), null, 'a file outside pages/ has no path URL');
    assert.strictEqual(pageUrlFromPath('pages/guides/index.md'), '/guides', 'index collapses to its folder');
    assert.strictEqual(pageUrlFromPath('pages/index.md'), '/');
    assert.strictEqual(pageUrlFromPath('pages/a/b/c.html'), '/a/b/c');
    assert.strictEqual(pageUrlFromPath('pages\\a\\b\\c.html'), '/a/b/c', 'Windows separators give the same URL');
  });

  test('#954: a permalink-less page serves at its file path', async () => {
    const notes = await outputOf('pages/notes.md');

    assert.ok(notes, 'pages/notes.md built');
    assert.strictEqual(notes.file, 'notes.html', 'flat .html on disk, never pages/notes/index.html');
    assert.strictEqual(notes.url, '/notes', 'page.url is extensionless with no trailing slash');
    assert.strictEqual(notes.rendered, '/notes', 'the template sees the same URL');
  });

  test('#954: a nested permalink-less page keeps its folders', async () => {
    const intro = await outputOf('pages/guides/intro.md');

    assert.ok(intro, 'pages/guides/intro.md built');
    assert.strictEqual(intro.file, 'guides/intro.html');
    assert.strictEqual(intro.url, '/guides/intro');
    assert.strictEqual(intro.rendered, '/guides/intro');
  });

  test('#954: a permalink-less index page serves its folder', async () => {
    const home = await outputOf('pages/index.md');

    assert.ok(home, 'pages/index.md built');
    assert.strictEqual(home.file, 'index.html');
    assert.strictEqual(home.url, '/', 'index collapses to its folder, the site root');
    assert.strictEqual(home.rendered, '/');
  });

  test('#954: an explicit permalink wins over the file path', async () => {
    const moved = await outputOf('pages/moved.md');

    assert.ok(moved, 'pages/moved.md built');
    assert.strictEqual(moved.file, 'elsewhere.html');
    assert.strictEqual(moved.url, '/elsewhere', 'the permalink, never /moved');
    assert.strictEqual(moved.rendered, '/elsewhere');
  });

  test('#954: a paginated page with no permalink serves at its file path, one URL per page', async () => {
    const chapters = ((await build('paginated')).get('pages/chapters.md') || [])
      .slice().sort((a, b) => a.url.localeCompare(b.url));

    assert.strictEqual(chapters.length, 2, 'one output per chapter');
    assert.deepStrictEqual(chapters.map((output) => output.file), ['chapters.html', 'chapters/2.html'], 'page 1 at the file path, page N under it');
    assert.deepStrictEqual(chapters.map((output) => output.url), ['/chapters', '/chapters/2']);
    assert.deepStrictEqual(chapters.map((output) => output.rendered), ['/chapters', '/chapters/2'], 'each template sees its own URL');
  });
});
