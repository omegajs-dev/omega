/**
 * The client suites' door: devkit's own words, a case skipped where no Chrome is
 * installed, and `casePage`, which hands each call the real client as `omega`
 * (`clientPage` opens one with it loaded). `PAGE_CONFIG` is the config to
 * initialize it with, and `clientBundle` the script those pages load. A suite
 * requires this file at its top and needs no other.
 */
const path = require('node:path');
const devkit = require('@omega.js/devkit/test');
const { createCasePage, createBootedPage } = require('@omega.js/devkit/test/case-page');
const { skipMissingApp } = require('@omega.js/devkit/test/missing-app');
const { pageBundle } = require('@omega.js/devkit/test/page-bundle');
const { PAGE_CONFIG } = require('@omega.js/devkit/test/page-config');

// The package's root, and its source: what a suite loads a module of its own by.
const ROOT = path.resolve(__dirname, '..', '..');
const SRC = path.join(ROOT, 'src');

const clientBundle = pageBundle({ frameworkRoot: ROOT, always: { omega: path.join(__dirname, 'page-omega.js') } });
const casePage = createCasePage({ bundle: clientBundle });

module.exports = { ...devkit, ...skipMissingApp(devkit), casePage, clientBundle, clientPage: createBootedPage(casePage), PAGE_CONFIG, SRC };
