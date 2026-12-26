// What a build makes of the DEV panel: a development build has its page, its script and the brand's
// own sections in it; a production build has none of it, in any file it ships. One app, built both
// ways by the real tasks (test/lib/_built-app.js).

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const assert = require('node:assert/strict');
const { describe, test, before } = require('@omega.js/desktop/test');
const { builtApp, buildApp } = require('../../lib/_built-app.js');

// A title no file of the framework holds.
const BRAND_TITLE = 'Tools of the staged brand';
const BRAND_SECTION = `
import { registerDevSection } from '__main_assets__/js/core/dev-sections.js';

registerDevSection('staged-tools', { title: '${BRAND_TITLE}', buildNode: (doc) => doc.createElement('div') });
`;

// The panel by each name it has: its files, its library, its channels and its styles.
const PANEL = /dev-?palette|omega-devbar/i;

/** Every file the build ships, by its path from `dist/`: a source map is never packaged. */
function shipped(root) {
  const dist = path.join(root, 'dist');
  return fs.readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith('.map'))
    .map((entry) => path.relative(dist, path.join(entry.parentPath, entry.name)));
}

/** Those of them whose name or text matches. */
const matching = (root, pattern) => shipped(root).filter((file) => pattern.test(file) || pattern.test(fs.readFileSync(path.join(root, 'dist', file), 'utf8')));

const SOURCE = 'src/integrations/dev-palette/index.js';
const PAGE = 'dist/views/dev-palette/index.html';

/** Each script the panel's page loads, `{ file, text }`, by its path in the app: a missing one fails the read. */
function panelScripts(root) {
  const addresses = [...fs.readFileSync(path.join(root, PAGE), 'utf8').matchAll(/<script[^>]*\ssrc="([^"?]+)/g)].map(([, address]) => address);
  return addresses.map((address) => {
    const file = path.posix.join(path.posix.dirname(PAGE), address);
    return { file, text: fs.readFileSync(path.join(root, file), 'utf8') };
  });
}

/** The scripts of that page that draw the panel. */
const drawing = (root) => panelScripts(root).filter(({ text }) => text.includes('omega-devbar-tab'));

/** Whether a file goes into the packaged app, by the list the build wrote and electron-builder's own reading of it. */
function packs(root) {
  const { files } = yaml.load(fs.readFileSync(path.join(root, 'dist', 'electron-builder.yml'), 'utf8'));
  const { FileMatcher } = require(require.resolve('app-builder-lib/out/fileMatcher', { paths: [path.dirname(require.resolve('electron-builder/package.json'))] }));
  const isPacked = new FileMatcher(root, root, (text) => text, files).createFilter();
  return (file) => isPacked(path.join(root, file), { isDirectory: () => false });
}

describe('dev palette: what a build makes', () => {
  let development = null;
  let production = null;
  before(async () => {
    const files = { [SOURCE]: BRAND_SECTION };
    development = await builtApp({ environment: 'development', files });
    production = await builtApp({ environment: 'production', files });
  });

  test('a development build has the panel\'s page, and one script of that page draws the panel', () => {
    assert.strictEqual(drawing(development).length, 1);
  });

  test('the section of the brand\'s own file is in the panel\'s script', () => {
    const holding = panelScripts(development).filter(({ text }) => text.includes(BRAND_TITLE));

    assert.strictEqual(holding.length, 1);
  });

  // The two builds share one `dist/` where nobody has cleaned it in between.
  test('an app built for development and then for production into one folder packs none of the panel\'s files, and the rest as ever', async () => {
    const root = await builtApp({ environment: 'development', files: { [SOURCE]: BRAND_SECTION } });
    const [script] = drawing(root);

    await buildApp(root, { environment: 'production', tasks: ['bundle', 'html', 'build-config'] });

    const isPacked = packs(root);
    const answers = (files) => files.map((file) => [file, isPacked(file)]);
    const ofPanel = [PAGE, script.file, SOURCE];
    const ofApp = ['dist/main.bundle.js', 'dist/build.js', 'dist/views/main/index.html', 'dist/assets/js/components/main.bundle.js', 'src/integrations/tray/index.js'];
    assert.deepStrictEqual(answers([...ofPanel, ...ofApp]), [...ofPanel.map((file) => [file, false]), ...ofApp.map((file) => [file, true])]);
  });

  test('a production build ships no page, no script and no word of the panel, the main process\'s bundle among its files', () => {
    assert.ok(shipped(production).includes('main.bundle.js'));
    assert.deepStrictEqual(matching(production, PANEL), []);
  });

  test('the brand\'s own section is nowhere in a production build', () => {
    assert.deepStrictEqual(matching(production, new RegExp(BRAND_TITLE)), []);
  });
});
