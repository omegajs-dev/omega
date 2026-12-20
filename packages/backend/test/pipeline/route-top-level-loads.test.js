/**
 * Test: a route file loads what it reads at the top of its file, never inside a function.
 *
 * A top-level load starts its line at column 0 and one inside a function never does, so
 * the scan names every indented line holding a bare `require(` or `import(` call. Comments
 * are blanked first, so one is skipped, and so is a method call such as `omega.require(`,
 * the framework's copy of a package.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const assert = require('node:assert/strict');
const { stripComments } = require('../../dist/vendor/devkit/load-forms.js');
const { describe, test, writeTree } = require('@omega.js/backend/test');

const PACKAGE_ROOT = path.join(__dirname, '../..');
const ROUTES_DIR = path.join(PACKAGE_ROOT, 'dist/omega/routes');

// `require(` or `import(` not reached through a dot or as part of a longer name
const BARE_LOAD = /(?<![\w$.])(?:require|import)\s*\(/;

/** Every indented bare load under `root/**\/*.js`, as `{ file, line }`. */
function scanRoutes(root) {
  const found = [];

  for (const file of jetpack.find(root, { matching: '**/*.js' })) {
    // Comments blanked with their newlines kept, so a line number is the source's
    const lines = stripComments(jetpack.read(file)).split('\n');

    lines.forEach((line, index) => {
      if (!/^\s/.test(line) || !BARE_LOAD.test(line)) { return; }

      found.push({ file: path.resolve(file), line: index + 1 });
    });
  }

  return found;
}

/** A scratch routes tree holding one route file at `relative` with this source. */
function routeTree(relative, source) {
  const root = writeTree({ [relative]: source }, 'omega-backend-route-loads-');

  return { root, file: path.join(root, relative) };
}

describe('A route file loads at the top of its file', () => {
  test('no-built-route-file-loads-inside-a-function', () => {
    const offenders = scanRoutes(ROUTES_DIR).map(({ file, line }) => (
      `${path.relative(PACKAGE_ROOT, file)}:${line}: a route loads inside a function; load it at the top of the file`
    ));

    assert.deepStrictEqual(offenders, []);
  });

  test('an-import-inside-a-handler-is-named-by-file-and-line', () => {
    const { root, file } = routeTree('demo/get.js', `export default async ({ ctx }) => {
  const { default: demo } = await import('x');

  return ctx.respond(demo);
};
`);

    assert.deepStrictEqual(scanRoutes(root), [{ file, line: 2 }]);
  });

  test('a-require-inside-a-provider-function-is-named-by-file-and-line', () => {
    const { root, file } = routeTree('payments/demo/providers/demo.js', `module.exports = {
  async run({ ctx }) {
    const DemoLib = require('../../../libraries/demo.js');

    return DemoLib.request('/demo', { ctx });
  },
};
`);

    assert.deepStrictEqual(scanRoutes(root), [{ file, line: 3 }]);
  });

  test('loads-all-at-the-top-are-named-nowhere', () => {
    const { root } = routeTree('demo/get.js', `import demo from 'x';
const DemoLib = require('../../libraries/demo.js');

export default async ({ ctx }) => {
  return ctx.respond(DemoLib.request(demo));
};
`);

    assert.deepStrictEqual(scanRoutes(root), []);
  });

  test('an-indented-comment-mentioning-a-load-is-skipped', () => {
    const { root } = routeTree('demo/get.js', `export default async ({ ctx }) => {
  // never await import('x') here
  /* nor require('../../libraries/demo.js') */
  return ctx.respond({});
};
`);

    assert.deepStrictEqual(scanRoutes(root), []);
  });

  test('an-indented-omega-require-is-skipped', () => {
    const { root } = routeTree('demo/get.js', `export default async ({ ctx }) => {
  const moment = ctx.omega.require('moment');

  return ctx.respond(moment.utc());
};
`);

    assert.deepStrictEqual(scanRoutes(root), []);
  });
});
