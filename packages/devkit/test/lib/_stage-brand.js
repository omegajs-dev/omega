/**
 * stageBrand(options): a scratch brand root for the suites about which puppeteer
 * and which Chrome a program gets. It sits in the system's temp folder, so no
 * install above it can answer in the brand's place.
 */
const path = require('node:path');
const { writeTree } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');

const { resolvePackageDir } = require('../../src/local.js');

/**
 * A brand root: package.json declaring @omega.js/manager, a `test/e2e` folder a lane
 * could run from, and in its node_modules a fixture puppeteer ('installed'),
 * this repo's own ('real') or none ('absent').
 * @param {object} [options]
 * @param {'installed'|'real'|'absent'} [options.puppeteer]
 * @param {'present'|'absent'} [options.chrome] - Whether the fixture puppeteer's Chrome (this Node, when present) is on disk
 * @returns {string} The brand root
 */
function stageBrand({ puppeteer = 'installed', chrome = 'present' } = {}) {
  const root = writeTree({
    'package.json': JSON.stringify({ name: 'fixture-brand', private: true, devDependencies: { '@omega.js/manager': '*' } }),
    'test/e2e/run.js': '',
  }, 'devkit-stage-brand-');

  if (puppeteer === 'installed') {
    const chromePath = chrome === 'present' ? process.execPath : path.join(root, 'no-such-chrome');
    jetpack.write(path.join(root, 'node_modules', 'puppeteer', 'package.json'), JSON.stringify({ name: 'puppeteer', version: '24.0.0', main: 'index.js' }));
    jetpack.write(path.join(root, 'node_modules', 'puppeteer', 'index.js'),
      `module.exports = { executablePath: () => ${JSON.stringify(chromePath)}, launch() {} };\n`);
  }
  if (puppeteer === 'real') {
    jetpack.symlink(resolvePackageDir('puppeteer', __dirname), path.join(root, 'node_modules', 'puppeteer'));
  }

  return root;
}

module.exports = { stageBrand };
