/**
 * The monitoring suites' door: devkit's own words, a case skipped where no Chrome is installed,
 * and `casePage`, a real page that loads this package's `BROWSER` entry and the real SDK by name.
 */
const path = require('node:path');
const devkit = require('@omega.js/devkit/test');
const { createCasePage } = require('@omega.js/devkit/test/case-page');
const { skipMissingApp } = require('@omega.js/devkit/test/missing-app');
const { pageBundle } = require('@omega.js/devkit/test/page-bundle');

const ROOT = path.resolve(__dirname, '..', '..');

module.exports = {
  ...devkit,
  ...skipMissingApp(devkit),
  casePage: createCasePage({ bundle: pageBundle({ frameworkRoot: ROOT }) }),
  BROWSER: path.join(ROOT, 'src', 'browser.js'),
  SDK: require.resolve('@sentry/browser'),
  DSN: 'https://key@o1.ingest.sentry.io/1',
};
