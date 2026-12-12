/**
 * Consumer-scan permalink extraction — the regex that decides whether a
 * consumer page suppresses a framework default at the same URL.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, writeTree, applyEnv } = require('@omega.js/web/test');

const reads = require('../dist/vendor/devkit/reads.js');
const { setEnvironment } = require('../dist/vendor/config/environment.js');
const { permalinkOf, scanConsumerPages } = require('../dist/consumer-scan.js');
const { createDecisions } = require('../dist/decisions.js');

describe('consumer-scan', () => {
  test('permalinkOf: bare value', () => {
    assert.strictEqual(permalinkOf('---\npermalink: /about\n---'), '/about');
  });

  test('permalinkOf: trailing slash stripped', () => {
    assert.strictEqual(permalinkOf('---\npermalink: /about/\n---'), '/about');
  });

  test('permalinkOf: root permalink preserved', () => {
    assert.strictEqual(permalinkOf('---\npermalink: /\n---'), '/');
  });

  test('permalinkOf: double-quoted value', () => {
    assert.strictEqual(permalinkOf('---\npermalink: "/about/"\n---'), '/about');
  });

  test('permalinkOf: single-quoted value', () => {
    assert.strictEqual(permalinkOf("---\npermalink: '/about/'\n---"), '/about');
  });

  test('permalinkOf: spaced path inside quotes (cp198)', () => {
    assert.strictEqual(permalinkOf('---\npermalink: "/my page/"\n---'), '/my page');
  });

  test('permalinkOf: Liquid-templated permalink (cp198)', () => {
    assert.strictEqual(permalinkOf('---\npermalink: /{{ page.lang }}/about/\n---'), '/{{ page.lang }}/about');
  });

  test('permalinkOf: paginated blog default', () => {
    assert.strictEqual(permalinkOf('---\npermalink: /blog/page/:num/\n---'), '/blog/page/:num');
  });

  test('permalinkOf: no permalink returns null', () => {
    assert.strictEqual(permalinkOf('---\ntitle: Hello\n---'), null);
  });

  test('permalinkOf: empty frontmatter returns null', () => {
    assert.strictEqual(permalinkOf(''), null);
  });

  test('permalinkOf: body-text permalink mention never claims a URL (cp199)', () => {
    assert.strictEqual(permalinkOf('---\ntitle: Docs\n---\nSet this in frontmatter:\n\npermalink: /terms/\n'), null);
  });

  test('permalinkOf: file without frontmatter returns null (cp199)', () => {
    assert.strictEqual(permalinkOf('# Readme\npermalink: /terms/\n'), null);
  });

  test('permalinkOf: trailing YAML comment stripped from unquoted value (cp199)', () => {
    assert.strictEqual(permalinkOf('---\npermalink: /about/ # legal page\n---'), '/about');
  });

  test('permalinkOf: quoted value keeps its content when a comment follows (cp199)', () => {
    assert.strictEqual(permalinkOf('---\npermalink: "/my page/" # note\n---'), '/my page');
  });

  test('permalinkOf: BOM before frontmatter tolerated (cp199)', () => {
    assert.strictEqual(permalinkOf('\uFEFF---\npermalink: /about\n---'), '/about');
  });

  // ---- The scan itself: one entry per page, so a collision can name the FILES
  // that claim a URL, not just the URL.
  test('scanConsumerPages: one entry per page, recursively', () => {
    const root = writeTree({
      'pages/about.md': '---\npermalink: /about/\n---\nabout',
      'pages/company/team.html': '---\npermalink: /team\n---\nteam',
      'pages/no-permalink.md': '---\ntitle: Draft\n---\ndraft',
      'pages/notes.txt': 'permalink: /notes',
    }, 'omega-scan-');

    assert.deepStrictEqual(scanConsumerPages(root).map((page) => ({ file: path.relative(root, page.file), url: page.url })).sort((a, b) => a.file.localeCompare(b.file)), [
      { file: path.join('pages', 'about.md'), url: '/about' },
      { file: path.join('pages', 'company', 'team.html'), url: '/team' },
      { file: path.join('pages', 'no-permalink.md'), url: '/no-permalink' },
    ]);
  });

  test('scanConsumerPages: a missing pages dir scans to nothing', () => {
    const root = mkTmp('omega-scan-');

    assert.deepStrictEqual(scanConsumerPages(root), []);
  });

  test('#954: a permalink-less page claims its file path and suppresses the default at it', (t) => {
    const root = writeTree({ 'pages/pricing.md': '---\nmeta:\n  title: Plans\n---\nour pricing' }, 'omega-scan-');
    const restoreEnvironment = applyEnv(['OMEGA_ENVIRONMENT']);
    setEnvironment('development');
    t.after(() => {
      reads.closeScope();
      restoreEnvironment();
    });

    assert.deepStrictEqual(scanConsumerPages(root).map((page) => ({ file: path.relative(root, page.file), url: page.url })), [
      { file: path.join('pages', 'pricing.md'), url: '/pricing' },
    ]);

    reads.openScope({ consumerDir: root });
    const logged = [];
    const decisions = createDecisions({ consumerDir: root, collectionDirs: [], log: (message) => logged.push(message) });
    decisions.framework([{ label: 'defaults/pages/pricing.md', url: '/pricing' }]);

    assert.deepStrictEqual(decisions.suppressedUrls(), ['/pricing'], 'the default pricing page steps aside');
    assert.deepStrictEqual(logged, [], 'an override, never a collision');
  });

  test('#954: a paginated page with no permalink claims its file path', () => {
    const root = writeTree({ 'pages/chapters.md': '---\npagination:\n  data: chapters\n  size: 1\nmeta:\n  title: Chapters\n---\nchapter' }, 'omega-scan-');

    assert.deepStrictEqual(scanConsumerPages(root).map((page) => ({ file: path.relative(root, page.file), url: page.url })), [
      { file: path.join('pages', 'chapters.md'), url: '/chapters' },
    ], 'its first page really serves there');
  });
});
