/**
 * Whole requests to a backend of the case's own, each with every line it wrote: the
 * pipeline's, the route's and those of each library it reached. The instance is booted in
 * full and served on a local server, over a Firestore of the case's own on the emulator.
 * The one stand-in is the two mailing services, which are clouds.
 * `_`-prefixed: a helper, never a suite.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { captureConsole, mkTmp } = require('@omega.js/backend/test');
// The process's ONE instance: each mailing provider reads the brand's config off it
const instance = require('../../dist/omega/index.js');
const { bootFull } = require('./_boot-omega.js');
const { serveOnce } = require('./_handler-cases.js');
const { ownFirestore } = require('./_own-firestore.js');
const { render } = require('./_own-omega.js');

// Taken at load: a case may stand in for the global one before it asks for mailingServices
const realFetch = globalThis.fetch;

// The levels a normal run prints. `debug` is the one it drops
const NORMAL_LEVELS = ['log', 'info', 'warn', 'error'];

// The front of a line: omega's tag, the id of the request, whom it names, and a job's own prefix
const FRONT = /^(?:\[[\d:]+\] )?\[@omega\.js\/backend:[^\]]+\] ([^\s:]+)(?: uid=([^\s:]+))?(?: [^:]+)?:/;

// An admin a case may put in its Firestore: `key` signs a request in as them, and `named` finds
// both their address and their name
const ADMIN = {
  key: 'key-of-the-admin',
  named: ['philippa', 'oakhurst'],
  docs: {
    'users/admin-1': {
      auth: { uid: 'admin-1', email: 'philippa.oakhurst@omegajs-test.dev' },
      personal: { name: { first: 'Philippa', last: 'Oakhurst' } },
      roles: { admin: true },
      api: { clientId: 'client-of-the-admin', privateKey: 'key-of-the-admin' },
    },
  },
};

/** What each mailing service answers: Beehiiv holds everybody, and so does SendGrid, by address. */
const MAILING_SERVICES = {
  'api.beehiiv.com': ({ email }) => ({ data: { id: 'sub_1', status: 'active', email } }),
  'api.sendgrid.com': ({ emails = [] }) => ({
    job_id: 'job_1',
    custom_fields: [],
    result: Object.fromEntries(emails.map((email) => [email, { contact: { id: 'contact_1', email } }])),
  }),
};

/**
 * Stand both mailing services in for the rest of the case. A request to this machine goes
 * out for real, and any other to the `fetch` that stood before, such as modelServer()'s.
 * @param {object} t - The case
 * @param {Object<string, function(object, string): object|Response>} [answers] - What each host answers,
 *   given the request's body and path: a body, or a whole Response for one that refuses
 */
function mailingServices(t, answers = MAILING_SERVICES) {
  const before = globalThis.fetch;

  globalThis.fetch = async (address, init = {}) => {
    const { hostname, pathname } = new URL(address);
    const answer = answers[hostname];

    if (['127.0.0.1', 'localhost'].includes(hostname)) return realFetch(address, init);
    if (!answer) return before(address, init);

    const answered = answer(init.body ? JSON.parse(init.body) : {}, pathname);

    return answered instanceof Response ? answered : Response.json(answered);
  };
  // By hand, since Node puts a method a case mocks twice back to its first mock
  t.after(() => { globalThis.fetch = before; });
}

/**
 * Keep every line the process writes from here to the case's end, its objects whole.
 * @param {object} t - The case
 * @returns {function(): { lines: string[], debug: string[] }} What was written so far: `lines` as a
 *   normal run prints them, and `debug`, what OMEGA_DEBUG adds
 */
function recordLines(t) {
  const calls = captureConsole(t, [...NORMAL_LEVELS, 'debug'], { raw: true });
  const written = (level) => calls[level].map((args) => args.map(render).join(' '));

  return () => ({ lines: NORMAL_LEVELS.flatMap(written), debug: written('debug') });
}

/**
 * A backend of the case's own: a testing one, which captures what it mails, with its debug
 * lines off, unless `env` says otherwise.
 * @param {object} t - The case
 * @param {object} [options]
 * @param {Object<string, object>} [options.docs] - The documents it starts with, by path
 * @param {object} [options.config] - Top-level config keys, each replacing the fixture's whole
 * @param {Object<string, string>} [options.env] - Vars set on its own env
 * @returns {Promise<object>} ownFirestore's answer, `omega`, and `ask({ path, method, body, headers, key })`: one
 *   request, signed in by the account's API key when `key` names one, as `{ status, text, code, lines, debug }`, `code` the
 *   one a route gives a refusal for a page to branch on, undefined for an answer without
 */
async function ownBackend(t, { docs, config = {}, env = {} } = {}) {
  const own = await ownFirestore({ docs });
  const omega = bootFull(t);
  const runConfig = instance.config;

  omega.firebase.admin = own.admin;
  // A captured mail is written beside the functions folder
  omega.cwd = path.join(mkTmp('omega-request-lines-'), 'dist');
  Object.assign(omega.config, config);
  delete omega.options.env.OMEGA_DEBUG;
  delete omega.options.env.TEST_EXTENDED_MODE;
  Object.assign(omega.options.env, env);

  // The one instance has no copy per case, so the run's config goes back on it
  instance.config = omega.config;
  t.after(() => { instance.config = runConfig; });

  return {
    ...own,
    omega,
    async ask({ key, headers, ...request }) {
      const written = recordLines(t);
      let response;
      const { status, text } = await serveOnce((req, res) => {
        response = res;
        return omega.functions.omega_api(req, res);
      }, {
        ...request,
        headers: { 'x-forwarded-for': '203.0.113.9', ...(key && { authorization: `Bearer ${key}` }), ...headers },
      });
      // Not every answer has the header: one the function itself refuses has none
      const { additional } = JSON.parse(response.getHeader('omega-properties') ?? '{}');

      return { status, text, code: additional?.code, ...written() };
    },
  };
}

/**
 * What the front of each line says, in the lines' order: which request it is of, and whom it names.
 * @param {string[]} lines - Lines a ctx wrote; one with no front fails the case
 * @returns {Array<{ id: string, uid: string|undefined }>} `uid` is undefined where the front names nobody
 */
function frontsOf(lines) {
  return lines.map((line) => {
    const front = line.match(FRONT);

    assert.ok(front, `the line opens with omega's tag and the id of its request: ${line}`);

    return { id: front[1], uid: front[2] };
  });
}

/** That no line holds one of `words`, however it is spelled. */
function assertNoneHolds(lines, words) {
  const holding = lines.filter((line) => words.some((word) => line.toLowerCase().includes(word.toLowerCase())));

  assert.deepStrictEqual(holding, [], `no line holds ${words.join(', ')}`);
}

/** That one line of the route holds each of `words`. The pipeline's own print what was sent, so they do not count. */
function assertOneHolds(lines, words) {
  const own = lines.filter((line) => !line.includes('Middleware.'));

  assert.ok(own.some((line) => words.every((word) => line.includes(word))), `a line of the route holds ${words.join(' and ')}: ${own.join('\n')}`);
}

/** That the pipeline's own line of the request holds each of `words`. */
function assertRequestLineHolds(lines, words) {
  const line = lines.find((entry) => entry.includes('Middleware.process(): Request')) || '(no request line)';

  assert.deepStrictEqual(words.filter((word) => !line.includes(word)), [], `the request's line holds ${words.join(', ')}: ${line}`);
}

module.exports = { ADMIN, mailingServices, recordLines, ownBackend, frontsOf, assertNoneHolds, assertOneHolds, assertRequestLineHolds };
