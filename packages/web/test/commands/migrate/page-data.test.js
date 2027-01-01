/**
 * `omega migrate` and a page's own data: a page may hold data under a name the
 * config has too, such as `features`. The command changes a read of the config's,
 * leaves the pages' own as it stands, and names a place where both are possible.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/web/test');
const { migrateTarget } = require('../../../dist/migrate/index.js');
const { buildSite } = require('../../lib/build.js');

const BRAND = { id: 'acme', name: 'Acme', url: 'https://acme.test' };
const CONFIG = JSON.stringify({ brand: BRAND, targets: { web: { type: 'web' } } });

/** A template's text: the lines of its head between two fences, then its body. */
const template = (head, body = '') => `---\n${head.join('\n')}\n---\n${body}\n`;

const LAYOUT = 'src/_layouts/platform.html';
const PAGE = 'src/pages/platforms/one.html';
const OTHER_PAGE = 'src/pages/platforms/two.html';
const DATA = 'src/pages/platforms/one.11tydata.json';
const OTHER_DATA = 'src/pages/platforms/two.11tydata.json';

const HEADLINE = 'What you get';
const FEATURES = JSON.stringify({ features: { headline: HEADLINE } });
const FEATURES_HEAD = ['features:', `  headline: "${HEADLINE}"`];
const READS_FEATURES = '<h2>{{ resolved.features.headline }}</h2>';

/** The head of a page on the platform layout, at an address of its own. */
const pageHead = (name) => ['layout: platform', `permalink: /platforms/${name}`];

// The smallest website whose layout reads its page's own data
const OWN_DATA = {
  [LAYOUT]: template(['layout: frontend/core/base'], READS_FEATURES),
  [PAGE]: template(pageHead('one')),
  [DATA]: FEATURES,
};

/** The report's line on a read that may be the page's own or the config's. */
const eitherLine = (file, line) => `${path.normalize(file)}:${line}: \`resolved.features\` left alone: a page here may set \`features\` itself, and the config has it too. Make it \`resolved.config.features\` if the config was meant`;

/** The report's line on a section that stays in a page's head, where the build takes none. */
const headLine = (file, line, key) => `${path.normalize(file)}:${line}: \`${key}\` stays, and the build takes no config section's name in a page's head: put it under \`config:\` if the config was meant, else move it to \`${path.parse(file).name}.11tydata.json\` as this page's own data`;

/** The report's line on a document's own section that nothing reads. */
const documentLine = (file, line) => `${path.normalize(file)}:${line}: \`theme\` stays this document's own. Put it under \`config:\` if it was meant for the config`;

/** One `omega migrate --execute` over a website: `changed` and `due` as it reports them, and each file after it. */
function migrate(root) {
  const { due, changed, errors } = migrateTarget(root, { execute: true });
  assert.deepStrictEqual(errors, []);
  return {
    due,
    changed,
    read: (file) => fs.readFileSync(path.join(root, file), 'utf8'),
    linesOn: (file) => [...changed, ...due].filter((line) => line.includes(path.normalize(file))),
  };
}

/** A website of its own holding these files, its config beside them. */
const website = (files) => writeTree({ 'config/omega.json5': CONFIG, ...files }, 'omega-migrate-page-data-');

/** Each of these files with the text the run left it. */
const textsOf = (run, names) => Object.fromEntries(names.map((name) => [name, run.read(name)]));

/** These files are as they were, and no line of the report names one. */
function assertLeft(run, files, names) {
  for (const name of names) {
    assert.strictEqual(run.read(name), files[name], `${name} is as it was`);
    assert.deepStrictEqual(run.linesOn(name), [], `no line names ${name}`);
  }
}

