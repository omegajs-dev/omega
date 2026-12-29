/**
 * filters.test.js — omega_* filter semantics, incl. Ruby-parity pins.
 *
 * Parity values, as real Ruby answers them:
 *   Digest::MD5.hexdigest('hello').hex % 1000 == 994
 *   Digest::MD5.hexdigest('somiibo').hex % 360 == 305
 *   'hello WORLD' per-word capitalize == 'Hello World'
 * One divergence: Ruby's commaify groups DECIMAL digits too ('1,234.5,678'),
 * ours only the whole part ('1,234.5678'). The helpers with a Jekyll twin are
 * pinned through a real engine by the names templates are written against.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { Liquid } = require('liquidjs');
const filters = require('../src/filters.js');
const { registerLiquid } = require('../src/register-liquid.js');

// strictFilters: an unregistered name throws instead of passing its input through.
function render(template, scope = {}, options = {}) {
  const engine = new Liquid({ strictFilters: true });
  registerLiquid(engine, { site: options.site || {}, markdown: options.markdown });
  return engine.parseAndRender(template, scope);
}

// One line per group, `name:size=titles;`, so order inside and across groups shows.
const GROUPS = '{% assign groups = items | omega_group_by: "item", expr %}{% for group in groups %}{{ group.name }}:{{ group.size }}={{ group.items | map: "title" | join: "," }};{% endfor %}';
const WHERE_VIEWS = '{% assign kept = items | omega_where: "item", expr %}{{ kept | map: "views" | join: "," }}';

describe('filters', () => {
  test('omegaStripAds removes ad-unit blocks and adunit includes', () => {
    const input = 'before\n<ad-unit>\nstuff\n</ad-unit>\nafter {% include /master/modules/adunits/banner.html %} end';
    const out = filters.omegaStripAds(input);
    assert.ok(!out.includes('ad-unit'));
    assert.ok(!out.includes('adunits'));
    assert.ok(out.includes('before'));
    assert.ok(out.includes('after'));
    assert.ok(out.includes('end'));
  });

  test('omegaJsonEscape escapes without surrounding quotes', () => {
    assert.strictEqual(filters.omegaJsonEscape('say "hi"\nnow'), 'say \\"hi\\"\\nnow');
    assert.strictEqual(filters.omegaJsonEscape('back\\slash'), 'back\\\\slash');
  });

  test('a missing value is `null` to omega_jsonify and nothing to omega_json_escape', async () => {
    assert.strictEqual(await render('[{{ missing | omega_jsonify }}]["{{ missing | omega_json_escape }}"]'), '[null][""]');
    assert.strictEqual(await render('"{{ cleared | omega_json_escape }}"', { cleared: null }), '""');
  });

  test('omegaHash matches Ruby full-hexdigest BigInt semantics', () => {
    assert.strictEqual(filters.omegaHash('hello', 1000), 994);
    assert.strictEqual(filters.omegaHash('somiibo', 360), 305);
    // Deterministic
    assert.strictEqual(filters.omegaHash('hello', 1000), filters.omegaHash('hello', 1000));
  });

  test('omegaRandom stays in [0, max)', () => {
    for (let i = 0; i < 50; i++) {
      const value = filters.omegaRandom(10);
      assert.ok(value >= 0 && value < 10 && Number.isInteger(value));
    }
  });

  test('omegaTitleCase matches Ruby per-word capitalize', () => {
    assert.strictEqual(filters.omegaTitleCase('hello WORLD'), 'Hello World');
    assert.strictEqual(filters.omegaTitleCase('social media automation'), 'Social Media Automation');
  });

  test('omega_title_case renders a word and a number a template hands it', async () => {
    assert.strictEqual(await render('{{ "hello WORLD" | omega_title_case }}'), 'Hello World');
    assert.strictEqual(await render('{{ year | omega_title_case }}', { year: 2024 }), '2024');
  });

  test('omegaJsonify is compact by default and pretty-prints with an indent', () => {
    assert.strictEqual(filters.omegaJsonify({ a: 1, b: [2, 3] }), '{"a":1,"b":[2,3]}');
    assert.strictEqual(filters.omegaJsonify('hi'), '"hi"');
    assert.strictEqual(filters.omegaJsonify({ a: 1 }, 2), '{\n  "a": 1\n}');
    assert.strictEqual(filters.omegaJsonify({ a: 1 }, 4), '{\n    "a": 1\n}');

    // It took over jsonify's call sites, JSON feeds among them: an absent
    // value emits null (Ruby nil.to_json parity), never an empty slot.
    assert.strictEqual(filters.omegaJsonify(null), 'null');
    assert.strictEqual(filters.omegaJsonify(undefined), 'null');
  });

  test('omegaAppendParam handles bare and existing query strings', () => {
    assert.strictEqual(filters.omegaAppendParam('https://x.com/img.png', 'cb', '123'), 'https://x.com/img.png?cb=123');
    assert.strictEqual(filters.omegaAppendParam('https://x.com/img.png?w=200', 'cb', '123'), 'https://x.com/img.png?w=200&cb=123');
    assert.strictEqual(filters.omegaAppendParam('', 'cb', '1'), '');
    assert.strictEqual(filters.omegaAppendParam(null, 'cb', '1'), null);
  });

  test('omegaCachebreak appends a process-consistent cb param', () => {
    const a = filters.omegaCachebreak('https://x.com/a.png');
    const b = filters.omegaCachebreak('https://x.com/b.png?w=1');
    assert.match(a, /^https:\/\/x\.com\/a\.png\?cb=\d+$/);
    assert.match(b, /&cb=\d+$/);
    assert.strictEqual(a.split('cb=')[1], b.split('cb=')[1]);
    assert.strictEqual(a.split('cb=')[1], filters.CACHE_TIMESTAMP);
  });

  test('omegaPluralize picks singular only for exactly 1', () => {
    assert.strictEqual(filters.omegaPluralize(1, 'post', 'posts'), 'post');
    assert.strictEqual(filters.omegaPluralize(5, 'post', 'posts'), 'posts');
    assert.strictEqual(filters.omegaPluralize(0, 'post', 'posts'), 'posts');
    assert.strictEqual(filters.omegaPluralize(2, 'box'), 'boxs'); // Ruby parity: naive default
  });

  test('omegaCommaify formats integers and passes junk through', () => {
    assert.strictEqual(filters.omegaCommaify(10000), '10,000');
    assert.strictEqual(filters.omegaCommaify('1234567'), '1,234,567');
    assert.strictEqual(filters.omegaCommaify('-1234567'), '-1,234,567');
    assert.strictEqual(filters.omegaCommaify('1234.5678'), '1,234.5678'); // divergence: Ruby gives '1,234.5,678'
    assert.strictEqual(filters.omegaCommaify('not a number'), 'not a number');
    assert.strictEqual(filters.omegaCommaify(''), '');
    assert.strictEqual(filters.omegaCommaify(null), null);
    assert.strictEqual(filters.omegaCommaify(123), '123');
  });

  test('omega_price writes a price with the cents it has, and nothing for a missing one', async () => {
    const source = '{{ 750 | omega_price: currency }} {{ 199000 | omega_price: currency }} [{{ missing | omega_price: currency }}]';

    assert.strictEqual(await render(source, { currency: 'USD' }), '7.50 1,990 []');
    assert.strictEqual(await render('{{ 1000 | omega_price: currency }}', { currency: 'JPY' }), '1,000');
  });

  test('omega_money writes a price card\'s price in a currency, and omega_currency_sign its sign alone', async () => {
    const written = await render('{{ 950 | omega_money: currency }} {{ 1000 | omega_money: currency }} {{ currency | omega_currency_sign }}', { currency: 'EUR' });

    assert.strictEqual(written, '€9.50 €10 €');
  });

  test('omega_decimal writes a price as search engines read one: bare, with every digit its currency has', async () => {
    assert.strictEqual(await render('{{ 750 | omega_decimal: currency }} {{ 199000 | omega_decimal: currency }}', { currency: 'USD' }), '7.50 1990.00');
    assert.strictEqual(await render('{{ 1000 | omega_decimal: currency }}', { currency: 'JPY' }), '1000');
  });

  test('createIncrementReturn accumulates per registers object', () => {
    const registers = {};
    const increment = filters.createIncrementReturn(() => registers);
    assert.strictEqual(increment(1), 1);
    assert.strictEqual(increment(1), 2);
    assert.strictEqual(increment(5), 7);

    const fresh = {};
    const increment2 = filters.createIncrementReturn(() => fresh);
    assert.strictEqual(increment2(1), 1);
  });

  test('createLiquify renders recursively with depth + no-change guards', () => {
    const scope = { a: '{{ b }}', b: 'done' };
    const render = (str) => str.replace(/\{\{ *(\w+) *\}\}/g, (m, key) => scope[key] ?? m);

    const liquify = filters.createLiquify(render);
    assert.strictEqual(liquify('x {{ a }} y'), 'x done y');
    assert.strictEqual(liquify(null), '');
    // Unresolvable syntax stops on no-change instead of looping
    assert.strictEqual(liquify('{{ missing }}'), '{{ missing }}');
  });

  test('createContentFormat markdownifies only .md pages', () => {
    const render = (str) => str;
    const markdown = (str) => `<p>${str}</p>`;

    const forMd = filters.createContentFormat(render, { markdown, getPage: () => ({ extension: '.md' }) });
    assert.strictEqual(forMd('hello'), '<p>hello</p>');

    const forHtml = filters.createContentFormat(render, { markdown, getPage: () => ({ extension: '.html' }) });
    assert.strictEqual(forHtml('hello'), 'hello');

    assert.strictEqual(forMd(null), '');
  });

  test('omega_slugify answers the client slugifier rule: apostrophes deleted, runs dashed, edges trimmed', async () => {
    // The case table lives with the one slugifier, in the client's suite.
    assert.strictEqual(await render('{{ s | omega_slugify }}', { s: " Beginner's Guides & More " }), 'beginners-guides-more');
  });

  test('omega_date_xmlschema and omega_date_rfc822 render in UTC regardless of the builder timezone', async () => {
    const xml = (d) => render('{{ d | omega_date_xmlschema }}', { d });
    const rfc = (d) => render('{{ d | omega_date_rfc822 }}', { d });
    const date = new Date('2008-11-07T13:07:54Z');

    assert.strictEqual(await xml(date), '2008-11-07T13:07:54+00:00');
    assert.strictEqual(await rfc(date), 'Fri, 07 Nov 2008 13:07:54 +0000');

    // A UTC midnight must not shift a day: the dated-filename convention.
    assert.strictEqual(await xml('2024-01-15T00:00:00Z'), '2024-01-15T00:00:00+00:00');
    assert.strictEqual(await rfc('2024-01-15T00:00:00Z'), 'Mon, 15 Jan 2024 00:00:00 +0000');
  });

  test('an unparseable date passes through the omega_date_* filters untouched', async () => {
    assert.strictEqual(await render('{{ d | omega_date_xmlschema }}', { d: 'not a date' }), 'not a date');
    assert.strictEqual(await render('{{ d | omega_date_rfc822 }}', { d: 'not a date' }), 'not a date');

    // An invalid Date OBJECT is unparseable too, never "NaN-NaN-NaN" in a page.
    const invalid = new Date('not a date');
    assert.strictEqual(await render('{{ d | omega_date_xmlschema }}', { d: invalid }), 'Invalid Date');
    assert.strictEqual(await render('{{ d | omega_date_rfc822 }}', { d: invalid }), 'Invalid Date');
  });

  test('omega_strip_html drops tags and removes script/style/comment contents entirely', async () => {
    const strip = (s) => render('{{ s | omega_strip_html }}', { s });

    assert.strictEqual(await strip('<b>hi</b> there'), 'hi there');
    assert.strictEqual(await strip('a<script>var x = 1;</script>b'), 'ab');
    assert.strictEqual(await strip('a<style>.x { color: red }</style>b'), 'ab');
    assert.strictEqual(await strip('a<!-- secret -->b'), 'ab');
    assert.strictEqual(await strip('<p>multi\nline</p>'), 'multi\nline');
  });

  test('omega_number_of_words counts whitespace-separated words', async () => {
    const count = (s) => render('{{ s | omega_number_of_words }}', { s });

    assert.strictEqual(await count('one two three'), '3');
    assert.strictEqual(await count('  padded   words  '), '2');
    assert.strictEqual(await count('one\ntwo\tthree four'), '4');
    assert.strictEqual(await count(''), '0');
    assert.strictEqual(await count('   '), '0');
  });

  test('omega_relative_url prefixes the baseurl and always yields a rooted path', async () => {
    const rel = (url, site) => render('{{ url | omega_relative_url }}', { url }, { site });

    assert.strictEqual(await rel('/blog', { baseurl: '/docs' }), '/docs/blog');
    assert.strictEqual(await rel('blog', { baseurl: '/docs' }), '/docs/blog');
    assert.strictEqual(await rel('/', { baseurl: '/docs' }), '/docs/');

    // A trailing slash on the baseurl must not double up.
    assert.strictEqual(await rel('/blog', { baseurl: '/docs/' }), '/docs/blog');

    // No baseurl at all is the common case.
    assert.strictEqual(await rel('blog', {}), '/blog');
  });

  test('omega_absolute_url prefixes site.url, and leaves already-absolute URLs alone', async () => {
    const site = { url: 'https://example.com/', baseurl: '/docs' };
    const abs = (url) => render('{{ url | omega_absolute_url }}', { url }, { site });

    assert.strictEqual(await abs('/blog'), 'https://example.com/docs/blog');
    assert.strictEqual(await abs('blog'), 'https://example.com/docs/blog');
    assert.strictEqual(await abs('https://cdn.example.com/x.png'), 'https://cdn.example.com/x.png');
    assert.strictEqual(await abs('http://cdn.example.com/x.png'), 'http://cdn.example.com/x.png');
  });

  test('omega_markdownify passes through without a converter and renders with one', async () => {
    const markdown = (md) => `<p>${md}</p>`;

    assert.strictEqual(await render('{{ s | omega_markdownify }}', { s: '**bold**' }), '**bold**');
    assert.strictEqual(await render('{{ s | omega_markdownify }}', { s: 'hi' }, { markdown }), '<p>hi</p>');

    // Absent input renders empty, never "null"/"undefined" text in the page.
    assert.strictEqual(await render('{{ s | omega_markdownify }}', { s: null }), '');
    assert.strictEqual(await render('{{ s | omega_markdownify }}'), '');
  });

  test('omega_where supports the comparison subset, literals, and bare truthiness', async () => {
    const items = [
      { type: 'post', views: 10, tags: ['a', 'b'], draft: true },
      { type: 'page', views: 3, tags: ['c'], draft: false },
      { type: 'post', views: 25, tags: [] },
    ];
    const views = (expr, list = items) => render(WHERE_VIEWS, { items: list, expr });

    assert.strictEqual(await views("item.type == 'post'"), '10,25');
    assert.strictEqual(await views("item.type != 'post'"), '3');
    assert.strictEqual(await views('item.views > 5'), '10,25');
    assert.strictEqual(await views('item.views >= 10'), '10,25');
    assert.strictEqual(await views('item.views < 10'), '3');
    assert.strictEqual(await views('item.views <= 10'), '10,3');
    assert.strictEqual(await views("item.tags contains 'b'"), '10');

    // Bare path: truthiness. `false` and a missing key both fail.
    assert.strictEqual(await views('item.draft'), '10');

    // A path on some OTHER variable name never resolves.
    assert.strictEqual(await views("other.type == 'post'"), '');

    // Absent input is an empty list, and a single item is treated as a list.
    const size = '{% assign kept = items | omega_where: "item", expr %}{{ kept | size }}';
    assert.strictEqual(await render(size, { items: null, expr: 'item.draft' }), '0');
    assert.strictEqual(await render(size, { items: items[0], expr: 'item.draft' }), '1');
  });

  test('omega_group_by buckets by the stringified expression value with sizes', async () => {
    const items = [
      { type: 'post', title: 'a' },
      { type: 'page', title: 'b' },
      { type: 'post', title: 'c' },
    ];

    assert.strictEqual(await render(GROUPS, { items, expr: "item.type == 'post'" }), 'true:2=a,c;false:1=b;');
  });

  test('omega_group_by on a BARE path buckets by VALUE, one group per distinct value', async () => {
    const items = [
      { type: 'post', title: 'a' },
      { type: 'page', title: 'b' },
      { title: 'c' },
      { type: 'post', title: 'd' },
    ];

    // Groups appear in first-seen order; an absent value groups under '' so a
    // rendered group name is never the text "undefined".
    assert.strictEqual(await render(GROUPS, { items, expr: 'item.type' }), 'post:2=a,d;page:1=b;:1=c;');
  });

  test('omega_group_by keeps input order inside a group and buckets numbers by value', async () => {
    const items = [{ n: 2, title: 'a' }, { n: 1, title: 'b' }, { n: 2, title: 'c' }];

    assert.strictEqual(await render(GROUPS, { items, expr: 'item.n' }), '2:2=a,c;1:1=b;');
  });
});
