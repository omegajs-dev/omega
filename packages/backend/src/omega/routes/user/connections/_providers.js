/**
 * Provider modules: where they are found, whether they can run a grant, whether
 * the brand has turned them off, how many accounts of one a user may link, and
 * the credentials the brand registered them with.
 *
 * One concern, one file: nothing here knows what a grant step does, what the
 * state cipher is, or which user the route is acting on.
 */

const path = require('path');
const jetpack = require('fs-jetpack');
// Aliased: this file exports its OWN loadProvider (the connection lookup below)
const loadProviderModule = require('../../../libraries/load-provider.js');
const providerPath = loadProviderModule.providerPath;
const { loadHandler } = require('../../../libraries/load-handler.js');
const env = require('../../../libraries/env.js');

const PROVIDERS_DIR = path.join(__dirname, 'providers');

// A brand's own providers, staged with the rest of its src/
// ([#771](https://github.com/Omega-JS-Stack/omega/issues/771)): the same
// `${omega.cwd}/<dir>/<name>.js` convention `src/routes/` and the event
// handlers already use, and it is searched FIRST — a brand may replace a
// packaged provider by shipping a file with its name.
const BRAND_PROVIDERS_DIR = 'connections';

/**
 * The directories a provider name is looked up in, in order: the brand's own
 * staged `connections/` dir, then the package's.
 *
 * @param {object|null} omega - The Omega instance (its `cwd` is the staged consumer dir)
 * @returns {string[]} Absolute directory paths, brand first
 */
function providerDirs(omega) {
  const dirs = [];

  if (omega && omega.cwd) {
    dirs.push(path.join(omega.cwd, BRAND_PROVIDERS_DIR));
  }

  dirs.push(PROVIDERS_DIR);

  return dirs;
}

/**
 * A provider module that cannot run its grant is a PROGRAMMER error, not a
 * caller's typo: it throws here, naming the file and the field, instead of
 * failing at the redirect or the token exchange with the provider's own
 * opaque message ([#771](https://github.com/Omega-JS-Stack/omega/issues/771)).
 *
 * The three requirements are the three things the lane cannot invent
 * ([#793](https://github.com/Omega-JS-Stack/omega/issues/793)): where the user
 * is sent, how the code becomes a token, and who the token belongs to. Every
 * other step has a default.
 *
 * The message names the FILE, never the path it was found at: the request that
 * tripped it belongs to a signed-in user, and where a brand's code is deployed
 * is not theirs to read. The file name is what a developer needs anyway.
 *
 * @param {*} provider - The required module
 * @param {string} filePath - The file it came from
 * @returns {object} The same module
 * @throws {Error} When the module cannot answer an authorize, an exchange or an identity
 */
function assertProviderShape(provider, filePath) {
  const file = path.basename(filePath);

  if (!provider || typeof provider !== 'object') {
    throw new Error(`Connection provider ${file} must export an object (the module shape: provider, name, urls, scope, identity)`);
  }

  if (!provider.urls?.authorize && typeof provider.authorize !== 'function') {
    throw new Error(`Connection provider ${file} declares no urls.authorize and no authorize() — one of the two has to say where the user is sent`);
  }

  if (!provider.urls?.token && typeof provider.exchange !== 'function') {
    throw new Error(`Connection provider ${file} declares no urls.token and no exchange() — one of the two has to say how the code becomes a token`);
  }

  if (typeof provider.identity !== 'function') {
    throw new Error(`Connection provider ${file} declares no identity() — the lane cannot know whose account a token belongs to`);
  }

  if (provider.pkce && provider.pkce !== 'S256') {
    throw new Error(`Connection provider ${file} declares pkce: '${provider.pkce}' — S256 is the only challenge method the lane mints`);
  }

  return provider;
}

/**
 * Resolve a provider module by name: the brand's own file wins, the package's
 * answers otherwise, and a name nothing answers is null (the caller's 400).
 *
 * @param {string} providerName - The provider key ('google', 'twitch', …)
 * @param {object|null} omega - The Omega instance
 * @returns {object|null} The provider module, or null when no file exists
 * @throws {Error} When a file exists but exports a malformed shape, or a brand's
 *   file is not an ES module whose default export is an object
 */
function resolveProvider(providerName, omega) {
  for (const dir of providerDirs(omega)) {
    let file;

    try {
      file = providerPath(dir, providerName);
    } catch (e) {
      // An invalid name can never name a file: it is an unknown provider, and
      // the confined loader is what decided that (never a second copy of the rule)
      return null;
    }

    if (jetpack.exists(file) !== 'file') {
      continue;
    }

    // The package's own providers stay CommonJS
    const provider = dir === PROVIDERS_DIR
      ? loadProviderModule(dir, providerName)
      : loadBrandProvider(file);

    return assertProviderShape(provider, file);
  }

  return null;
}

