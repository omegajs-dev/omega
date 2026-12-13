/**
 * `omega clean` — removes build OUTPUT and machinery (dist/, .omega/) and
 * nothing else. The blast radius is the contract: a consumer runs this on a
 * tree that holds their src/, their config, and their node_modules, so an
 * over-broad removal is unrecoverable work. Driven against a real temp
 * consumer tree with the real command.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/web/test');

const clean = require('../../dist/commands/clean.js');

// A temp consumer tree with build output present; returns its root.
function consumer() {
  return writeTree({
    'dist/index.html': '<html></html>',
    'dist/assets/app.js': 'built',
    '.omega/asset-manifest.json': '{}',
    'src/index.md': '# home',
    'config/omega.json5': '{}',
    'package.json': '{}',
  }, 'omega-web-clean-');
}

// Run the command with cwd pointed at the consumer (the command reads
// process.cwd() through consumerPaths), and put the cwd back, pass or throw.
async function runIn(root, options = {}) {
  const previous = process.cwd();
  process.chdir(root);
  try {
    await clean(options);
  } finally {
    process.chdir(previous);
  }
}

describe('commands-clean', () => {
  test('dist/ and .omega/ are removed; the source tree is untouched', async () => {
    const root = consumer();

    await runIn(root);

    assert.strictEqual(fs.existsSync(path.join(root, 'dist')), false);
    assert.strictEqual(fs.existsSync(path.join(root, '.omega')), false);
    assert.strictEqual(fs.existsSync(path.join(root, 'src', 'index.md')), true);
    assert.strictEqual(fs.existsSync(path.join(root, 'config', 'omega.json5')), true);
    assert.strictEqual(fs.existsSync(path.join(root, 'package.json')), true);
  });

  test('clean is idempotent: a second run on an already-clean tree is a no-op', async () => {
    const root = consumer();

    await runIn(root);
    await runIn(root);

    assert.deepStrictEqual(fs.readdirSync(root).sort(), ['config', 'package.json', 'src']);
  });

  test('a tree that never built cleans without error', async () => {
    const root = writeTree({ 'package.json': '{}' }, 'omega-web-clean-fresh-');

    await runIn(root);

    assert.deepStrictEqual(fs.readdirSync(root), ['package.json']);
  });
});
