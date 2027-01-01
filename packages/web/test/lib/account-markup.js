/**
 * The account page's real markup, for a page case's `html`: one section cut out
 * of the base theme's layout, or the connection cards include alone, rendered
 * through the real Liquid engine and includes. The ids, forms and bindings a
 * section's module reaches for are then the ones that ship, with no site build.
 */
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { Liquid } = require('liquidjs');
const { schemaDefaults } = require('../../dist/vendor/config/index.js');
const { registerLiquid } = require('../../dist/vendor/template-kit/register-liquid.js');
const { CORE_DIR, BASE_THEME } = require('./web-target.js');

// What the page reads of a brand that says nothing: who may sign in, and what is on.
const { auth, client } = schemaDefaults('web');

const LOGOS_DIR = path.join(CORE_DIR, 'logos');
const ACCOUNT_LAYOUT = path.join(BASE_THEME, '_layouts', 'frontend', 'pages', 'account', 'index.html');
const CALLBACK_LAYOUT = path.join(BASE_THEME, '_layouts', 'frontend', 'pages', 'connections', 'callback.html');
const ACCOUNT_SOURCE = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');
const [, FRONTMATTER] = ACCOUNT_SOURCE.split('---\n');

/**
 * Render one piece of the account page over a brand's config.
 * @param {string} template - the Liquid source
 * @param {object} config - what the page reads as `resolved.config`
 * @returns {Promise<string>}
 */
function render(template, config) {
  const engine = new Liquid({ root: [path.join(BASE_THEME, '_includes'), path.join(CORE_DIR, '_includes')], jekyllInclude: true });

  registerLiquid(engine, {
    site: {},
    getCollection: () => [],
    getCollectionNames: () => [],
    fileExists: () => false,
    markdown: (content) => content,
    icons: { fontAwesomeDirs: [], aliasFile: null, flagsDir: null, style: 'solid' },
    // The same directory the build hands the tag (src/engine.js), so a mark NAME
    // renders the SVG this package ships
    logos: { dir: LOGOS_DIR },
  });

  return engine.parseAndRender(template, { resolved: { ...yaml.load(FRONTMATTER), config } });
}

/**
 * One `<section id="<id>-section">` of the page, shown as the page shows the open one.
 * @param {string} id - `billing`, `orders`, `refund`
 * @returns {Promise<string>}
 */
async function accountSection(id) {
  const start = ACCOUNT_SOURCE.indexOf(`<section id="${id}-section"`);
  if (start === -1) throw new Error(`the account layout holds no "${id}" section`);
  const source = ACCOUNT_SOURCE.slice(start, ACCOUNT_SOURCE.indexOf('</section>', start) + '</section>'.length);

  return (await render(source, { auth, client, brand: { id: 'test', name: 'Test' } })).replace('account-section d-none', 'account-section');
}

/**
 * What stands above every section, and on /agree, while an account waits to be deleted.
 * @returns {Promise<string>}
 */
function deletionNotice() {
  return render('{% include frontend/auth/deletion-notice.html %}', { auth, client, brand: { id: 'test', name: 'Test' } });
}

/**
 * The connection cards over a brand's `connections` config.
 * @param {object} connections - provider id to its entry
 * @returns {Promise<string>}
 */
function connectionCards(connections) {
  return render('{% include frontend/sections/account-connections.html %}', { connections });
}

/**
 * The card of the page a connections provider sends the visitor back to.
 * @param {string} brandmark - the address of the logo it wears
 * @returns {Promise<string>}
 */
function callbackCard(brandmark) {
  const source = fs.readFileSync(CALLBACK_LAYOUT, 'utf8');

  return render(source.slice(source.indexOf('<section'), source.indexOf('</section>') + '</section>'.length), {
    brand: { id: 'test', name: 'Test', images: { brandmark } },
  });
}

module.exports = { accountSection, deletionNotice, connectionCards, callbackCard, ACCOUNT_LAYOUT, LOGOS_DIR };
