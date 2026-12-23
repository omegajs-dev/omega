/**
 * log-tags tests: the ONE identity tag guard (the contract: docs/shared/logging.md).
 *
 * A logger emits the tag `[@omega.js/<package>:<module>]`, so a log call whose message
 * STARTS with a literal bracket tag is a hand-written one, and fails here.
 * Interpolated brackets (`[${lang}]`, `[Memory ${label}]`) are data in the message,
 * not identity tags, so they pass.
 *
 * Run: npm test -- scripts/log-tags.test.js
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PACKAGES_DIR = path.join(ROOT, 'packages');

// A log call whose first argument opens with a bracket tag, plain, devtools-styled
// (`%c[Tag]`) or chalk-wrapped: in each the tag is still hand-written. The receiver
// is optional so a bare `log(` (an injected line printer) is caught too; the
// character class before the method name keeps `blog(`/`catalog(` out.
const LOG_CALL = /(?:^|[^\w$.])((?:[A-Za-z_$][\w$]*\.)*)(log|info|warn|error|debug)\(\s*(?:`\$\{\s*)?(?:chalk\.[a-z]+\(\s*)?(['"`])(?:%c)?\[([^\]\n]*)\]/g;

// The same tag ahead of the arguments it is spread with, `['[Tag]', ...args]`, which a call through `apply` takes.
const TAGGED_ARGUMENTS = /\[\s*(['"`])(?:%c)?\[([^\]\n]*)\]\1\s*,\s*\.\.\./g;

// The tag that IS allowed, `@omega.js/<package>:<module>` with any `:<sub>`
// after it, plus the one surviving mode marker.
const IDENTITY_TAG = /^@omega\.js\/[a-z0-9-]+(?::[a-z0-9-]+)+$/;
const DRY_RUN_MARKER = 'DRY RUN';

// An interpolation inside a tag stands for one segment, so `[@omega.js/mcp-router:${name}]` is the identity tag.
const isIdentityTag = (tag) => IDENTITY_TAG.test(tag.replace(/\$\{[^}]*\}/g, 'x'));

// A static tag: no interpolation, and identifier-ish content.
const STATIC_TAG = /^[A-Za-z@][\w .:@/-]*$/;

// Test harnesses and fixtures are stand-ins for consumer code, not OMEGA output.
const EXEMPT_PATH = /(^|\/)(test|tests|fixtures|harness)(\/|$)/;

// No package is exempt.
const EXEMPT_PACKAGES = new Set();

// The shipped source trees a package can carry: src/, and the MCP servers mcp-router ships beside it.
const SHIPPED_TREES = ['src', 'servers'];

// Scan one source string; returns [{ tag, method }] for every hand-written tag.
function findHandWrittenTags(source) {
  const calls = [...source.matchAll(LOG_CALL)].map(([, receiver, method, , tag]) => ({ receiver, method, tag }));
  const applied = [...source.matchAll(TAGGED_ARGUMENTS)].map(([, , tag]) => ({ receiver: 'console', method: 'apply', tag }));
  return [...calls, ...applied].filter(({ tag }) => !tag.includes('${') && STATIC_TAG.test(tag) && !isIdentityTag(tag) && tag !== DRY_RUN_MARKER);
}

// A raw stream write whose literal opens with a bracket: a sink that bypasses
// every logger still prints its tag by hand. Group 2 is the bracket's text.
const STREAM_WRITE = /(?:^|[^\w$.])(?:process\.)?(?:stderr|stdout)\.write\(\s*(['"`])(?:%c)?\[([^\]\n]*)\]/g;

// Scan one source string for stream writes opening with a hand-typed tag. Only
// the text before any interpolation counts: `[${ts}]` is data, `[mcp-router ${level}]` a tag.
function findHandWrittenWriteTags(source) {
  const found = [];
  for (const match of source.matchAll(STREAM_WRITE)) {
    const prefix = match[2].split('${')[0].trim();
    if (!prefix || !STATIC_TAG.test(prefix)) { continue; }
    if (isIdentityTag(match[2]) || prefix === DRY_RUN_MARKER) { continue; }
    found.push({ receiver: 'stream', method: 'write', tag: match[2] });
  }
  return found;
}

// Every packages/<pkg>/{src,servers}/**/*.js outside a harness/fixture path, plus web's
// browser runtime (packages/web/core/js), which logs to the visitor's console. The
// harness exemption does NOT apply inside core/js: its `pages/test/` tree is web's own
// DEMO PAGES (real shipped source), not a test harness.
function sourceFiles() {
  const files = [];
  const walk = (dir, { exemptHarnessPaths }) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') { continue; }
        walk(full, { exemptHarnessPaths });
        continue;
      }
      if (!entry.name.endsWith('.js')) { continue; }
      const rel = path.relative(PACKAGES_DIR, full);
      if (exemptHarnessPaths && EXEMPT_PATH.test(rel)) { continue; }
      files.push(full);
    }
  };
  for (const pkg of fs.readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!pkg.isDirectory()) { continue; }
    if (EXEMPT_PACKAGES.has(pkg.name)) { continue; }
    for (const tree of SHIPPED_TREES) {
      const dir = path.join(PACKAGES_DIR, pkg.name, tree);
      if (fs.existsSync(dir)) { walk(dir, { exemptHarnessPaths: true }); }
    }
  }
  const webRuntime = path.join(PACKAGES_DIR, 'web', 'core', 'js');
  if (fs.existsSync(webRuntime)) { walk(webRuntime, { exemptHarnessPaths: false }); }
  return files;
}

