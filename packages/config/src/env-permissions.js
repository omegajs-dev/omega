/**
 * What a key or a sign-in must be allowed to do, read off its env schema row (`permissions`):
 * the names, the scopes a Google sign-in asks for, the hint that names them where a key is
 * pasted, and the one line for a permission that is missing. The rows are the one list: a
 * permission is typed nowhere else.
 * A client that reads a refusal hands it to `refusedCall`, which finds the permission, words the
 * line and keeps it for the summary of the run.
 * The fields of a row: docs/shared/config.md § The env schema.
 */

// Loaded at the call: the rows build their hints with this file, so each requires the other
const rowOf = (name) => require('./env-schema.js').envSchemaEntry(name);

// The names `gh` takes a token under, in its own order: one that is set takes the place of its sign-in
const GH_TOKEN_NAMES = ['GH_TOKEN', 'GITHUB_TOKEN'];

// How a Cloudflare token starts: the account's own, or a person's. An older one has neither
const ACCOUNT_TOKEN = 'cfat_';
const PERSON_TOKEN = 'cfut_';

// What is missing in each run, by the env object its clients share, then by key and permission
const runs = new WeakMap();

/**
 * The names of a row's permissions, as the service's own page shows them.
 * @param {string} name - The row.
 * @returns {string[]} In the row's order; empty for a row with no list.
 */
function permissionNames(name) {
  const { permissions = [] } = rowOf(name);

  return permissions.map((permission) => permission.name);
}

/**
 * The service's own words for a permission: its `ids`, else its name.
 * @param {{ name: string, ids?: string[] }} permission - An entry of a row's list.
 * @returns {string[]}
 */
function permissionIds({ name, ids = [name] }) {
  return ids;
}

/**
 * The scopes the Google sign-in asks for.
 * @param {string} [service] - A service of `omega manage`; left out, every scope of the manager.
 * @returns {string[]} In the row's order; empty for a service that needs none.
 */
function googleScopes(service) {
  return rowOf('GOOGLE_SIGN_IN').permissions
    .filter(({ services }) => service === undefined || services.includes(service))
    .flatMap(({ ids }) => ids);
}

/**
 * The hint of a key a person makes by hand: how, then every permission it needs.
 * @param {string} how - What to make, such as `Create a token with`.
 * @param {Array<{ name: string }>} permissions - The row's list.
 * @returns {string}
 */
function permissionHint(how, permissions) {
  return `${how}: ${permissions.map(({ name }) => name).join(', ')}`;
}

/** The token that takes the place of `gh`'s sign-in, by the name it is set under. */
function tokenInPlace(key, env) {
  return key === GH_TOKEN_NAMES[0] ? GH_TOKEN_NAMES.find((name) => env[name]) : undefined;
}

/**
 * What a line calls the thing omega got in with: the key's name, or `The GitHub sign-in`.
 * @param {string} key - The row.
 * @param {object} [env] - The run's environment (default: process.env).
 * @param {string} [keyName] - The `.env` key a token stands under when the config names it, in place of the row's own.
 * @returns {string}
 */
function accessTitle(key, env = process.env, keyName = undefined) {
  const { signIn, service } = rowOf(key);

  return keyName || (signIn ? tokenInPlace(key, env) || `The ${service} sign-in` : key);
}

/** The page a pasted key's permission is added on: a token the account owns has its own. */
function pageOf({ name, url, accountPage }, env) {
  const token = env[name] || '';
  if (!accountPage || token.startsWith(PERSON_TOKEN)) return url;

  return token.startsWith(ACCOUNT_TOKEN) ? accountPage : `${url}, or at ${accountPage} for a token the account owns`;
}

/** How a missing permission is added: at a page, by a command, or by signing in again. */
function howToAdd(row, permission, env, keyName) {
  if (row.signIn && !keyName && !tokenInPlace(row.name, env)) {
    return row.signIn.add
      ? `Run \`${row.signIn.add.replace('<permission>', permission.name)}\``
      : 'Sign in again and tick every box: the next run in a terminal opens the page';
  }

  return `${row.renew ? 'Make a new token with it' : 'Add it'} at ${pageOf(row, env)}`;
}

/** The end of a line: the service's own words, on that one line. */
function wordsOf({ service }, said) {
  return said ? ` (${service} said: ${String(said).trim().replace(/\s+/g, ' ')})` : '';
}

/**
 * The permission a call needs, found by the call itself.
 * @param {string} key - The row.
 * @param {string} call - `<METHOD> <address> <body>`, or `gh`'s own words.
 * @returns {object|null} The first entry whose `on` matches, null when the list has none for it.
 */
function missingPermission(key, call) {
  return rowOf(key).permissions.find(({ on }) => on?.test(call)) || null;
}

/**
 * The permission a service calls by its own word.
 * @param {string} key - The row.
 * @param {string} id - The word, such as `admin:org` or a Google scope.
 * @returns {object|null} The entry, null when the list has none of that word.
 */
function permissionById(key, id) {
  return rowOf(key).permissions.find((permission) => permissionIds(permission).includes(id)) || null;
}

