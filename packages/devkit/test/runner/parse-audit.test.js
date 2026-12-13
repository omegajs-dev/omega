/**
 * parse-audit tests — the tree walker must catch SyntaxError files (including
 * the motivating case: a regex literal corrupted by a rename sweep) without
 * false-positives on valid CJS, ESM, or shebang'd sources, and without
 * descending into build-output dirs.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');

const { parseAuditTree } = require('../../src/parse-audit.js');

describe('parse-audit', () => {
  test('parse-audit: catches a rename-corrupted regex literal, passes valid CJS/ESM/shebang', () => {
    const root = writeTree({
      // Valid CJS
      'lib/good.js': `const path = require('path');\nmodule.exports = { p: path.sep };\n`,
      // Valid ESM (would fail a CJS-wrap parse — must not be reported)
      'web/module.js': `import path from 'node:path';\nexport const p = path.sep;\n`,
      // Valid CJS with shebang
      'bin/cli.js': `#!/usr/bin/env node\nconsole.log('ok');\n`,
      // The motivating casualty: unescaped / injected into a regex literal
      'cli/broken.js': `const re = /({{\\s*?@omega.js/backend\\s*?}})/sgm;\nmodule.exports = re;\n`,
    }, 'omega-parse-audit-mixed-');

    const { checked, failures } = parseAuditTree(root);
    assert.strictEqual(checked, 4);
    assert.strictEqual(failures.length, 1);
    assert.strictEqual(failures[0].file, path.join('cli', 'broken.js'));
    assert.match(failures[0].error, /Invalid regular expression flags|Unexpected/);
  });

  test('parse-audit: of three ES module files, names the broken one and passes the other two', () => {
    const root = writeTree({
      'routes/get.js': `import path from 'node:path';\nexport default async () => path.sep;\n`,
      'routes/post.js': `#!/usr/bin/env node\nexport default async ({ ctx }) => ctx;\n`,
      'routes/broken.js': `import path from 'node:path';\nexport default async () => { path.sep(((;\n`,
    }, 'omega-parse-audit-esm-');

    const { checked, failures } = parseAuditTree(root);

    assert.strictEqual(checked, 3);
    assert.deepStrictEqual(failures.map((failure) => failure.file), [path.join('routes', 'broken.js')]);
  });

  test('parse-audit: skips build-output dirs by default, honors custom skipDirs', () => {
    const root = writeTree({
      'src/ok.js': `module.exports = 1;\n`,
      'node_modules/dep/broken.js': `syntax error here(((\n`,
      'dist/broken.js': `also broken(((\n`,
      '_backup/broken.js': `broken too(((\n`,
    }, 'omega-parse-audit-skips-');

    // Defaults: node_modules + dist skipped; _backup is NOT in the default list
    const withDefaults = parseAuditTree(root);
    assert.strictEqual(withDefaults.checked, 2);
    assert.strictEqual(withDefaults.failures.length, 1);
    assert.strictEqual(withDefaults.failures[0].file, path.join('_backup', 'broken.js'));

    // Custom list replaces the defaults
    const custom = parseAuditTree(root, { skipDirs: ['node_modules', 'dist', '_backup'] });
    assert.strictEqual(custom.checked, 1);
    assert.strictEqual(custom.failures.length, 0);
  });
});
