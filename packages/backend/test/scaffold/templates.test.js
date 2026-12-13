/**
 * Test: the shipped scaffold templates. `templates/` is what setup writes into
 * a consumer that carries no file of its own, so a template's default IS the
 * brand's default until someone edits it. Pinned: storage denies everything (a
 * brand that serves files opts in per-path), and the internal welcome page
 * carries its own title instead of 404.html's. Pure file reads.
 *
 * Run (from packages/backend): npm test -- test/scaffold/templates.test.js
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const TEMPLATES_DIR = path.join(__dirname, '..', '..', 'templates');

function readTemplate(...segments) {
  return fs.readFileSync(path.join(TEMPLATES_DIR, ...segments), 'utf8');
}

function readTitle(html) {
  const match = html.match(/<title>([^<]*)<\/title>/);

  return match ? match[1] : null;
}

describe('Shipped templates: storage denies by default, the welcome page owns its title', () => {
  test('storage-rules-template-denies-by-default', async () => {
    const rules = readTemplate('storage.rules');
    const allows = rules.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('allow '));

    assert.strictEqual(allows.length, 1, `the template must carry exactly one allow rule (found ${allows.length})`);
    assert.match(allows[0], /^allow read, write:\s*if false;$/, `the shipped default must deny everything (found "${allows[0]}")`);
    assert.strictEqual(rules.includes('request.auth'), false, 'the scaffold default must not grant on authentication alone');
  });

  test('welcome-page-template-titles-itself', async () => {
    const index = readTemplate('public', 'index.html');
    const notFound = readTemplate('public', '404.html');

    assert.strictEqual(readTitle(index), 'Welcome', 'index.html must title itself, not carry 404.html\'s title');
    assert.strictEqual(index.includes('Welcome!'), true, 'index.html is still the internal welcome page');
    assert.strictEqual(readTitle(notFound), '404 Error Page', '404.html keeps its own title');
  });
});