/**
 * A brand's own provider: an ES module whose default export is the object, read
 * by the one loader. Its refusal names the file, never the path it is deployed
 * at, as assertProviderShape's messages do.
 *
 * @param {string} file - Absolute path of the brand's provider file
 * @returns {object} The default export
 * @throws {Error} The loader's refusal or load error, the path cut to the file name
 */
function loadBrandProvider(file) {
  try {
    return loadHandler(file, 'object');
  } catch (e) {
    throw new Error(e.message.replaceAll(file, path.basename(file)), { cause: e });
  }
}

/**
 * The credential pair a provider was registered with — the ONE home of the env
 * key convention ([#793](https://github.com/Omega-JS-Stack/omega/issues/793)):
 * the provider name uppercased, dashes as underscores.
 *
 * A public client has no secret ([#785](https://github.com/Omega-JS-Stack/omega/issues/785)),
 * and an unset key resolves to nothing rather than an empty string the grant
 * would send.
 *
 * @param {string} providerName - The provider key
 * @returns {{ clientId: string|undefined, clientSecret: string|undefined }}
 */
function providerCredentials(providerName) {
  const providerEnvKey = providerName.toUpperCase().replace(/-/g, '_');

  return {
    clientId: env.get(`CONNECTIONS_${providerEnvKey}_CLIENT_ID`),
    clientSecret: env.get(`CONNECTIONS_${providerEnvKey}_CLIENT_SECRET`),
  };
}

/**
 * Load a provider and its credentials, or the 400 an unknown name answers.
 *
 * @param {string} providerName - The provider key
 * @param {object|null} omega - The Omega instance
 * @returns {object} `{ connectionProvider, clientId, clientSecret }` or `{ error }`
 */
function loadProvider(providerName, omega) {
  const connectionProvider = resolveProvider(providerName, omega);

  if (!connectionProvider) {
    return { error: { message: `Unknown connection provider: ${providerName}`, code: 400 } };
  }

  return { connectionProvider, ...providerCredentials(providerName) };
}

/**
 * The 400 `authorize`, `tokenize` and `refresh` answer when the resolved
 * `connections.<name>.enabled` is exactly false, the schema's rule. `status` and
 * `delete` never ask: a user can still see and remove a connection to a
 * provider the brand later turned off.
 *
 * @param {string} providerName - The provider key
 * @param {object} omega - The Omega instance (its resolved `config`)
 * @returns {object|null} The error, or null when the provider is enabled
 */
function disabledProviderError(providerName, omega) {
  if (omega.config.connections?.[providerName]?.enabled !== false) {
    return null;
  }

  return {
    message: `Connection provider ${providerName} is not enabled: set connections.${providerName}.enabled to true in the brand config.`,
    code: 400,
  };
}

/**
 * The 400 `tokenize` answers when the user already holds `max` accounts of the
 * provider and the identity is a NEW one. The same identity reconnecting
 * replaces its own record, so it is never counted against the limit.
 *
 * @param {string} providerName - The provider key
 * @param {object} omega - The Omega instance (its resolved `config`)
 * @param {object} records - The user's stored records of this provider, by identity id
 * @param {string} identityId - The identity the grant belongs to
 * @returns {object|null} The error, or null when the account may be stored
 */
function connectionLimitError(providerName, omega, records, identityId) {
  // 1 is the schema's default, which a brand's own provider reads when its
  // entry names no `max`
  const max = omega.config.connections?.[providerName]?.max ?? 1;

  if (Object.hasOwn(records, identityId) || Object.keys(records).length < max) {
    return null;
  }

  return {
    message: `Connection limit reached for ${providerName}: connections.${providerName}.max is ${max}.`,
    code: 400,
  };
}

/**
 * The ONE line a provider's identity step may log
 * ([#641](https://github.com/Omega-JS-Stack/omega/issues/641)).
 *
 * Every provider used to hand `ctx.log` the token exchange RESPONSE, which
 * carries the access token, the refresh token and (Google) the id token — so a
 * brand's Cloud Logging held live third-party credentials for the whole
 * retention window, readable by anyone with a log-viewer role. The decoded
 * profile and the provider's identity response went the same way, and those are
 * the user's PII.
 *
 * What a log needs is WHICH provider, WHOSE account, and whether the exchange
 * came back with a token. Nothing on this line is a credential or a person, and
 * one home for the format keeps the providers from drifting apart.
 *
 * @param {object} ctx - The route context (the log sink)
 * @param {object} options
 * @param {string} options.provider - The provider key ('google', 'discord', …)
 * @param {string|null} [options.uid] - The account the identity is being linked to
 * @param {object} [options.token] - The token exchange response — READ for whether
 *   it succeeded, never logged
 */
function logIdentityCheck(ctx, { provider, uid, token }) {
  ctx.log(`identity(): provider=${provider}, uid=${uid || 'null'}, tokenExchange=${token?.access_token ? 'succeeded' : 'failed'}`);
}

module.exports = {
  assertProviderShape,
  resolveProvider,
  loadProvider,
  disabledProviderError,
  connectionLimitError,
  logIdentityCheck,
};
