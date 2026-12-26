/**
 * stageBrand(options): a scratch brand root for the suites about which puppeteer
 * and which Chrome a program gets. It sits in the system's temp folder, so no
 * install above it can answer in the brand's place.
 */
const path = require('node:path');
const { writeLinkedTree } = require('@omega.js/devkit/test');

const { resolvePackageDir } = require('../../src/local.js');

// A `test/e2e` folder a lane could run from, under a manifest that declares the manager
const BRAND = {
  'package.json': JSON.stringify({ name: 'fixture-brand', private: true, devDependencies: { '@omega.js/manager': '*' } }),
  'test/e2e/run.js': '',
};

/** A manager in `folder`: like the real one, it lets a program in by its entry alone. */
const managerIn = (folder) => ({
  [`${folder}/package.json`]: JSON.stringify({ name: '@omega.js/manager', version: '1.0.0', exports: { '.': './dist/index.js' } }),
  [`${folder}/dist/index.js`]: '',
});

/** A fixture puppeteer in `folder`, made for the Chrome at `chromePath`. */
const puppeteerIn = (folder, chromePath) => ({
  [`${folder}/package.json`]: JSON.stringify({ name: 'puppeteer', version: '24.0.0', main: 'index.js' }),
  [`${folder}/index.js`]: `module.exports = { executablePath: () => ${JSON.stringify(chromePath)}, launch() {} };\n`,
});

/**
 * A brand root with a manager in its node_modules and a puppeteer beside that manager.
 * @param {object} [options]
 * @param {'installed'|'linked'|'absent'} [options.manager] - A folder of the brand's own, a link into a repo elsewhere, or none
 * @param {'installed'|'nested'|'real'|'absent'} [options.puppeteer] - A fixture, one more inside the manager too, this repo's own, or
 *   none; beside a linked manager is the repo's node_modules, and the brand's then has none
 * @param {'present'|'absent'} [options.chrome] - Whether the fixture puppeteer's Chrome (this Node, when present) is on disk
 * @returns {string} The brand root
 */
function stageBrand({ manager = 'installed', puppeteer = 'installed', chrome = 'present' } = {}) {
  const linked = manager === 'linked';
  const managerDir = linked ? 'packages/manager' : 'node_modules/@omega.js/manager';
  const chromePath = chrome === 'present' ? process.execPath : '/no/such/chrome';
  const installed = {
    ...(manager !== 'absent' && managerIn(managerDir)),
    ...(['installed', 'nested'].includes(puppeteer) && puppeteerIn('node_modules/puppeteer', chromePath)),
    ...(puppeteer === 'nested' && puppeteerIn(`${managerDir}/node_modules/puppeteer`, chromePath)),
  };
  const links = puppeteer === 'real' ? { puppeteer: resolvePackageDir('puppeteer', __dirname) } : {};

  if (!linked) return writeLinkedTree({ ...BRAND, ...installed }, 'devkit-stage-brand-', links);
  const repo = writeLinkedTree(installed, 'devkit-stage-repo-', links);
  return writeLinkedTree(BRAND, 'devkit-stage-brand-', { '@omega.js/manager': path.join(repo, managerDir) });
}

module.exports = { stageBrand };