describe('log-tags', () => {
  test('fixture: hand-written tags are caught', () => {
    const source = [
      "console.warn('[Sentry] Caught error:', error);",
      'logger.log(`[watcher] Watching for changes...`);',
      "this.logger.log('[AUTH] syncAuth: Already in sync');",
      "console.log('[DRY-RUN] would write');",
      "console.log('%c[Checkout Dev] window._checkout available', 'color: #2563EB');",
    ].join('\n');

    const found = findHandWrittenTags(source);
    assert.deepStrictEqual(found.map((f) => f.tag), ['Sentry', 'watcher', 'AUTH', 'DRY-RUN', 'Checkout Dev']);
  });

  test('fixture: a chalk-wrapped tag is caught (the manager house style)', () => {
    const source = [
      // Chalk as the first argument, and chalk opening a template literal — both
      // are the same hand-written tag wearing a color.
      "logger.log(chalk.yellow('[Stripe] Would create product'));",
      "log(`${chalk.cyan('[SEO]')} Would update description`);",
    ].join('\n');

    assert.deepStrictEqual(findHandWrittenTags(source).map((f) => f.tag), ['Stripe', 'SEO']);
  });

  test('fixture: a bare-function line printer is caught (injected `log`/`warn` sinks)', () => {
    const source = [
      "warn(`[sections] ${key}: nothing inherited`);",
      "log('[Migrate] would move the file');",
      // …while a same-named property access is not a bare call, and words merely
      // ending in the method name are not calls at all.
      "const url = catalog('[not-a-tag] x');",
      "const entry = blog('[not-a-tag] y');",
    ].join('\n');

    assert.deepStrictEqual(findHandWrittenTags(source).map((f) => f.tag), ['sections', 'Migrate']);
  });

  test('fixture: a tag held in the array a call is applied to is caught; the identity tag and a list of selectors pass', () => {
    const source = [
      "const args = ['[omega]', ...Array.from(arguments)];",
      'const args = [`[@omega.js/desktop:${scope}]`, ...Array.from(arguments)];',
      "const args = ['[@omega.js/desktop:renderer]', ...Array.from(arguments)];",
      "const SELECTORS = ['[data-omega-show]', '[data-omega-hide]'];",
    ].join('\n');

    assert.deepStrictEqual(findHandWrittenTags(source).map((f) => f.tag), ['omega']);
  });

  test('fixture: the identity tag, the DRY RUN marker, and interpolated brackets pass', () => {
    const source = [
      // The runtime tag, hand-written or from a logger — either way it IS the tag.
      "console.log('[@omega.js/client:push] Subscribed');",
      "console.log('[@omega.js/client:push:sync] Synced');",
      // The one surviving mode marker.
      "console.log('[DRY RUN] would write');",
      // Data in the message, not an identity tag.
      'logger.log(`[${lang}] Messages translation saved`);',
      'logger.log(`[Memory ${label}] RSS: ${mem.rss}MB`);',
      // A logger that names itself carries no bracket in the message at all.
      "logger.log('Watching for changes...');",
      // The marker survives its chalk coat too — this is the manager's live shape
      // (src/lib/product-create.js), a report row through an injected line
      // printer, not a module tag.
      "log(`${chalk.yellow('[DRY RUN]')} Would create ${chalk.cyan(collection)} doc`);",
    ].join('\n');

    assert.deepStrictEqual(findHandWrittenTags(source), []);
  });

  test('fixture: an @omega.js tag without the colon form is caught; the colon form passes', () => {
    const source = [
      "console.error('[@omega.js/backend MCP] Request failed:', error);",
      "console.warn('[@omega.js/backend] config warnings');",
      "console.error('[@omega.js/backend:mcp] Request failed:', error);",
    ].join('\n');
    const writes = [
      "process.stderr.write('[@omega.js/backend MCP] Request failed\\n');",
      "process.stderr.write('[@omega.js/backend:mcp] Request failed\\n');",
    ].join('\n');

    assert.deepStrictEqual(findHandWrittenTags(source).map((f) => f.tag), ['@omega.js/backend MCP', '@omega.js/backend']);
    assert.deepStrictEqual(findHandWrittenWriteTags(writes).map((f) => f.tag), ['@omega.js/backend MCP']);
  });

  test('fixture: a raw stream write that hand-types its tag is caught; a timestamp or the family tag passes', () => {
    const source = [
      // The router's two sinks before they took the family tag.
      'process.stderr.write(`[mcp-router ${level}] ${args.join(\' \')}\\n`);',
      'process.stderr.write(`[omega-extension ${level}] ${args.join(\' \')}\\n`);',
      "process.stdout.write('[Build] done\\n');",
      // Data first, the family tag, and a non-word bracket all pass.
      'process.stdout.write(`[${ts}] signed ${file}\\n`);',
      "process.stderr.write(`[@omega.js/mcp-router:${name}] ${level}: ${line}\\n`);",
      'process.stdout.write(`[??] ${jsonLine}\\n`);',
    ].join('\n');

    assert.deepStrictEqual(findHandWrittenWriteTags(source).map((f) => f.tag), ['mcp-router ${level}', 'omega-extension ${level}', 'Build']);
  });

  test('live: no framework source hand-writes a log tag', () => {
    const offenders = [];
    for (const file of sourceFiles()) {
      const source = fs.readFileSync(file, 'utf8');
      for (const hit of [...findHandWrittenTags(source), ...findHandWrittenWriteTags(source)]) {
        offenders.push(`${path.relative(ROOT, file)} — ${hit.receiver}.${hit.method}('[${hit.tag}] …`);
      }
    }

    assert.deepStrictEqual(offenders, [], `hand-written log tags found — route them through the package's logger instead:\n${offenders.join('\n')}`);
  });
});
