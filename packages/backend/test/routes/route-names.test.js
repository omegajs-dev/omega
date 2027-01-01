/**
 * Test: every route of omega is named by the one rule, docs/backend/routes.md § How a route
 * is named. A path names a thing in lowercase words with hyphens, and the method says what
 * happens to it: a thing there are many of is plural, and a verb stands last.
 *
 * The routes are read off the folders of the built backend, so one that is added tomorrow is
 * held to the rule the day it lands. A plural is told by its last letter alone.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const Settings = require('../../dist/omega/services/settings.js');
const { FRAMEWORK_SCHEMAS_DIR } = require('../../dist/omega/framework-dirs.js');

const ROUTES_DIR = path.join(__dirname, '../../dist/omega/routes');
const RULE = 'docs/backend/routes.md § How a route is named';

const METHODS = ['get', 'post', 'put', 'delete'];

// What there is one of, for the brand, for the caller or for a test run, and what has no plural
const ONE_OF = [
  'activity', 'brand', 'content', 'data-request', 'database', 'deletion', 'feedback', 'firestore', 'health', 'lab', 'portal',
  'roster', 'schema', 'subscription', 'token', 'trial-eligibility', 'usage', 'user', 'webhook',
];

// The actions, each with the one method it answers: a GET for one that only reads
const VERBS = {
  authenticate: 'get',
  authorize: 'get',
  cancel: 'post',
  'confirm-address': 'post',
  download: 'get',
  forward: 'post',
  'infer-contact': 'post',
  query: 'post',
  redirect: 'get',
  refresh: 'post',
  refund: 'post',
  'reset-account': 'post',
  restart: 'post',
  run: 'post',
  serve: 'get',
  sync: 'post',
  uncancel: 'post',
  validate: 'post',
  winback: 'post',
};

// The routes whose name is wrong and stays
const KEPT = {
  '/payments/intent': 'an open checkout calls it, and would fail at the pay button',
  '/payments/discount': 'an open checkout calls it too',
  '/payments/plan': 'an open account page calls it, and it moves money',
  '/payments/dispute-alert': 'the address is registered at Chargeblast by hand',
  '/admin/payment': 'a payment service outside calls it',
  '/handler/post': 'whether it stays at all is an open question',
  '/special/electron-client': 'whether it stays at all is an open question',
};

// The two that answer every method: the redirect to the website, and the echo of a test run
const EVERY_METHOD = ['/', '/test'];

/**
 * Every route below a folder: a folder that holds the file of a method, or an `index.js`.
 * @param {string} root - The folder
 * @returns {Array<{ address: string, methods: string[] }>} By address; `index` is among the methods where one file answers all
 */
function routesUnder(root) {
  return ['', ...fs.readdirSync(root, { recursive: true })]
    .filter((folder) => fs.statSync(path.join(root, folder)).isDirectory())
    .map((folder) => ({
      address: `/${folder.split(path.sep).join('/')}`,
      methods: [...METHODS, 'index'].filter((method) => fs.existsSync(path.join(root, folder, `${method}.js`))),
    }))
    .filter(({ methods }) => methods.length)
    .sort((a, b) => a.address.localeCompare(b.address));
}

/** What is wrong with the words of an address, or null. */
function faultOfName(address) {
  const last = address.split('/').at(-1);

  if (address === '/' || address in KEPT) return null;
  if (!/^(\/[a-z0-9]+(-[a-z0-9]+)*)+$/.test(address)) return 'a path is lowercase words with hyphens';
  if (ONE_OF.includes(last) || last === 'test' || last in VERBS || last.endsWith('s')) return null;

  return `"${last}" is no plural, no thing there is one of and no verb`;
}

/** What is wrong with the methods an address answers, or null. */
function faultOfMethods(address, methods) {
  const verb = VERBS[address.split('/').at(-1)];

  if (methods.includes('index')) return EVERY_METHOD.includes(address) ? null : 'one method does one thing, and its index.js answers every method';
  if (verb && methods.join() !== verb) return `an action answers ${verb.toUpperCase()} alone, and it answers ${methods.join(' and ').toUpperCase()}`;

  return null;
}

/** Each fault `judge` finds in the routes below a folder, as the line a developer reads. */
function faultsUnder(root, judge) {
  return routesUnder(root)
    .map(({ address, methods }) => [address, judge(address, methods)])
    .filter(([, fault]) => fault)
    .map(([address, fault]) => `${address}: ${fault} (${RULE})`);
}

describe('How a route is named', () => {
  test('each path is lowercase words, and ends on a plural, on a thing there is one of, or on a verb', () => {
    assert.deepStrictEqual(faultsUnder(ROUTES_DIR, faultOfName), []);
  });

  test('an action answers its one method, and no other route but the root and the test echo answers every method', () => {
    assert.deepStrictEqual(faultsUnder(ROUTES_DIR, faultOfMethods), []);
  });

  // The routes a company shares with its brands answer there, so one of omega's would hide behind them
  test('no route stands under /company', () => {
    const addresses = routesUnder(ROUTES_DIR).map(({ address }) => address);

    assert.deepStrictEqual(addresses.filter((address) => address.split('/')[1] === 'company'), []);
  });

  test('no route takes an action field but the unsubscribe of every mail', () => {
    const takesAction = routesUnder(FRAMEWORK_SCHEMAS_DIR)
      .flatMap(({ address, methods }) => methods.map((method) => [method, address]))
      .filter(([method, address]) => 'action' in Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: address.slice(1), request: { method } }))
      .map(([method, address]) => `${method.toUpperCase()} ${address}`);

    assert.deepStrictEqual(takesAction, ['POST /marketing/email-preferences']);
  });

  // One tree each: two names that differ by a capital are one folder on a Mac
  for (const [what, file, judge, line] of [
    ['a singular', 'thing/get.js', faultOfName, '/thing: "thing" is no plural, no thing there is one of and no verb'],
    ['a verb nobody knows', 'things/make/put.js', faultOfName, '/things/make: "make" is no plural, no thing there is one of and no verb'],
    ['a capital letter', 'Things/get.js', faultOfName, '/Things: a path is lowercase words with hyphens'],
    ['an action that is a PUT', 'things/sync/put.js', faultOfMethods, '/things/sync: an action answers POST alone, and it answers PUT'],
    ['a file that answers every method', 'things/index.js', faultOfMethods, '/things: one method does one thing, and its index.js answers every method'],
  ]) {
    test(`${what} is named, with the rule it breaks`, () => {
      const root = writeTree({ [file]: '', 'others/get.js': '' }, 'omega-route-names-');

      assert.deepStrictEqual(faultsUnder(root, judge), [`${line} (${RULE})`]);
    });
  }
});
