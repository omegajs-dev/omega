/**
 * The lane the connections routes run in when a case calls them directly: a real
 * instance (_own-omega.js) whose directory holds the case's own provider files, whose
 * grant steps are overrides that never reach a provider, a Firestore of the case's own
 * on the emulator (_own-firestore.js), and a real ctx whose every answer is kept.
 * `_`-prefixed: a helper, never a suite.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { mkTmp } = require('@omega.js/backend/test');
const { ownFirestore } = require('./_own-firestore.js');
const { ownOmega, ownContext } = require('./_own-omega.js');
const { recordingResponse } = require('./_route-harness.js');
const { person } = require('./_signup-lane.js');

// What every lane runs on: a named brand with no connection switched off or capped
const CONFIG = { brand: { name: 'Test Brand' }, connections: {} };

/**
 * A real instance whose directory holds `connections/<name>.js` for each provider source.
 * @param {Object<string, string>} providers - Each provider file's source, by name
 * @param {object} [options] - ownOmega's, the directory apart
 * @returns {object} The instance
 */
function brandOmega(providers, { config, ...options } = {}) {
  const cwd = mkTmp('omega-connections-');

  for (const [name, source] of Object.entries(providers)) {
    jetpack.write(path.join(cwd, 'connections', `${name}.js`), source);
  }

  return ownOmega({ ...options, cwd, config: { ...CONFIG, ...config } });
}

/**
 * A request of its own on `omega`: a real ctx, with each thing the route answered
 * kept as the route said it, before respond() puts it on the wire.
 * @param {object} omega - The instance
 * @returns {{ ctx: object, redirects: string[], logs: string[], answered: function(): object }}
 */
function laneRequest(omega) {
  const redirects = [];
  const answers = [];
  const res = { ...recordingResponse(), redirect: (url) => redirects.push(url) };
  const { ctx, logs } = ownContext(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, { functionName: 'connections' });
  const respond = ctx.respond;

  // A ctx for somebody else answers here too, in its own name
  ctx.respond = function (message, options) {
    answers.push({ message, options: { ...options } });
    return respond.call(this, message, options);
  };

  return { ctx, redirects, logs, answered: () => answers.at(-1) || {} };
}

/**
 * @param {object} options
 * @param {Object<string, string>} options.providers - Each provider file's source, by name
 * @param {Object<string, object>} [options.docs] - The documents the lane starts with, by path
 * @param {object} [options.config] - Config keys over the lane's own
 * @param {string[]} [options.people] - The uids that have an account, as everybody who connects has
 * @returns {Promise<object>} The own Firestore's `admin`, `read`, `all` and `changed`, the `omega` and `ctx` a
 *   route takes, the `redirects` and `logs` it made, and `answered()`, the last thing it answered
 */
async function connectionsLane({ providers, docs = {}, config, people = [] }) {
  const own = await ownFirestore({ docs, authUsers: people.map((uid) => person(uid)) });
  const omega = brandOmega(providers, { admin: own.admin, config });

  return { ...own, omega, ...laneRequest(omega) };
}

module.exports = { connectionsLane, brandOmega, laneRequest };
