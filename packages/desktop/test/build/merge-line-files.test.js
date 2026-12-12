// Build-layer tests for utils/merge-line-files.js: verify the .env / .gitignore merge convention
// (Default + Custom sections) AND the double-quote normalization for .env values.

const path = require('path');
const { mergeLineBasedFiles, normalizeEnvLine, DEFAULT_MARKER, CUSTOM_MARKER } =
  require(path.join(__dirname, '..', '..', 'dist', 'utils', 'merge-line-files.js'));
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');

describe('merge-line-files: env + gitignore merge', () => {
  const step = steps();

  test('preserves user value in default section across merges (and quotes it)', step(() => {
    const existing = `${DEFAULT_MARKER}
GH_TOKEN=ghp_secret123
OMEGA_ADMIN_KEY=

${CUSTOM_MARKER}
`;
    const incoming = `${DEFAULT_MARKER}
GH_TOKEN=""
OMEGA_ADMIN_KEY=""

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    // Value is preserved AND now wrapped in double quotes.
    assert.ok(merged.includes('GH_TOKEN="ghp_secret123"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('GH_TOKEN="ghp_secret123"')}`);
    // Empty value stays unquoted.
    assert.match(merged, /OMEGA_ADMIN_KEY=\s*$|OMEGA_ADMIN_KEY=""/m);
  }));

  test('preserves Custom section keys + values (normalized to quoted form)', step(() => {
    const existing = `${DEFAULT_MARKER}
GH_TOKEN=""

${CUSTOM_MARKER}
USER_CUSTOM=hello
ANOTHER_KEY=world
`;
    const incoming = `${DEFAULT_MARKER}
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    assert.ok(merged.includes('USER_CUSTOM="hello"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('USER_CUSTOM="hello"')}`);
    assert.ok(merged.includes('ANOTHER_KEY="world"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('ANOTHER_KEY="world"')}`);
  }));

  test('adds new framework keys to Default section', step(() => {
    const existing = `${DEFAULT_MARKER}
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const incoming = `${DEFAULT_MARKER}
GH_TOKEN=""
NEW_KEY=""

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    assert.ok(merged.includes('NEW_KEY=""'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('NEW_KEY=""')}`);
  }));

  test('migrates user-added keys in Default to Custom when no longer in framework defaults', step(() => {
    const existing = `${DEFAULT_MARKER}
GH_TOKEN="mine"
MY_OLD_KEY="savedvalue"

${CUSTOM_MARKER}
ALREADY_CUSTOM="ok"
`;
    const incoming = `${DEFAULT_MARKER}
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    assert.ok(merged.includes('GH_TOKEN="mine"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('GH_TOKEN="mine"')}`);
    assert.ok(merged.includes('MY_OLD_KEY="savedvalue"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('MY_OLD_KEY="savedvalue"')}`);
    assert.ok(merged.includes('ALREADY_CUSTOM="ok"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('ALREADY_CUSTOM="ok"')}`);
  }));

  test('gitignore: preserves user-added lines in Custom section', step(() => {
    const existing = `${DEFAULT_MARKER}
node_modules/
dist/

${CUSTOM_MARKER}
.idea/
my-secret.key
`;
    const incoming = `${DEFAULT_MARKER}
node_modules/
dist/
release/

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, '.gitignore');
    assert.ok(merged.includes('release/'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('release/')}`);
    assert.ok(merged.includes('.idea/'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('.idea/')}`);
    assert.ok(merged.includes('my-secret.key'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('my-secret.key')}`);
  }));

  // The framework block is COMPLETELY managed: a retired framework line and a
  // line a user typed into the framework block cannot be told apart, and the
  // block header says it is overwritten on every setup, so a line the new
  // block does not carry leaves the file.
  test('gitignore: a Default line the new defaults no longer carry DROPS instead of migrating (#926)', step(() => {
    const existing = `${DEFAULT_MARKER}
node_modules/
my-fork-only.txt

${CUSTOM_MARKER}
`;
    const incoming = `${DEFAULT_MARKER}
node_modules/
dist/

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, '.gitignore');
    assert.ok(!merged.includes('my-fork-only.txt'), `expected ${JSON.stringify(merged)} not to include ${JSON.stringify('my-fork-only.txt')}`);
    assert.ok(merged.includes('dist/'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('dist/')}`);
  }));

  // The value a retired key holds is the user's DATA, so it still migrates
  // (the case above); an EMPTY retired key holds nothing and drops.
  test('env: an EMPTY retired key drops instead of migrating to Custom (#926)', step(() => {
    const existing = `${DEFAULT_MARKER}
GH_TOKEN="mine"
MY_EMPTY_KEY=

${CUSTOM_MARKER}
`;
    const incoming = `${DEFAULT_MARKER}
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    assert.ok(!merged.includes('MY_EMPTY_KEY'), `expected ${JSON.stringify(merged)} not to include ${JSON.stringify('MY_EMPTY_KEY')}`);
    assert.ok(merged.includes('GH_TOKEN="mine"'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('GH_TOKEN="mine"')}`);
  }));

  test('idempotent: merging the same content twice yields stable output', step(() => {
    const existing = `${DEFAULT_MARKER}
GH_TOKEN=secret

${CUSTOM_MARKER}
USER_KEY=value
`;
    const incoming = `${DEFAULT_MARKER}
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const once  = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    const twice = mergeLineBasedFiles(once,     incoming, ENV_FILE);
    assert.strictEqual(twice, once);
  }));

  test('comments in Default section are carried through unchanged', step(() => {
    const existing = `${DEFAULT_MARKER}
# group comment
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const incoming = `${DEFAULT_MARKER}
# group comment
GH_TOKEN=""

${CUSTOM_MARKER}
`;
    const merged = mergeLineBasedFiles(existing, incoming, ENV_FILE);
    assert.ok(merged.includes('# group comment'), `expected ${JSON.stringify(merged)} to include ${JSON.stringify('# group comment')}`);
  }));

  // ─── normalizeEnvLine direct tests ───────────────────────────────────────────
  test('normalizeEnvLine: wraps unquoted values in double quotes', step(() => {
    assert.strictEqual(normalizeEnvLine('GH_TOKEN=ghp_xxx'), 'GH_TOKEN="ghp_xxx"');
    assert.strictEqual(normalizeEnvLine('PATH=/usr/local/bin'), 'PATH="/usr/local/bin"');
  }));

  test('normalizeEnvLine: leaves already-quoted values alone', step(() => {
    assert.strictEqual(normalizeEnvLine('KEY="value"'), 'KEY="value"');
    assert.strictEqual(normalizeEnvLine('KEY="value with spaces"'), 'KEY="value with spaces"');
  }));

  test('normalizeEnvLine: canonicalizes single quotes to double quotes', step(() => {
    assert.strictEqual(normalizeEnvLine("KEY='single'"), 'KEY="single"');
  }));

  test('normalizeEnvLine: an empty value becomes KEY=""', step(() => {
    assert.strictEqual(normalizeEnvLine('KEY='), 'KEY=""');
    assert.strictEqual(normalizeEnvLine('KEY=   '), 'KEY=""');
  }));

  test('normalizeEnvLine: keeps embedded quotes and backslashes as dotenv reads them', step(() => {
    assert.strictEqual(normalizeEnvLine('KEY=he said "hi"'), 'KEY="he said "hi""');
    assert.strictEqual(normalizeEnvLine('KEY=back\\slash'), 'KEY="back\\slash"');
  }));

  test('normalizeEnvLine: preserves comments and blank lines verbatim', step(() => {
    assert.strictEqual(normalizeEnvLine('# this is a comment'), '# this is a comment');
    assert.strictEqual(normalizeEnvLine(''), '');
    assert.strictEqual(normalizeEnvLine('   '), '   ');
  }));

  test('normalizeEnvLine: preserves leading whitespace on KEY=VALUE lines', step(() => {
    assert.strictEqual(normalizeEnvLine('  KEY=val'), '  KEY="val"');
  }));
});
