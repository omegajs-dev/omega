// migrateTarget: the extension leg of the brand root's `omega migrate`. The one
// move it carries today puts flat legacy hook files into the nested layout the
// defaults scaffold writes; report mode names the moves and writes nothing.

const path = require('path');
const jetpack = require('fs-jetpack');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const { migrateTarget } = require(path.join(SRC, 'commands', 'lib', 'migrate.js'));
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/extension/test');

// A consumer on a legacy spec, carrying two of the three flat hook files
function stageFlatHooks(spec = '^1.5.0') {
  const tmp = mkTmp('extension-migrate-');
  jetpack.write(path.join(tmp, 'package.json'), { name: 'staged-app', devDependencies: { '@omega.js/extension': spec } });
  jetpack.write(path.join(tmp, 'hooks', 'build:pre.js'), 'module.exports = async () => "pre";\n');
  jetpack.write(path.join(tmp, 'hooks', 'middleware:request.js'), 'module.exports = async () => "request";\n');
  return tmp;
}

describe('migrateTarget: the flat hook files move into the nested layout', () => {
  test('report mode names every move and writes nothing', () => {
    const tmp = stageFlatHooks();

    const result = migrateTarget(tmp);

    assert.deepStrictEqual(result.due, [
      'move hooks/build:pre.js → hooks/build/pre.js',
      'move hooks/middleware:request.js → hooks/middleware/request.js',
    ]);
    assert.deepStrictEqual(result.changed, []);
    assert.deepStrictEqual(result.errors, []);
    assert.strictEqual(jetpack.exists(path.join(tmp, 'hooks', 'build:pre.js')), 'file');
    assert.strictEqual(jetpack.exists(path.join(tmp, 'hooks', 'build', 'pre.js')), false);
  });

  test('execute moves each file, contents intact, and a second run finds nothing', () => {
    const tmp = stageFlatHooks();

    const first = migrateTarget(tmp, { execute: true });

    assert.deepStrictEqual(first.changed, [
      'moved hooks/build:pre.js → hooks/build/pre.js',
      'moved hooks/middleware:request.js → hooks/middleware/request.js',
    ]);
    assert.deepStrictEqual(first.due, []);
    assert.strictEqual(jetpack.exists(path.join(tmp, 'hooks', 'build:pre.js')), false);
    assert.strictEqual(jetpack.read(path.join(tmp, 'hooks', 'build', 'pre.js')), 'module.exports = async () => "pre";\n');

    assert.deepStrictEqual(migrateTarget(tmp, { execute: true }), { due: [], changed: [], errors: [] });
    assert.deepStrictEqual(migrateTarget(tmp), { due: [], changed: [], errors: [] });
  });

  test('a nested file already there refuses that move in both modes, both files intact, and the other moves still run', () => {
    const refusal = 'refused hooks/build:pre.js → hooks/build/pre.js: hooks/build/pre.js is already there; compare the two, keep one by hand, then run `omega migrate --execute` again';
    const tmp = stageFlatHooks();
    jetpack.write(path.join(tmp, 'hooks', 'build', 'pre.js'), 'module.exports = async () => "nested";\n');

    const report = migrateTarget(tmp);
    assert.deepStrictEqual(report.errors, [refusal]);
    assert.deepStrictEqual(report.due, ['move hooks/middleware:request.js → hooks/middleware/request.js']);

    const executed = migrateTarget(tmp, { execute: true });
    assert.deepStrictEqual(executed.errors, [refusal]);
    assert.deepStrictEqual(executed.changed, ['moved hooks/middleware:request.js → hooks/middleware/request.js']);
    assert.strictEqual(jetpack.read(path.join(tmp, 'hooks', 'build:pre.js')), 'module.exports = async () => "pre";\n');
    assert.strictEqual(jetpack.read(path.join(tmp, 'hooks', 'build', 'pre.js')), 'module.exports = async () => "nested";\n');
    assert.strictEqual(jetpack.read(path.join(tmp, 'hooks', 'middleware', 'request.js')), 'module.exports = async () => "request";\n');
  });

  test('a `file:` install and a post-2.0.0 spec have nothing to migrate', () => {
    assert.deepStrictEqual(migrateTarget(stageFlatHooks('file:../../packages/extension')), { due: [], changed: [], errors: [] });
    assert.deepStrictEqual(migrateTarget(stageFlatHooks('2.1.0')), { due: [], changed: [], errors: [] });
  });
});
