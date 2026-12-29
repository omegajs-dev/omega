/**
 * Production HTML minification.
 * Unit: the extraction dance (JSON-LD minified as JSON, inline scripts
 * esbuild-minified, IE conditionals survive keep_comments:false, broken
 * blocks ship verbatim, and code in an attribute is that attribute's value).
 * Integration: the transform mounts for environment 'production' ONLY, and
 * only touches .html outputs: the meta-files (sitemap, feeds, robots.txt)
 * ship exactly as rendered.
 */
const cheerio = require('cheerio');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');
const { minifyHtml } = require('../../dist/minify-html.js');
const { tagsOf, attributesOf } = require('../../dist/page-tags.js');
const { buildWith, miniData } = require('../lib/build.js');
const { WEB, CLIENT_DIR } = require('../lib/web-target.js');

const PAGE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <!-- a comment the minifier should eat -->
    <!--[if lte IE 11]><meta http-equiv="X-UA-Compatible" content="IE=edge"><![endif]-->
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "name": "MiniCo"
      }
    </script>
    <script>
      const greeting = "hello";
      console.log( greeting );
    </script>
    <script src="/assets/js/main.js"></script>
  </head>
  <body>
    <p>
      Spaced      out
    </p>
  </body>
</html>`;

// The prose `<script src>` inside an ordinary head comment is the trap: an
// extraction regex runs from it to the NEXT `</script>`, swallows the comment's
// own `-->`, and the minifier then eats every tag up to the next comment's close.
const COMMENTED_HEAD = `<!DOCTYPE html>
<html lang="en">
  <head>
    <!-- Analytics origins: these are plain <script src> fetches, so no
         crossorigin on the preconnect. -->
    <link rel="preconnect" href="https://connect.facebook.net"/>
    <meta charset="utf-8"/>
    <!-- Motion gate: inline and first so the stamp beats first paint. -->
    <script>document.documentElement.setAttribute('data-omega-motion', 'true');</script>
    <!-- The first-paint script, a deferred module. -->
    <script type="module" src="/assets/js/first-paint.js"></script>
    <script>
      // a comment-looking string inside a script body is script text: <!-- keep -->
      const marker = "<!-- not a comment -->";
    </script>
    <title>T</title>
  </head>
  <body><p>hi</p></body>
