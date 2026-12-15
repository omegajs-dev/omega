/**
 * bundledModule(t, entry, frameworkRoot): a module as a browser page holds it,
 * bundled and run where there is no `process`, so a case reads what answers there.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { mkTmp } = require('workkit-core/test');
const { bundle } = require('../bundle.js');
const { silenceConsole } = require('./silence-console.js');

// The name the bundle leaves its exports under in the page.
const GLOBAL_NAME = 'bundled';

/**
 * Bundle `entry` for a browser and run it in a fresh context with none of Node's globals.
 * @param {object} t - The case; the console is quiet until it ends, since the bundler prints
 * @param {string} entry - The module's absolute path
 * @param {string} frameworkRoot - The framework that bundles it into its pages, whose esbuild builds it
 * @returns {Promise<object>} The module's exports, as the page holds them
 */
async function bundledModule(t, entry, frameworkRoot) {
  silenceConsole(t);
  const outfile = path.join(mkTmp('omega-bundled-module-'), 'bundled.js');
  await bundle({ frameworkRoot, entries: [entry], outfile, format: 'iife', globalName: GLOBAL_NAME });

  const page = vm.createContext({});
  vm.runInContext(fs.readFileSync(outfile, 'utf8'), page);
  assert.strictEqual(vm.runInContext('typeof process', page), 'undefined', 'the page has no process, or the case proves nothing');
  return page[GLOBAL_NAME];
}

module.exports = { bundledModule };
