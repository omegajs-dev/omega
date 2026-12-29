// The scaffolded About view names the brand's parent company under the product name,
// by the web footer's rule. The line is the view's own runtime work, so each world
// stages a consumer, builds its boot app, and opens its built About view in a real app.

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { describe, before, after, inApp, applyEnv, ownEnv, mkTmp } = require('@omega.js/desktop/test');
const { RUN_FACTS_ENV, writeRunFacts } = require('../../../dist/vendor/devkit/test/run-facts.js');
const { bootFacts } = require('../../../dist/test/runners/boot-app.js');
const { copyDefaults } = require('../../../dist/commands/lib/ensure-target.js');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..');
const FIXTURE = path.join(FRAMEWORK_ROOT, 'dist', 'test', 'fixtures', 'consumer-app');
const PARENT_ID = 'acme-holdings';

/**
 * Stage a consumer from the boot fixture plus the framework's scaffold (the About view
 * included), naming `parent` as its company when one is given, build its boot app, and
 * point this file's run facts at it, so the `boot` calls after it open its About view.
 * @param {object|null} parent - The parent brand's `brand` section, or null for none.
 */
function aboutWorld(parent) {
  const world = {};

  before(async () => {
    // Inside the monorepo, so the staged build resolves gulp and esbuild the way the fixture's does
    fs.mkdirSync(path.join(FRAMEWORK_ROOT, '.temp'), { recursive: true });
    world.root = fs.mkdtempSync(path.join(FRAMEWORK_ROOT, '.temp', 'about-view-'));
    const projectRoot = path.join(world.root, 'app');
    // The brand list lies in the temp folder: one outside of it holds no folder of a package
    const home = mkTmp('omega-about-view-home-');

    jetpack.copy(FIXTURE, projectRoot, { matching: ['package.json', 'src/**'] });
    jetpack.write(path.join(projectRoot, 'config', 'omega.json5'), JSON.stringify({
      brand: { id: 'loomworks', name: 'Loomworks', url: 'https://loomworks.test', contact: { email: 'support@loomworks.test' }, images: { icon: '' } },
      ...(parent ? { company: { id: PARENT_ID } } : {}),
      monitoring: { providers: { sentry: { dsn: '' } } },
      analytics: { providers: { google: { id: '' } } },
      cloud: { provider: 'firebase', config: {} },
      targets: { desktop: { type: 'desktop', app: { productName: 'Paperloom' }, startup: { mode: 'normal' }, releases: { enabled: false } } },
    }, null, 2));
    if (parent) {
      const parentRoot = path.join(world.root, 'parent');
      jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({ brand: parent, company: { id: 'self' } }, null, 2));
      jetpack.write(path.join(home, 'brands.json'), JSON.stringify({ [PARENT_ID]: { root: parentRoot } }));
    }

    // A self-test run points the boot at the bundled fixture; this world boots its own project
    const env = ownEnv({ OMEGA_HOME: home, OMEGA_TEST_BOOT_PROJECT: undefined });
    await copyDefaults(projectRoot, { log() {}, warn() {}, error() {} }, { env });
    const { boot, done } = await bootFacts(projectRoot, { env });
    world.done = done;
    // Fallback: `inApp` reads the run's facts from the process, and each of this file's
    // worlds names its own for the launch after it.
    world.restoreFacts = applyEnv({ [RUN_FACTS_ENV]: writeRunFacts(world.root, { projectRoot, boot }) });
  });

  after(() => {
    if (world.restoreFacts) world.restoreFacts();
    if (world.done) world.done();
    // The app's data is in this folder, and the app may still write there while it closes.
    if (world.root) fs.rmSync(world.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
  });
}

describe('about view: the parent company line', () => {
  describe('a parent company with a url', () => {
    aboutWorld({ id: 'acme-holdings', name: 'Acme Holdings', url: 'https://acme-holdings.example.com' });

    inApp('boot', { view: 'about' }, ({ test, page, waitFor }) => {
      test('given a parent company with a url, the About page shows one line under the product name, linked to the company url', async () => {
        const doc = page.document;
        await waitFor(() => doc.body.innerText.includes('Acme Holdings'));
        const product = [...doc.querySelectorAll('h1')].find((el) => el.textContent.trim() === 'About Paperloom');
        const link = doc.querySelector('a[href^="https://acme-holdings.example.com"]');
        return {
          product: Boolean(product),
          linked: Boolean(link) && link.textContent.includes('Acme Holdings'),
          underProduct: Boolean(product && link && (product.compareDocumentPosition(link) & page.Node.DOCUMENT_POSITION_FOLLOWING)),
          named: doc.body.innerText.split('Acme Holdings').length - 1,
        };
      }, ({ product, linked, underProduct, named }) => {
        assert.strictEqual(product, true, 'the heading names the product');
        assert.strictEqual(linked, true, 'the company name is the link');
        assert.strictEqual(underProduct, true, 'under the product name');
        assert.strictEqual(named, 1, 'named once');
      });
    });
  });

  describe('a parent company with no url', () => {
    aboutWorld({ id: 'acme-holdings', name: 'Acme Holdings' });

    inApp('boot', { view: 'about' }, ({ test, page, waitFor }) => {
      test('given a parent company with no url, the About page names it under the product name as plain text', async () => {
        const doc = page.document;
        await waitFor(() => doc.body.innerText.includes('Acme Holdings'));
        const product = [...doc.querySelectorAll('h1')].find((el) => el.textContent.trim() === 'About Paperloom');
        const line = [...doc.body.querySelectorAll('*')].filter((el) => el.textContent.includes('Acme Holdings')).pop();
        return {
          product: Boolean(product),
          underProduct: Boolean(product && line && (product.compareDocumentPosition(line) & page.Node.DOCUMENT_POSITION_FOLLOWING)),
          linked: [...doc.querySelectorAll('a')].some((a) => a.textContent.includes('Acme Holdings')),
          hrefAround: Boolean(line && line.closest('[href]')),
          named: doc.body.innerText.split('Acme Holdings').length - 1,
        };
      }, ({ product, underProduct, linked, hrefAround, named }) => {
        assert.strictEqual(product, true, 'the heading names the product');
        assert.strictEqual(underProduct, true, 'under the product name');
        assert.strictEqual(linked, false, 'no url, no link');
        assert.strictEqual(hrefAround, false, 'and no empty href around the name');
        assert.strictEqual(named, 1, 'named once');
      });
    });
  });

  // With no company the loader resolves the company to the brand itself, so a
  // self-credit would put the brand name, Loomworks, on a page that shows Paperloom
  describe('no parent company', () => {
    aboutWorld(null);

    inApp('boot', { view: 'about' }, ({ test, page, waitFor }) => {
      test('given no parent company (company.credit false), the About page shows no company line', async () => {
        const doc = page.document;
        await waitFor(() => doc.body.innerText.includes('Paperloom'));
        try {
          await waitFor(() => doc.body.innerText.includes('Loomworks'), { timeout: 3000 });
          return { credited: true };
        } catch (e) {
          return { credited: false };
        }
      }, ({ credited }) => {
        assert.strictEqual(credited, false, 'the brand never credits itself');
      });
    });
  });
});
