/**
 * Registration guard, yours to extend: what this target deploys, and whether every
 * route it dispatches to still loads. `src/index.js` is read as TEXT (requiring it
 * boots the framework); each route handler IS required, so a broken import fails here.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const omega = require('@omega.js/backend');

// The framework's own copy: a target declares no json5 of its own
const JSON5 = omega.require('json5');

const APP_DIR = path.join(__dirname, '..', '..');
const SRC = path.join(APP_DIR, 'src');
const INDEX = fs.readFileSync(path.join(SRC, 'index.js'), 'utf8');

const FRAMEWORK_DIR = path.dirname(require.resolve('@omega.js/backend/package.json', { paths: [APP_DIR] }));

// The prefixes the framework's own registrations occupy. A consumer export
// wearing one would silently overwrite a framework function, or be overwritten
// by it. Either way something stops deploying.
const RESERVED_PREFIXES = ['omega_', 'bm_'];

// The HTTP verbs the request pipeline looks for as `<route>/<method>.js`.
const METHOD_FILES = ['get.js', 'post.js', 'put.js', 'patch.js', 'delete.js'];

/**
 * The consumer Cloud Functions index.js registers, read out of the source:
 * `omega.functions.<name> = …omega.routes.run('<route>', { req, res })`.
 * @returns {Array<{name: string, route: string}>}
 */
function consumerFunctions() {
  return [...INDEX.matchAll(/omega\.functions\.(\w+)\s*=([\s\S]*?);\n/g)].map((match) => ({
    name: match[1],
    route: (match[2].match(/routes\.run\(\s*'([^']+)'/) || [])[1],
  }));
}

// A custom-server backend carries no firebase.json: null, and the cases that read it skip.
// Comments are fine in it, as they are for the Firebase CLI and every omega verb.
function firebaseJson() {
  const file = path.join(APP_DIR, 'firebase.json');
  return fs.existsSync(file) ? JSON5.parse(fs.readFileSync(file, 'utf8')) : null;
}

describe('Registration: what this target deploys, and every route it dispatches loads', () => {
  test('index-js-boots-the-installed-framework', () => {
    assert.match(INDEX, /require\('@omega\.js\/backend'\)/, 'index.js does not boot @omega.js/backend');
    assert.match(INDEX, /\.initialize\(/, 'omega.initialize(…) is the bootstrap call');
    assert.match(INDEX, /module\.exports = omega\.functions;/, 'index.js exports omega.functions, the Cloud Functions map');

    // The specifier index.js requires, resolved the way NODE resolves it FROM
    // src/, the same lookup the deployed function performs at cold start. A
    // renamed dependency, a missing workspace link or a `file:` path off by a
    // directory all fail here instead of at boot.
    const resolved = require.resolve('@omega.js/backend', { paths: [SRC] });

    assert.ok(resolved.startsWith(FRAMEWORK_DIR + path.sep), `index.js's '@omega.js/backend' resolves to ${resolved}, outside the framework package`);
  });

  test('no-consumer-function-takes-the-framework-namespace', () => {
    for (const fn of consumerFunctions()) {
      for (const prefix of RESERVED_PREFIXES) {
        assert.ok(!fn.name.startsWith(prefix), `omega.functions.${fn.name} takes the framework's reserved "${prefix}" prefix: one of the two functions will not deploy`);
      }
    }
  });

  test('every-dispatched-route-resolves-and-loads', () => {
    // The pipeline resolves `path.resolve(<routesDir>, <route>)` and then
    // takes `<method>.js` if it exists, `index.js` otherwise. A function that
    // does not dispatch through `omega.routes.run()` carries its handler inline: nothing to
    // resolve, so it is this test's business only if it names a route.
    for (const fn of consumerFunctions().filter((f) => f.route)) {
      const routeDir = path.resolve(SRC, 'routes', fn.route);
      assert.ok(fs.existsSync(routeDir), `src/routes/${fn.route}/ does not exist: the route answers 500`);

      const handlers = [...METHOD_FILES, 'index.js']
        .map((file) => path.join(routeDir, file))
        .filter((file) => fs.existsSync(file));

      assert.ok(handlers.length > 0, `src/routes/${fn.route}/ has no <method>.js and no index.js: every request answers 405`);

      // Requiring is the point: a route's own imports are exercised here instead
      // of at cold start.
      for (const file of handlers) {
        // A route is an ES module: require() answers its namespace, the handler its default export
        const handler = require(file).default;

        assert.strictEqual(typeof handler, 'function', `${path.relative(APP_DIR, file)} has no default export handler function (export default async (...) => {})`);
        assert.strictEqual(handler.constructor.name, 'AsyncFunction', `${path.relative(APP_DIR, file)}'s handler is not async`);
      }
    }
  });

  test('firebase-deploys-the-staged-dist', (t) => {
    const FIREBASE = firebaseJson();
    if (FIREBASE === null) return t.skip('no firebase.json in this target');

    // `omega build` copies src/** to dist/** and firebase.json deploys dist/.
    assert.strictEqual(FIREBASE.functions[0].source, 'dist', 'functions deploy from the staged dist/, never src/');
    assert.strictEqual(FIREBASE.hosting.public, 'dist/public', 'hosting serves the staged public dir');
  });

  test('the-omega-api-rewrite-serves-the-framework-prefixes-first', (t) => {
    const firebase = firebaseJson();
    if (firebase === null) return t.skip('no firebase.json in this target');
    const rewrites = firebase.hosting.rewrites;
    const api = rewrites.find((r) => r.function === 'omega_api');

    assert.ok(api, 'no omega_api rewrite: every built-in route would 404');

    // Firebase hosting glob groups match a WHOLE path, so `/omega/**` alone would
    // not cover the bare `/omega`. Each prefix is listed on its own as well.
    const alternatives = api.source.replace(/^\{|\}$/g, '').split(',');

    for (const prefix of ['/omega', '/omega/**']) {
      assert.ok(alternatives.includes(prefix), `the ${prefix} path is not routed to omega_api`);
    }

    // The omega rewrite has to stay FIRST: hosting takes the first match, and a
    // broader pattern above it would swallow the framework prefixes.
    assert.strictEqual(rewrites[0].function, 'omega_api', 'the omega_api rewrite is no longer first');
  });
});
