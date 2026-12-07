// The scaffolded About view names the brand's parent company under the product name,
// by the web footer's rule. The line is the view's own runtime work, so each world
// builds a staged consumer and opens its built About view in a real booted app.

// Each world loads a staged project's config, which records its brand in the machine registry
require('@omega.js/devkit/test/temp-home');

const path = require('path');
const fs = require('fs');
const jetpack = require('fs-jetpack');
const defineCases = require('@omega.js/devkit/test/define-cases');
const { normalizeSpec } = require('@omega.js/devkit/test/run-case');
const { bootDriver } = require('../../runners/boot.js');
const { copyDefaults } = require('../../../commands/lib/ensure-target.js');

const FRAMEWORK_ROOT = path.join(__dirname, '..', '..', '..', '..');
const FIXTURE = path.join(__dirname, '..', '..', 'fixtures', 'consumer-app');
const PARENT_ID = 'acme-holdings';
const BOOT_TIMEOUT = 300000;

/**
 * Stage a consumer from the boot fixture plus the framework's scaffold (the About view
 * included), naming `parent` as its company when one is given, then boot it and run
 * `run` in its built About view.
 * @param {{ parent: object|null, run: Function }} world - The parent brand's `brand` section, and the page body.
 * @returns {Promise<object[]>} Every case event the booted view reported.
 */
async function bootAboutView({ parent, run }) {
  // Inside the monorepo, so the staged build resolves gulp and esbuild the way the fixture's does
  fs.mkdirSync(path.join(FRAMEWORK_ROOT, '.temp'), { recursive: true });
  const root = fs.mkdtempSync(path.join(FRAMEWORK_ROOT, '.temp', 'about-view-'));
  const projectRoot = path.join(root, 'app');
  const home = path.join(root, 'home');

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
    const parentRoot = path.join(root, 'parent');
    jetpack.write(path.join(parentRoot, 'config', 'omega.json5'), JSON.stringify({ brand: parent, company: { id: 'self' } }, null, 2));
    jetpack.write(path.join(home, 'brands.json'), JSON.stringify({ [PARENT_ID]: { root: parentRoot } }));
  }

  const saved = { home: process.env.OMEGA_HOME, bootProject: process.env.OMEGA_TEST_BOOT_PROJECT };
  process.env.OMEGA_HOME = home;
  // A self-test run points the boot driver at the bundled fixture; this world boots its own project
  delete process.env.OMEGA_TEST_BOOT_PROJECT;
  try {
    await copyDefaults(projectRoot, { log() {}, warn() {}, error() {} });
    const suite = normalizeSpec({
      type: 'group',
      layer: 'boot',
      view: 'about',
      description: 'about view',
      tests: [{ name: 'the about view', run }],
    }, { file: 'about-view.test.js' });

    const events = [];
    const handle = await bootDriver.start({ projectRoot, suites: [suite], report: (event) => events.push(event) });
    await handle.finished;
    return events;
  } finally {
    process.env.OMEGA_HOME = saved.home;
    if (saved.bootProject !== undefined) process.env.OMEGA_TEST_BOOT_PROJECT = saved.bootProject;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// The one case event a world reports, as a pass or the page's own failure.
function expectPassed(ctx, events) {
  ctx.expect(events.length, 'the view reported its one case').toBe(1);
  const [event] = events;
  ctx.expect(event.status, event.error ? event.error.message : event.reason).toBe('pass');
}

module.exports = defineCases({
  type: 'group',
  layer: 'build',
  description: 'about view: the parent company line',
  timeout: BOOT_TIMEOUT,
  tests: [
    {
      name: 'given a parent company with a url, the About page shows one line under the product name, linked to the company url',
      run: async (ctx) => {
        // Serialized into the page: only ctx and the page's globals reach it
        const events = await bootAboutView({
          parent: { id: 'acme-holdings', name: 'Acme Holdings', url: 'https://acme-holdings.example.com' },
          run: async (ctx) => {
            const doc = ctx.page.document;
            await ctx.waitFor(() => doc.body.innerText.includes('Acme Holdings'));
            const product = [...doc.querySelectorAll('h1')].find((el) => el.textContent.trim() === 'About Paperloom');
            const link = doc.querySelector('a[href^="https://acme-holdings.example.com"]');

            ctx.expect(Boolean(product), 'the heading names the product').toBe(true);
            ctx.expect(Boolean(link) && link.textContent.includes('Acme Holdings'), 'the company name is the link').toBe(true);
            ctx.expect(Boolean(product.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING), 'under the product name').toBe(true);
            ctx.expect(doc.body.innerText.split('Acme Holdings').length - 1, 'named once').toBe(1);
          },
        });
        expectPassed(ctx, events);
      },
    },
    {
      name: 'given a parent company with no url, the About page names it under the product name as plain text',
      run: async (ctx) => {
        const events = await bootAboutView({
          parent: { id: 'acme-holdings', name: 'Acme Holdings' },
          run: async (ctx) => {
            const doc = ctx.page.document;
            await ctx.waitFor(() => doc.body.innerText.includes('Acme Holdings'));
            const product = [...doc.querySelectorAll('h1')].find((el) => el.textContent.trim() === 'About Paperloom');
            const line = [...doc.body.querySelectorAll('*')].filter((el) => el.textContent.includes('Acme Holdings')).pop();

            ctx.expect(Boolean(product), 'the heading names the product').toBe(true);
            ctx.expect(Boolean(product.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING), 'under the product name').toBe(true);
            ctx.expect([...doc.querySelectorAll('a')].some((a) => a.textContent.includes('Acme Holdings')), 'no url, no link').toBe(false);
            ctx.expect(line.closest('[href]'), 'and no empty href around the name').toBe(null);
            ctx.expect(doc.body.innerText.split('Acme Holdings').length - 1, 'named once').toBe(1);
          },
        });
        expectPassed(ctx, events);
      },
    },
    {
      name: 'given no parent company (company.credit false), the About page shows no company line',
      run: async (ctx) => {
        // With no company the loader resolves the company to the brand itself, so a
        // self-credit would put the brand name, Loomworks, on a page that shows Paperloom
        const events = await bootAboutView({
          parent: null,
          run: async (ctx) => {
            const doc = ctx.page.document;
            await ctx.waitFor(() => doc.body.innerText.includes('Paperloom'));
            let credited = true;
            try {
              await ctx.waitFor(() => doc.body.innerText.includes('Loomworks'), 3000);
            } catch (e) {
              credited = false;
            }
            ctx.expect(credited, 'the brand never credits itself').toBe(false);
          },
        });
        expectPassed(ctx, events);
      },
    },
  ],
});