describe('migrate: a page\'s own data', () => {
  test('a layout that reads the features its page\'s data file sets stays, and nothing is named', () => {
    const run = migrate(website(OWN_DATA));

    assertLeft(run, OWN_DATA, [LAYOUT, DATA]);
  });

  test('one page that sets the name is enough: the layout stays beside a page without it', () => {
    const files = { ...OWN_DATA, [OTHER_PAGE]: template(pageHead('two')) };

    assertLeft(migrate(website(files)), files, [LAYOUT]);
  });

  /** The smallest website with its data in another file. */
  const dataIn = (file, text) => ({ [LAYOUT]: OWN_DATA[LAYOUT], [PAGE]: OWN_DATA[PAGE], [file]: text });

  for (const [where, file, text] of [
    ['a plain .json file beside the page', 'src/pages/platforms/one.json', FEATURES],
    ['the data file of src/ itself', 'src/src.11tydata.json', FEATURES],
    ['src/_data/features.json', 'src/_data/features.json', JSON.stringify({ headline: HEADLINE })],
  ]) {
    test(`the layout stays with the data in ${where}`, () => {
      const files = dataIn(file, text);

      assertLeft(migrate(website(files)), files, [LAYOUT]);
    });
  }

  for (const [how, extension, text] of [
    ['as a key', 'js', "module.exports = { features: { headline: 'Mine' } };\n"],
    ['in shorthand', 'js', "const features = { headline: 'Mine' };\n\nmodule.exports = {\n  features\n};\n"],
    ['as an export of its own', 'cjs', "exports.features = { headline: 'Mine' };\n"],
    ['as a named export', 'mjs', "export const features = { headline: 'Mine' };\n"],
    ['further down, where it is another thing\'s key', 'js', "module.exports = { cards: [{ features: ['fast'] }] };\n"],
    ['out of sight, in what it spreads in', 'js', "module.exports = { ...require('../../shared.js') };\n"],
  ]) {
    test(`a script that may set the name ${how} leaves the read, and the read is named`, () => {
      const files = dataIn(`src/pages/platforms/one.11tydata.${extension}`, text);
      const run = migrate(website(files));

      assert.strictEqual(run.read(LAYOUT), files[LAYOUT]);
      assert.deepStrictEqual(run.linesOn(LAYOUT), [eitherLine(LAYOUT, 4)]);
    });
  }

  test('a section in the head of a page whose script may set it stays, and both ways out are named, since the page may have meant the config', () => {
    const files = { [PAGE]: template([...pageHead('one'), 'theme:', '  appearance: dark']), 'src/pages/platforms/one.11tydata.js': "module.exports = { ...require('../../shared.js') };\n" };
    const run = migrate(website(files));

    assert.strictEqual(run.read(PAGE), files[PAGE]);
    assert.deepStrictEqual(run.linesOn(PAGE), [headLine(PAGE, 4, 'theme')]);
  });

  test('three dots in a text of a script spread nothing in: the section of its page goes under config:', () => {
    const files = { [PAGE]: template([...pageHead('one'), 'theme:', '  appearance: dark']), 'src/pages/platforms/one.11tydata.js': "module.exports = { blurb: 'More soon...' };\n" };
    const run = migrate(website(files));

    assert.strictEqual(run.read(PAGE), template([...pageHead('one'), 'config:', '  theme:', '    appearance: dark']));
  });

  test('a data file that does not parse may set any name: what reads one stays, and the file is named once', () => {
    const files = { ...dataIn(DATA, '{ "headline": "What you get", }'), [LAYOUT]: template(['layout: frontend/core/base'], `${READS_FEATURES} {{ resolved.theme.id }}`) };
    const run = migrate(website(files));

    assertLeft(run, files, [LAYOUT]);
    const [line, ...others] = run.linesOn(DATA);
    assert.deepStrictEqual(others, []);
    assert.ok(line.endsWith('run the command again once it reads'), line);
  });

  for (const [what, text] of [['nothing', '\n'], ['a byte order mark and an object', `\uFEFF${FEATURES}`]]) {
    test(`a data file that holds ${what} reads, so the config's read beside it is changed`, () => {
      const files = { ...dataIn(DATA, text), [LAYOUT]: template(['layout: frontend/core/base'], '{{ resolved.theme.id }}') };

      assert.strictEqual(migrate(website(files)).read(LAYOUT), template(['layout: frontend/core/base'], '{{ resolved.config.theme.id }}'));
    });
  }

  test('a folder\'s data file reaches no page, so a layout that reads a name only it sets is changed', () => {
    const files = dataIn('src/pages/platforms/platforms.11tydata.json', FEATURES);

    assert.strictEqual(migrate(website(files)).read(LAYOUT), OWN_DATA[LAYOUT].replace('resolved.features', 'resolved.config.features'));
  });

  test('what a page shows of its own data before the command, it shows after it', async () => {
    const ownPage = (name, layout = 'frontend/core/base') => template([`layout: ${layout}`, `permalink: /${name}`], READS_FEATURES);
    const sets = (headline) => JSON.stringify({ features: { headline } });
    const root = website({
      'src/_layouts/defaults.html': template(['layout: frontend/core/base', 'features:', '  headline: Default'], '{{ content }}'),
      'src/pages/beside.html': ownPage('beside', 'defaults'),
      'src/pages/beside.11tydata.json': sets('Beside'),
      'src/pages/plain.html': ownPage('plain'),
      'src/pages/plain.json': sets('Plain'),
      'src/pages/script.html': ownPage('script'),
      'src/pages/script.11tydata.js': "exports.features = { headline: 'Script' };\n",
      'src/pages/default.html': ownPage('default', 'defaults'),
      'src/pages/tools/folder.html': ownPage('folder'),
      'src/pages/tools/tools.11tydata.json': sets('Folder'),
    });
    const headlines = async () => {
      const pages = await buildSite(path.join(root, 'src'), { url: BRAND.url, brand: BRAND, theme: { id: 'classy' } }, {}, 'migrate-page-data-shown');
      return ['beside', 'plain', 'script', 'default', 'folder'].map((name) => pages.get(`/${name}`).match(/<h2>(.*?)<\/h2>/)[1]);
    };

    const before = await headlines();
    assert.deepStrictEqual(before, ['Beside', 'Plain', 'Script', 'Default', '']);
    migrate(root);
    assert.deepStrictEqual(await headlines(), before);
  });

  describe('a page beside one that sets the name', () => {
    const readsInBody = template(pageHead('two'), READS_FEATURES);
    const named = [eitherLine(OTHER_PAGE, 5)];

    test('its own read stays and is named, where the layout of both reads the name', () => {
      const files = { ...OWN_DATA, [OTHER_PAGE]: readsInBody };
      const run = migrate(website(files));

      assertLeft(run, files, [LAYOUT]);
      assert.strictEqual(run.read(OTHER_PAGE), files[OTHER_PAGE]);
      assert.deepStrictEqual(run.linesOn(OTHER_PAGE), named);
    });

    test('its own read stays and is named, where the head of the layout of both gives the name', () => {
      const files = { ...OWN_DATA, [LAYOUT]: template(['layout: frontend/core/base', 'features:', '  headline: Default'], '{{ content }}'), [OTHER_PAGE]: readsInBody };
      const run = migrate(website(files));

      assertLeft(run, files, [LAYOUT]);
      assert.strictEqual(run.read(OTHER_PAGE), files[OTHER_PAGE]);
      assert.deepStrictEqual(run.linesOn(OTHER_PAGE), named);
    });

    test('a layout of its own keeps the name in its head for the layout of both, which reads it', () => {
      const child = 'src/_layouts/child.html';
      const files = {
        ...OWN_DATA,
        [child]: template(['layout: platform', 'features:', '  headline: Default'], '{{ content }}'),
        [OTHER_PAGE]: template(['layout: child', 'permalink: /platforms/two']),
      };

      assertLeft(migrate(website(files)), files, [LAYOUT, child]);
    });

    test('its section and its own read are the config\'s, where the layout of both never reads the name', () => {
      const third = 'src/pages/platforms/three.html';
      const files = {
        ...OWN_DATA,
        [LAYOUT]: template(['layout: frontend/core/base'], '{{ content }}'),
        [OTHER_PAGE]: template([...pageHead('two'), ...FEATURES_HEAD]),
        [third]: template(pageHead('three'), READS_FEATURES),
      };
      const run = migrate(website(files));

      assert.strictEqual(run.read(OTHER_PAGE), template([...pageHead('two'), 'config:', ...FEATURES_HEAD.map((line) => `  ${line}`)]));
      assert.strictEqual(run.read(third), files[third].replace('resolved.features', 'resolved.config.features'));
    });
  });

  test('a page\'s own analytics keep their old spelling, and the config\'s take the new one', () => {
    const reads = '{{ resolved.analytics.google }} {{ site.analytics.google }}';
    const files = {
      [PAGE]: template(['layout: frontend/core/base', 'permalink: /platforms/one'], reads),
      [DATA]: JSON.stringify({ analytics: { google: 12 } }),
      [OTHER_PAGE]: template(['layout: frontend/core/base', 'permalink: /platforms/two'], reads),
    };
    const run = migrate(website(files));

    assert.strictEqual(run.read(PAGE), files[PAGE].replace('site.analytics.google', 'resolved.config.analytics.providers.google.id'));
    assert.strictEqual(run.read(OTHER_PAGE), files[OTHER_PAGE].replace(reads, Array(2).fill('{{ resolved.config.analytics.providers.google.id }}').join(' ')));
  });

  test('a page that reads its own features in its body stays', () => {
    const files = {
      [PAGE]: template(['layout: frontend/core/base', 'permalink: /platforms/one'], READS_FEATURES),
      [DATA]: FEATURES,
    };

    assertLeft(migrate(website(files)), files, [PAGE]);
  });

  for (const [through, first, second] of [
    ['the page\'s own layout', 'layout: shell', 'src/_layouts/shell.html'],
    // omega's `cover` rides `frontend/core/base`, which this website has a layout of its own for
    ['a layout of omega\'s, named the old way', 'layout: themes/[ site.theme.id ]/frontend/core/cover', 'src/_layouts/frontend/core/base.html'],
  ]) {
    test(`a layout further down the chain stays, reached through ${through}`, () => {
      const files = {
        ...OWN_DATA,
        [LAYOUT]: template([first], '<main>{{ content }}</main>'),
        [second]: template(['layout: core/root'], `${READS_FEATURES}\n{{ content }}`),
      };

      assertLeft(migrate(website(files)), files, [second]);
    });
  }

  test('a layout\'s reads of what no page sets become the config\'s, in both old spellings', () => {
    const files = {
      ...OWN_DATA,
      [LAYOUT]: template(['layout: frontend/core/base'], '<p>{{ resolved.theme.id }}</p>\n<p>{{ site.payment.currency }}</p>'),
    };

    assert.strictEqual(
      migrate(website(files)).read(LAYOUT),
      template(['layout: frontend/core/base'], '<p>{{ resolved.config.theme.id }}</p>\n<p>{{ resolved.config.payment.currency }}</p>'),
    );
  });

  test('of two reads on one line only the config\'s is changed, and a `site` read is the config\'s under any name', () => {
    const files = {
      ...OWN_DATA,
      [LAYOUT]: template(['layout: frontend/core/base'], '<p>{{ resolved.features.headline }} {{ resolved.theme.id }}</p>\n<p>{{ site.features.size }}</p>'),
    };

    assert.strictEqual(
      migrate(website(files)).read(LAYOUT),
      template(['layout: frontend/core/base'], '<p>{{ resolved.features.headline }} {{ resolved.config.theme.id }}</p>\n<p>{{ resolved.config.features.size }}</p>'),
    );
  });

  describe('a part any page may use', () => {
    const PARTS = ['src/_includes/platform/features.html', 'src/_sections/marketing/platform/section.html', 'src/_components/platform/component.html'];
    const partsReading = (read) => Object.fromEntries(PARTS.map((part) => [part, `<section>\n  <h2>{{ ${read}.headline }}</h2>\n</section>\n`]));

    test('an include, a section and a component that read a name some page sets stay, each named with its line', () => {
      const files = { ...OWN_DATA, ...partsReading('resolved.features') };
      const run = migrate(website(files));

      for (const part of PARTS) {
        assert.strictEqual(run.read(part), files[part], `${part} is as it was`);
        assert.deepStrictEqual(run.linesOn(part), [eitherLine(part, 2)]);
      }
    });

    test('with nobody setting the name, each is changed', () => {
      const files = { [PAGE]: OWN_DATA[PAGE], [LAYOUT]: template(['layout: frontend/core/base'], '{{ content }}'), ...partsReading('resolved.features') };
      const run = migrate(website(files));

      assert.deepStrictEqual(textsOf(run, PARTS), partsReading('resolved.config.features'));
    });
  });

  test('a document\'s own features and the layout that reads them stay, and nothing is named', () => {
    const files = {
      'src/_layouts/guide.html': template(['layout: frontend/core/base'], READS_FEATURES),
      'src/_guides/setup.md': template(['layout: guide', 'title: Setup', ...FEATURES_HEAD], 'How to set it up.'),
    };

    assertLeft(migrate(website(files)), files, Object.keys(files));
  });

  test('a document\'s section that nothing reads stays, and is named at its line', () => {
    const document = 'src/_guides/setup.md';
    const files = {
      'src/_layouts/guide.html': template(['layout: frontend/core/base'], '{{ content }}'),
      [document]: template(['layout: guide', 'title: Setup', 'theme:', '  nav:', '    enabled: false'], 'How to set it up.'),
    };
    const run = migrate(website(files));

    assert.strictEqual(run.read(document), files[document]);
    assert.deepStrictEqual(run.linesOn(document), [documentLine(document, 4)]);
  });

  test('a page\'s section and the layout\'s read of it move together, and the built page shows the text', async () => {
    const root = website({
      [LAYOUT]: `${READS_FEATURES}\n`,
      [PAGE]: template([...pageHead('one'), ...FEATURES_HEAD]),
    });
    const run = migrate(root);

    assert.strictEqual(run.read(PAGE), template([...pageHead('one'), 'config:', ...FEATURES_HEAD.map((line) => `  ${line}`)]));
    assert.strictEqual(run.read(LAYOUT), '<h2>{{ resolved.config.features.headline }}</h2>\n');

    const pages = await buildSite(path.join(root, 'src'), { url: BRAND.url, brand: BRAND, theme: { id: 'classy' } }, {}, 'migrate-page-data');
    assert.ok(pages.get('/platforms/one').includes(`<h2>${HEADLINE}</h2>`), pages.get('/platforms/one'));
  });

  test('a page\'s section stays where its layout keeps the name for another page, named with the data file it belongs in', () => {
    const files = {
      [LAYOUT]: OWN_DATA[LAYOUT],
      [PAGE]: template([...pageHead('one'), ...FEATURES_HEAD]),
      [OTHER_PAGE]: template(pageHead('two')),
      [OTHER_DATA]: FEATURES,
    };
    const run = migrate(website(files));

    assert.deepStrictEqual(run.changed, []);
    assert.deepStrictEqual(textsOf(run, Object.keys(files)), files);

    const [line, ...others] = run.linesOn(PAGE);
    assert.deepStrictEqual(others, []);
    assert.strictEqual(line, headLine(PAGE, 4, 'features'));
  });

  test('a page\'s own answer on translation stays with its read, while the rest of the section is the config\'s', () => {
    const flow = template([...pageHead('one'), 'translation: { include: false }']);
    const block = template([...pageHead('two'), 'translation:', '  include:', "    - 'platforms/**'"]);
    const old = 'src/pages/platforms/three.html';
    const files = {
      [LAYOUT]: template(['layout: frontend/core/base'], '<p>{{ resolved.translation.include }} {{ resolved.translation.default }}</p>'),
      [PAGE]: flow,
      [OTHER_PAGE]: block,
      [old]: template([...pageHead('three'), 'translation:', '  default: fr']),
    };
    const run = migrate(website(files));

    assertLeft(run, files, [PAGE, OTHER_PAGE]);
    assert.strictEqual(run.read(LAYOUT), template(['layout: frontend/core/base'], '<p>{{ resolved.translation.include }} {{ resolved.config.translation.default }}</p>'));
    assert.strictEqual(run.read(old), template([...pageHead('three'), 'config:', '  translation:', '    default: fr']));
  });

  test('a page\'s own answer on translation sets the section for nobody, in a head or in a data file', () => {
    const reads = template(['layout: frontend/core/base'], '{{ resolved.translation.default }}');
    const old = template([...pageHead('two'), 'translation:', '  default: fr']);
    const files = {
      [LAYOUT]: reads,
      [PAGE]: OWN_DATA[PAGE],
      [DATA]: JSON.stringify({ translation: { include: false } }),
      [OTHER_PAGE]: old,
      'src/_guides/setup.md': template(['layout: platform', 'translation: { include: false }']),
    };
    const run = migrate(website(files));

    assertLeft(run, files, [DATA, 'src/_guides/setup.md']);
    assert.strictEqual(run.read(LAYOUT), reads.replace('resolved.translation', 'resolved.config.translation'));
    assert.strictEqual(run.read(OTHER_PAGE), template([...pageHead('two'), 'config:', '  translation:', '    default: fr']));
  });

  describe('a head that has a `config:` of its own', () => {
    const theme = ['theme:', '  nav:', '    enabled: false'];

    for (const [how, config] of [
      ['stands on one line', ['config: { payment: { currency: EUR } }']],
      ['holds the section already', ['config:', '  theme:', '    id: classy']],
    ]) {
      test(`that ${how}: the section stays, named with what to do by hand`, () => {
        const files = { [PAGE]: template([...pageHead('one'), ...config, ...theme]) };
        const run = migrate(website(files));

        assert.strictEqual(run.read(PAGE), files[PAGE]);
        const [line, ...others] = run.linesOn(PAGE);
        assert.deepStrictEqual(others, []);
        assert.ok(line.startsWith(`${path.normalize(PAGE)}:${4 + config.length}: \`theme\` belongs under \`config:\``), line);
        assert.ok(line.endsWith('Put `theme` under `config:` by hand'), line);
      });
    }

    test('that is indented by four: the section goes in at that indent', () => {
      const config = ['config:', '    payment:', '        currency: EUR'];
      const run = migrate(website({ [PAGE]: template([...pageHead('one'), ...theme, ...config]) }));

      assert.strictEqual(run.read(PAGE), template([...pageHead('one'), ...config, ...theme.map((line) => `    ${line}`)]));
    });
  });

  test('a second run changes nothing, and names again what the first left alone', () => {
    const include = 'src/_includes/platform/features.html';
    const document = 'src/_guides/setup.md';
    const files = {
      ...OWN_DATA,
      [LAYOUT]: template(['layout: frontend/core/base'], '<p>{{ resolved.features.headline }} {{ resolved.theme.id }}</p>'),
      [include]: `${READS_FEATURES}\n`,
      'src/_layouts/guide.html': '{{ content }}\n',
      [document]: template(['layout: guide', 'theme:', '  nav:', '    enabled: false']),
      'src/pages/quiet.html': template(['layout: frontend/core/base', 'permalink: /quiet', 'theme:', '  nav:', '    enabled: false']),
    };
    const root = website(files);
    const names = Object.keys(files);
    const afterFirst = textsOf(migrate(root), names);

    const second = migrate(root);
    assert.deepStrictEqual(second.changed, []);
    assert.deepStrictEqual(textsOf(second, names), afterFirst);
    assert.deepStrictEqual([...second.due].sort(), [documentLine(document, 3), eitherLine(include, 1)].sort());
  });

  test('a script and a .json file under src/data/ are neither changed nor named, while a script under src/pages/data/ is changed', () => {
    const script = "import webManager from 'web-manager';\n";
    const handedOut = {
      'src/data/widget.js': script,
      'src/data/widget.json': '{ "title": "{{ site.brand.name }}" }\n',
    };
    const run = migrate(website({ ...handedOut, 'src/pages/data/widget.js': script }));

    assertLeft(run, handedOut, Object.keys(handedOut));
    assert.strictEqual(run.read('src/pages/data/widget.js'), "import omega from '@omega.js/web/runtime';\n");
  });

  test('a template under src/data/ is a page like any other: its config read is changed, its own data\'s stays', () => {
    const page = 'src/data/embed.html';
    const text = template(['layout: frontend/core/base', 'permalink: /embed'], '{{ site.brand.name }} {{ resolved.features.headline }}');
    const run = migrate(website({ [page]: text, 'src/data/embed.json': FEATURES }));

    assert.strictEqual(run.read(page), text.replace('site.brand', 'resolved.config.brand'));
  });
});
