/**
 * Provider modules: where they are found, whether they can run a grant, whether
 * the brand has turned them off, how many accounts of one a user may link, and
 * the credentials the brand registered them with.
 *
 * One concern, one file: nothing here knows what a grant step does, what the
 * state cipher is, or which user the route is acting on.
 */

const path = require('path');
const { levelFile } = require('@omega.js/config');
const { onUnlessOff } = require('@omega.js/config/env-when');
// Aliased: this file exports its OWN loadProvider (the connection lookup below)
const loadProviderModule = require('../../../libraries/load-provider.js');
const providerPath = loadProviderModule.providerPath;
const { loadHandler } = require('../../../libraries/load-handler.js');
const env = require('../../../libraries/env.js');

const PROVIDERS_DIR = path.join(__dirname, 'providers');

// A brand's own providers, staged with the rest of its src/: a file with a packaged
// provider's name replaces it.
const BRAND_PROVIDERS_DIR = 'connections';

/**
 * A provider module that cannot run its grant is a PROGRAMMER error, not a
 * caller's typo, so it throws. The message names the FILE, never its path: the request
 * that trips it is a signed-in user's, and where a brand's code is deployed is not
 * theirs to read.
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
  let file;

  try {
    file = path.basename(providerPath(PROVIDERS_DIR, providerName));
  } catch (e) {
    // An invalid name can never name a file: it is an unknown provider, and
    // the confined loader is what decided that (never a second copy of the rule)
    return null;
  }

  // No brand root: this runs inside the deployed function, where no company folder exists
  const targetRoot = omega?.cwd ? path.join(omega.cwd, BRAND_PROVIDERS_DIR) : null;
  const found = levelFile(file, { targetRoot, frameworkRoot: PROVIDERS_DIR });

  if (!found) {
    return null;
  }

  // The package's own providers stay CommonJS
  const provider = found.level === 'framework'
    ? loadProviderModule(PROVIDERS_DIR, providerName)
    : loadBrandProvider(found.path);

  return assertProviderShape(provider, found.path);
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
 * key convention: the provider name uppercased, dashes as underscores.
 *
 * A public client has no secret, and an unset key resolves to nothing rather than an empty string the grant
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
 * The 400 `authorize`, `tokenize` and `refresh` answer when the resolved config
 * turns the provider off: `connections.<name>` is false or null, its `enabled` is
 * false, or the whole `connections` section is null.
 * `status` and `delete` never ask: a user can still see and remove a connection
 * to a provider the brand later turned off.
 *
 * @param {string} providerName - The provider key
 * @param {object} omega - The Omega instance (its resolved `config`)
 * @returns {object|null} The error, or null when the provider is enabled
 */
function disabledProviderError(providerName, omega) {
  // A null takes the provider out, as it does on the account page. Only a missing entry leaves a brand's own provider on
  const { connections } = omega.config;
  const cleared = connections === null || connections?.[providerName] === null;

  if (!cleared && onUnlessOff(`connections.${providerName}.enabled`)(omega.config)) {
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
 * The ONE line a provider's identity step may log. Never log the token response or the
 * identity: they hold live third-party credentials and the user's PII, and anyone with a
 * log-viewer role reads Cloud Logging.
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
