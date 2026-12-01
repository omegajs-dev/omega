/**
 * register-liquid.test.js — the adapter against REAL LiquidJS.
 *
 * Proves the whole surface works through an actual engine render: filters in
 * templates, block/inline tags, context-coupled filters (liquify /
 * content_format / increment_return), the omega_* helper pack and the retired
 * Jekyll names that throw, and the collection-backed tags: the exact wiring
 * the Eleventy spike will use.
 */

const { describe, test, expect } = require('@omega.js/devkit/test');
const path = require('path');
const { Liquid } = require('liquidjs');
const { registerLiquid } = require('../src/register-liquid.js');
const { COMPAT_REPLACEMENTS } = require('../src/jekyll-compat.js');

const FIXTURES = path.join(__dirname, 'fixtures');

const SITE = {
  url: 'https://bakeoff.example.com',
  baseurl: '',
  brand: { name: 'Bakeoff' },
  translation: { default: 'en', languages: ['en', 'es'] },
};

// The thrower's whole message, the `<name>` placeholder included.
function jekyllThrow(old, successor) {
  return new RegExp(`\\[@omega\\.js/template-kit\\] ${old} is a Jekyll filter: use ${successor} \\(npx omega migrate --target=<name> --execute rewrites it\\)`);
}

function makeEngine(overrides = {}) {
  const engine = new Liquid();
  registerLiquid(engine, {
    site: SITE,
    getCollection: overrides.getCollection,
    getCollectionNames: overrides.getCollectionNames,
    fileExists: overrides.fileExists,
    markdown: overrides.markdown,
    logos: { dir: path.join(FIXTURES, 'logos') },
  });
  return engine;
}

