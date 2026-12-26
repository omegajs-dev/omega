/**
 * Test: an ES module handler loads through require() and runs
 *
 * A `.js` handler with `export default` and no `"type": "module"` loads
 * through a plain require(). The Node half writes a route and an auth hook
 * into scratch in a handler's body forms (an `import` of a CommonJS helper,
 * `import.meta.dirname`, a lazy `await import()`) and runs each default
 * export; the emulator half sees the framework's own ES module handlers run
 * inside the functions emulator.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, writeTree } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

// The helper and the lazy module a handler reaches: CommonJS, as a helper beside a handler stays
const SIBLINGS = {
  'helper.js': "module.exports = { tag: 'from-helper' };\n",
  'lazy.js': "module.exports = { tag: 'from-lazy' };\n",
};

const ROUTE = `import helper from './helper.js';

export default async ({ ctx, omega, user, data, usage, analytics }) => {
  const lazy = await import('./lazy.js');

  return {
    uid: user.uid,
    data,
    helper: helper.tag,
    lazy: lazy.default.tag,
    dirname: import.meta.dirname,
  };
};
`;

const AUTH_HOOK = `import helper from './helper.js';

export default async ({ ctx, omega, user, context }) => {
  const lazy = await import('./lazy.js');

  return {
    uid: user.uid,
    eventType: context.eventType,
    helper: helper.tag,
    lazy: lazy.default.tag,
    dirname: import.meta.dirname,
  };
};
`;

/** The two things every handler is handed, on a real instance. */
function ownPayload() {
  const omega = ownOmega();

  return { ctx: ownContext(omega).ctx, omega };
}

describe('An ES module handler loads through require() and its default export runs', () => {
  test('an-es-module-route-loads-through-require-and-runs-with-its-payload', async () => {
    const dir = writeTree({ ...SIBLINGS, 'get.js': ROUTE }, 'omega-backend-handlers-');
    const handler = require(path.join(dir, 'get.js')).default;

    const { ctx, omega } = ownPayload();
    const result = await handler({ ctx, omega, user: { uid: 'uid-route' }, data: { n: 7 }, usage: ctx.usage, analytics: ctx.analytics });

    assert.deepStrictEqual(result, {
      uid: 'uid-route',
      data: { n: 7 },
      helper: 'from-helper',
      lazy: 'from-lazy',
      dirname: dir,
    });
  });

  test('an-es-module-auth-hook-loads-through-require-and-runs-with-its-payload', async () => {
    const dir = writeTree({ ...SIBLINGS, 'on-create.js': AUTH_HOOK }, 'omega-backend-handlers-');
    const hook = require(path.join(dir, 'on-create.js')).default;

    const result = await hook({ ...ownPayload(), user: { uid: 'uid-hook' }, context: { eventType: 'user.create' } });

    assert.deepStrictEqual(result, {
      uid: 'uid-hook',
      eventType: 'user.create',
      helper: 'from-helper',
      lazy: 'from-lazy',
      dirname: dir,
    });
  });

  // The emulator runs the framework's own handlers from this package's dist:
  // loadHandler answering them proves they are ES modules, and the emulator
  // serving them proves its workers load one through require()
  test('inside-the-functions-emulator-an-es-module-route-and-auth-handler-run', async () => {
    const { http, firestore, accounts } = await emulator();
    const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
    const dist = path.join(__dirname, '..', '..', '..', 'dist', 'omega');

    assert.strictEqual(typeof loadHandler(path.join(dist, 'routes', 'health', 'get.js')), 'function', 'the health route is an ES module');
    assert.strictEqual(typeof loadHandler(path.join(dist, 'events', 'auth', 'on-create.js')), 'function', 'the auth on-create handler is an ES module');

    const response = await http.as('none').get('omega/health');
    assertSuccess(response, 'the emulator served the ES module route');

    // A seeded persona's doc is written by auth on-create inside the emulator
    const doc = await firestore.get(`users/${accounts.basic.uid}`);
    assert.strictEqual(doc && doc.auth && doc.auth.uid, accounts.basic.uid, 'the emulator ran the ES module auth handler');
  });
});