</html>`;

// The code a copy button can hold in its attribute, each a thing the minifier takes out of a page where it is real
const COPIED = {
  'a script': '<script>alert(1)</script>',
  'the opening tag of a script': 'see <script> tag',
  'a comment': '<!-- note --> text',
  'a JSON-LD script': '<script type="application/ld+json">{ "a": 1 }</script>',
  'an IE conditional': '<!--[if IE]><p>old</p><![endif]-->',
};

/** A copy button that holds `code`, with a real comment and a real script after it. */
const copyPage = (code) => `<button data-code='${code}'>Copy</button><!-- a note --><p>After</p><script>\n  alert( 1 );\n</script>`;

// Omega's own css and js that runs on a built page: web's, and the client's as a build takes it. The vendored
// Bootstrap is left out.
const PAGE_CODE = [...['core', 'defaults', 'runtime', 'scaffold', 'themes'].map((folder) => path.join(WEB, folder)), path.join(CLIENT_DIR, 'dist', 'modules')];
const CODE_FILE = /\.(?:js|scss|css|html|md)$/;

// The minifier keeps the type of an `input`, whose default is another one
const SELECTS_SUBMIT = /(?<!\binput)\[type=\\?["']?submit\\?["']?\]/;
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*)/;

/** Each line of a file that selects a button by `type="submit"`, a comment left out, as `<path>:<line>`. */
function submitSelectors(folder) {
  return fs.readdirSync(folder, { recursive: true })
    .filter((file) => CODE_FILE.test(file) && !file.split(path.sep).includes('bootstrap'))
    .flatMap((file) => fs.readFileSync(path.join(folder, file), 'utf8').split('\n').flatMap((line, index) => (
      SELECTS_SUBMIT.test(line) && !COMMENT_LINE.test(line) ? [`${path.join(folder, file)}:${index + 1}`] : [])));
}

describe('minify-html', () => {
  test('minifyHtml: a button loses type="submit", the default, so no css or js of omega selects one by it', () => {
    const $ = cheerio.load(minifyHtml('<form><button type="submit" data-action="go">Go</button><button type="button">Stop</button><input type="submit"></form>'));

    assert.deepStrictEqual($('form').children().get().map(($one) => $one.attribs.type), [undefined, 'button', 'submit']);
    assert.deepStrictEqual(PAGE_CODE.flatMap(submitSelectors), [], 'select it by its data-action, or by `button:not([type="button"], [type="reset"])`');
  });

  test('minifyHtml: collapses whitespace/comments, JSON-LD stays valid JSON, IE conditional survives', () => {
    const out = minifyHtml(PAGE);

    assert.ok(out.length < PAGE.length, 'output smaller');
    assert.ok(!out.includes('a comment the minifier should eat'), 'comments stripped');
    assert.ok(out.includes('<!--[if lte IE 11]>'), 'IE conditional restored verbatim');

    const jsonLd = out.match(/<script type=["']?application\/ld\+json["']?>(.*?)<\/script>/);
    assert.ok(jsonLd, 'JSON-LD script present');
    assert.deepStrictEqual(JSON.parse(jsonLd[1]), { '@context': 'https://schema.org', name: 'MiniCo' });
    assert.ok(!jsonLd[1].includes('\n'), 'JSON-LD minified');

    assert.ok(out.includes('console.log(greeting)') || out.includes('console.log("hello")'), 'inline script esbuild-minified');
    assert.ok(out.includes('src=/assets/js/main.js') || out.includes('src="/assets/js/main.js"'), 'external script untouched by extraction');
  });

  test('minifyHtml: broken JSON-LD and unparseable inline scripts ship verbatim: never a failed page', () => {
    const broken = '<script type="application/ld+json">{not json}</script><script>const = broken(</script><p>  ok  </p>';
    const out = minifyHtml(broken);
    assert.ok(out.includes('{not json}'), 'unparseable JSON-LD verbatim');
    assert.ok(out.includes('const = broken('), 'unparseable script verbatim');
  });

  test('minifyHtml: a script of plain JSON keeps a list, and an object with nothing in it', () => {
    for (const data of ['[1, 2]', '{}']) {
      const out = minifyHtml(`<script type="application/json">${data}</script>`);

      assert.strictEqual(cheerio.load(out)('script').text().replace(/\s/g, ''), data.replace(' ', ''));
    }
  });

  // The pair in the second makes a browser read past the script's own closing tag, which neither half does alone
  for (const [what, escaped, meant] of [
    ['a closing tag', '\\u003c/script>', '</script>'],
    ['the start of a comment and of a script', '\\u003c!-- \\u003cscript>', '<!-- <script>'],
  ]) {
    test(`minifyHtml: JSON-LD whose text holds ${what}, escaped, keeps it and ends where it did`, () => {
      const $ = cheerio.load(minifyHtml(`<script type="application/ld+json">{ "name": "a ${escaped} b" }</script><p>After</p>`));

      assert.deepStrictEqual(JSON.parse($('script').text()), { name: `a ${meant} b` });
      $('script').remove();
      assert.strictEqual($('body').text(), 'After', 'the words of the page alone');
    });
  }

  test('a head comment that mentions <script keeps every tag that follows it', () => {
    const out = minifyHtml(COMMENTED_HEAD);

    assert.ok(out.includes('<meta charset=utf-8>'), 'the charset meta ships');
    assert.ok(out.includes('rel=preconnect'), 'the preconnect ships');
    assert.ok(out.includes('setAttribute("data-omega-motion","true")'), 'the motion stamp ships, minified');
    assert.ok(out.includes('first-paint.js'), 'the module script ships');
    assert.strictEqual(vm.runInNewContext(`${cheerio.load(out)('script').last().text()}\nmarker`), '<!-- not a comment -->', 'a comment-shaped string inside a script body is script text');
    assert.ok(!out.includes('Analytics origins'), 'the ordinary comments are still eaten');
  });

  for (const [what, code] of Object.entries(COPIED)) {
    test(`minifyHtml: an attribute that holds ${what} keeps its value, and none of it is shown on the page`, () => {
      const out = minifyHtml(copyPage(code));
      const $ = cheerio.load(out);
      $('script').remove();

      assert.strictEqual(Object.fromEntries(attributesOf(tagsOf(out).join('')))['data-code'], code);
      assert.strictEqual($('body').text(), 'CopyAfter', 'the words of the page alone');
    });
  }

  test('minifyHtml: after an attribute that mentions <script, a real comment is dropped and a real script made small', () => {
    const out = minifyHtml(copyPage(COPIED['the opening tag of a script']));

    assert.match(cheerio.load(out)('script').text(), /^alert\(1\);?$/);
    assert.ok(!out.includes('a note'), 'the comment is dropped');
  });

  test('minifyHtml: an inline script holding an es2021 form ships in its es2020 form', () => {
    const out = minifyHtml('<p>x</p><script>window.omegaFloor ??= "FLOOR_SENTINEL";</script>');

    assert.ok(out.includes('FLOOR_SENTINEL'), 'the script was minified, not dropped');
    assert.ok(!out.includes('??='), 'the logical assignment is lowered');
    assert.ok(out.includes('??'), 'into the es2020 nullish form');
  });

  test('engine: production builds minify .html outputs; dev builds and meta-files stay readable', async () => {
    const prod = await buildWith(miniData, { environment: 'production' }, 'minify-prod');
    const dev = await buildWith(miniData, {}, 'minify-dev');

    const prodHome = prod.get('/');
    const devHome = dev.get('/');
    assert.ok(prodHome.length < devHome.length, 'production page smaller than dev render');
    // IE conditional comments are preserved VERBATIM (indentation and all):
    // judge minification on everything outside them
    const outsideConditionals = prodHome.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/g, '');
    assert.ok(!/\n\s{4,}</.test(outsideConditionals), 'no indented markup survives in production');
    assert.ok(prodHome.includes('<!--[if lte IE 11]>'), 'the head IE conditional survived the real build');
    assert.ok(prodHome.includes('data-theme-id'), 'markup semantics intact');

    // Meta-files ship exactly as rendered even in production (non-.html outputs)
    assert.ok(prod.get('/robots.txt').includes('\n'), 'robots.txt untouched');
    JSON.parse(prod.get('/pages.json'));
    assert.ok(prod.get('/sitemap.xml').includes('\n  '), 'sitemap keeps its template shape');
  });
});