describe('register-liquid', () => {
  test('omega_ filters render through the engine', async () => {
    const engine = makeEngine();

    expect(await engine.parseAndRender('{{ "hello world" | omega_title_case }}')).toBe('Hello World');
    expect(await engine.parseAndRender('{{ 10000 | omega_commaify }}')).toBe('10,000');
    expect(await engine.parseAndRender('{{ "hello" | omega_hash: 1000 }}')).toBe('994');
    expect(await engine.parseAndRender('{{ 5 | omega_pluralize: "post", "posts" }}')).toBe('posts');
    expect(await engine.parseAndRender('{{ "https://x.com/a.png" | omega_cachebreak }}')).toMatch(/a\.png\?cb=\d+$/);
  });

  test('omega_liquify recursively resolves through the render scope', async () => {
    const engine = makeEngine();
    const scope = { nested: '{{ inner }}', inner: 'DEEP', wrapper: 'A {{ nested }} Z' };

    expect(await engine.parseAndRender('{{ wrapper | omega_liquify }}', scope)).toBe('A DEEP Z');
  });

  test('omega_content_format markdownifies only for .md pages', async () => {
    const markdown = (str) => `<md>${str}</md>`;
    const engine = makeEngine({ markdown });

    const mdScope = { page: { extension: '.md' }, body: 'hello {{ page.extension }}' };
    expect(await engine.parseAndRender('{{ body | omega_content_format }}', mdScope)).toBe('<md>hello .md</md>');

    const htmlScope = { page: { extension: '.html' }, body: 'hello' };
    expect(await engine.parseAndRender('{{ body | omega_content_format }}', htmlScope)).toBe('hello');
  });

  test('omega_increment_return counts within one render and resets across renders', async () => {
    const engine = makeEngine();
    const tpl = '{{ 1 | omega_increment_return }}-{{ 1 | omega_increment_return }}-{{ 2 | omega_increment_return }}';

    expect(await engine.parseAndRender(tpl)).toBe('1-2-4');
    expect(await engine.parseAndRender(tpl)).toBe('1-2-4'); // fresh context => fresh counter
  });

  test('block tags work in-template with rendered inner content', async () => {
    const engine = makeEngine();
    const tpl = '{% iftruthy user %}Hi {{ user }}{% endiftruthy %}{% iffalsy user %}Guest{% endiffalsy %}';

    expect(await engine.parseAndRender(tpl, { user: 'Ian' })).toBe('Hi Ian');
    expect(await engine.parseAndRender(tpl, { user: '' })).toBe('Guest');
    expect(await engine.parseAndRender(tpl, {})).toBe('Guest');
  });

  test('iffile renders through the injected fileExists', async () => {
    const engine = makeEngine({ fileExists: (p) => p === '/exists.png' });
    const tpl = '{% iffile "/exists.png" %}YES{% endiffile %}{% iffile "/nope.png" %}NO{% endiffile %}';

    expect(await engine.parseAndRender(tpl)).toBe('YES');
  });

  test('urlmatches reads page.url from the render scope', async () => {
    const engine = makeEngine();
    const tpl = '{% urlmatches "/about", "current" %}';

    expect(await engine.parseAndRender(tpl, { page: { url: '/about/index.html' } })).toBe('current');
    expect(await engine.parseAndRender(tpl, { page: { url: '/pricing' } })).toBe('');
  });

  test('omega_logo renders an inline SVG through the engine', async () => {
    const engine = makeEngine();

    const logo = await engine.parseAndRender('{% omega_logo acme %}');
    expect(logo).toMatch(/id="acme-\d+-grad"/);
  });

  test('omega_external uses the configured site.url', async () => {
    const engine = makeEngine();
    expect(await engine.parseAndRender('{% omega_external "pricing" %}')).toBe('https://bakeoff.example.com/pricing');
  });

  test('omega_translation_url uses the configured site.translation', async () => {
    const engine = makeEngine();
    expect(await engine.parseAndRender('{% omega_translation_url "es", "/pricing" %}')).toBe('/es/pricing');
    expect(await engine.parseAndRender('{% omega_translation_url "en", "/pricing" %}')).toBe('/pricing');
  });

  test('collection-backed tags resolve through injected accessors', async () => {
    const team = [{ id: '/team/ian', url: '/team/ian', data: { member: { name: 'Ian' } } }];
    const posts = [{ id: '/posts/2024-01-15-hello', url: '/blog/hello', data: { title: 'Hello World' } }];
    const engine = makeEngine({
      getCollection: (name) => (name === 'team' ? team : name === 'posts' ? posts : []),
      getCollectionNames: () => ['team', 'posts'],
    });

    expect(await engine.parseAndRender('{% omega_member "ian" %}')).toBe('Ian');
    expect(await engine.parseAndRender('{% omega_post "hello" %}')).toBe('Hello World');
    expect(await engine.parseAndRender('{% omega_post "hello", "url" %}')).toBe('https://bakeoff.example.com/blog/hello');
  });

  test('#830: each renamed helper renders through the engine as its Jekyll name did', async () => {
    const engine = makeEngine({ markdown: (str) => `<p>${str.trim()}</p>` });

    expect(await engine.parseAndRender('{{ "Hello World & Friends" | omega_slugify }}')).toBe('hello-world-friends');
    expect(await engine.parseAndRender('{{ "# Hi" | omega_markdownify }}')).toBe('<p># Hi</p>');
    expect(await engine.parseAndRender('{{ "/about" | omega_relative_url }}')).toBe('/about');
    expect(await engine.parseAndRender('{{ "/about" | omega_absolute_url }}')).toBe('https://bakeoff.example.com/about');
    expect(await engine.parseAndRender('{{ "<b>hi</b> there" | omega_strip_html }}')).toBe('hi there');
    expect(await engine.parseAndRender('{{ "one two three" | omega_number_of_words }}')).toBe('3');

    const scope = { items: [{ type: 'post', n: 1 }, { type: 'page', n: 2 }, { type: 'post', n: 3 }] };
    const filtered = await engine.parseAndRender(
      '{% assign posts = items | omega_where: "item", "item.type == \'post\'" %}{{ posts | size }}',
      scope
    );
    expect(filtered).toBe('2');
    const grouped = await engine.parseAndRender(
      '{% assign groups = items | omega_group_by: "item", "item.type" %}{% for group in groups %}{{ group.name }}:{{ group.size }};{% endfor %}',
      scope
    );
    expect(grouped).toBe('post:2;page:1;');

    const date = { date: new Date('2024-01-15T12:00:00Z') };
    expect(await engine.parseAndRender('{{ date | omega_date_xmlschema }}', date)).toBe('2024-01-15T12:00:00+00:00');
    expect(await engine.parseAndRender('{{ date | omega_date_rfc822 }}', date)).toBe('Mon, 15 Jan 2024 12:00:00 +0000');
  });

  test('#830: jsonify throws naming omega_jsonify; omega_jsonify is compact, and pretty with an indent', async () => {
    const engine = makeEngine();
    const scope = { obj: { a: 1 } };

    await expect(engine.parseAndRender('{{ obj | jsonify }}', scope)).rejects.toThrow(jekyllThrow('jsonify', 'omega_jsonify'));
    expect(await engine.parseAndRender('{{ obj | omega_jsonify }}', scope)).toBe('{"a":1}');
    expect(await engine.parseAndRender('{{ obj | omega_jsonify: 2 }}', scope)).toBe('{\n  "a": 1\n}');
  });

  test('#830: every retired Jekyll name throws through the engine, naming its successor and the migrate fix', async () => {
    const engine = makeEngine({ markdown: (str) => str });
    const retired = Object.entries(COMPAT_REPLACEMENTS);

    expect(retired.length, 'the whole table is walked').toBe(11);
    for (const [old, successor] of retired) {
      await expect(engine.parseAndRender(`{{ "x" | ${old} }}`), `${old} fails the render`).rejects.toThrow(jekyllThrow(old, successor));
    }
  });

  test('variable-resolver arguments flow through real tag markup', async () => {
    const engine = makeEngine();
    const scope = { platformName: 'es' };

    // unquoted variable resolves; quoted literal stays literal (unknown codes
    // echo back DOWNCASED — Ruby downcases before the lookup)
    expect(await engine.parseAndRender('{% omega_language platformName %}', scope)).toBe('Spanish');
    expect(await engine.parseAndRender('{% omega_language "platformName" %}')).toBe('platformname');
  });
});