/**
 * The one line for a missing permission: which key, which permission, what does not work
 * without it and how to add it.
 * @param {string} key - The row.
 * @param {{ name: string, for: string }} permission - An entry of its list.
 * @param {object} [options]
 * @param {object} [options.env] - The run's environment, which says how omega got in (default: process.env).
 * @param {string} [options.said] - The service's own words, when it refused a call.
 * @param {string} [options.keyName] - As accessTitle takes it.
 * @returns {string} No part of a token is in it.
 */
function permissionLine(key, permission, { env = process.env, said, keyName } = {}) {
  const row = rowOf(key);

  return `${accessTitle(key, env, keyName)} is missing the permission "${permission.name}": without it omega cannot ${permission.for}. ${howToAdd(row, permission, env, keyName)}${wordsOf(row, said)}`;
}

/** Keep a missing permission for its run once, with what holds its line. */
function keep(key, permission, env, { keyName, ...entry }) {
  if (!runs.has(env)) runs.set(env, new Map());

  const kept = runs.get(env);
  const id = `${keyName || key} ${permission.name}`;
  if (!kept.has(id)) kept.set(id, { key, keyName, ...entry });
}

/**
 * The line for a permission a check found missing before any call was refused, kept for the run.
 * @param {string} key - The row.
 * @param {object} permission - An entry of its list.
 * @param {object} [options]
 * @param {object} [options.env] - The run's environment (default: process.env).
 * @returns {string} permissionLine's.
 */
function noteMissing(key, permission, { env = process.env } = {}) {
  const message = permissionLine(key, permission, { env });
  keep(key, permission, env, { holder: { message } });

  return message;
}

/**
 * Turn a call the service refused for a missing permission into the line that says so.
 * @param {Error} error - The client's own error, which stays the same object.
 * @param {object} refusal
 * @param {string} refusal.key - The row of the key or the sign-in.
 * @param {string} refusal.call - `<METHOD> <address> <body>`, or `gh`'s own words. The body is never printed.
 * @param {string} [refusal.id] - The service's own word for the permission, when its answer holds one.
 * @param {string} refusal.said - The service's own words.
 * @param {object} [refusal.env] - The run's environment, which the line is kept by (default: process.env).
 * @param {string} [refusal.keyName] - As accessTitle takes it.
 * @returns {Error} `refused` is `{ key, permission }`, its `permission` null for a call the list does not know.
 */
function refusedCall(error, { key, call, id, said, env = process.env, keyName }) {
  const permission = id ? permissionById(key, id) : missingPermission(key, call);

  if (permission) {
    error.message = permissionLine(key, permission, { env, said, keyName });
    // The error holds the line: a caller that hides a secret in its message hides it in the summary too.
    // An `optional` one is kept by the step that misses it, through noteMissing
    if (!permission.optional) keep(key, permission, env, { keyName, holder: error });
  } else {
    const [method, address] = call.split(' ');
    error.message = `${accessTitle(key, env, keyName)} was refused on ${method} ${address}, and omega's permission list has nothing for that call yet${wordsOf(rowOf(key), said)}`;
  }

  return Object.assign(error, { refused: { key, permission } });
}

/**
 * The permissions a run found missing.
 * @param {object} [env] - The run's environment (default: process.env).
 * @returns {string[]} One line each, however many calls one of them stopped.
 */
function missingPermissions(env = process.env) {
  return [...(runs.get(env)?.values() || [])].map(({ holder }) => holder.message);
}

/**
 * The whole list of each key and sign-in a run found a permission missing on, since a service
 * may name one at a time. A key the config names does one job alone, so the row's list is not its.
 * @param {object} [env] - The run's environment (default: process.env).
 * @returns {string[]} `<KEY> needs in all: <names>`
 */
function neededPermissions(env = process.env) {
  const keys = new Set([...(runs.get(env)?.values() || [])].filter(({ keyName }) => !keyName).map(({ key }) => key));

  return [...keys].map((key) => `${accessTitle(key, env)} needs in all: ${permissionNames(key).join(', ')}`);
}

/**
 * Whether Cloudflare refused a call for a permission the token lacks: its code `10000`, or a 403
 * with no code of its own. A limit of the plan has another code, and a token Cloudflare does not
 * know is no missing permission.
 * @param {number} status - The HTTP status.
 * @param {Array<{ code?: number, message?: string }>} [errors] - The answer's `errors`.
 * @returns {string|null} What Cloudflare said, null for any other answer.
 */
function cloudflareRefusal(status, errors) {
  const all = errors || [];
  const plain = status === 403 && all.every(({ code }) => !code || code === 9109);
  const refused = plain || all.some(({ code }) => code === 10000);
  if (!refused || all.some(({ message }) => /^invalid access token$/i.test(message))) return null;

  return all.map(({ message }) => message).filter(Boolean).join('; ') || `HTTP ${status}`;
}

/**
 * Whether Google refused a call because the API it goes to is off in the project, or is still
 * being turned on, which is no missing permission either.
 * @param {Array<{ reason?: string }>|null} [details] - The refusal's `details`.
 * @returns {boolean}
 */
function googleApiIsOff(details) {
  return (details || []).some(({ reason }) => reason === 'SERVICE_DISABLED');
}

module.exports = {
  permissionNames,
  permissionIds,
  googleScopes,
  permissionHint,
  accessTitle,
  permissionById,
  permissionLine,
  noteMissing,
  refusedCall,
  missingPermissions,
  neededPermissions,
  cloudflareRefusal,
  googleApiIsOff,
};
