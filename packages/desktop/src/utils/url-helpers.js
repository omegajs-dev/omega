// Backend URL helpers: plain functions the process `Omega` classes (main /
// renderer / preload) call, each passing itself as `context`, and that resolve
// LOCAL urls in development AND testing through the context's getEnvironment()
// (src/utils/mode-helpers.js). An explicit `environment` arg is an override,
// used mainly by tests. Every local answer comes from the client chain below.
// `options.env` on each is the env object to read (default: the process's own,
// resolved in the chain, since a renderer has no `process`).

// The local port chain and the local URLs on it (env, then the baked
// `dev.ports`, then a loud miss) are @omega.js/client's, the one home.
const chain = require('@omega.js/client/modules/dev-ports.js');
// The API address (api.<brand host>, or the functions address on a default
// Pages host) and the functions region are @omega.js/config's, the one home.
const { FUNCTIONS_REGION, apiAddress } = require('@omega.js/config/api-address');

// The step that writes the resolved dev map into this surface's artifact, named
// in every missing-fact error below (#834).
const DEV_FACT_WRITER = "@omega.js/desktop's bundle task, from the live stack's ports file plus the OMEGA_*_PORT env channel";

// The map this context's build baked; a production build bakes none.
function bakedPorts(context) {
  return context?.config?.dev?.ports;
}

// One local port by name (`hosting`, `auth`, ...), or null.
function localPort(context, name, options) {
  return chain.localPort(bakedPorts(context), name, options);
}

// The same read, REQUIRED, naming this surface's writer on a miss.
function requiredPort(context, name, options) {
  return chain.requiredPort(bakedPorts(context), name, DEV_FACT_WRITER, options);
}

/**
 * The Cloud Functions base: the local emulator in development and testing, the
 * project's cloudfunctions.net host in production.
 * @param {object} context - the instance asking (its `config` and `getEnvironment()`).
 * @param {string} [environment] - an override of the running environment.
 * @param {object} [options] - `env`, the env object to read.
 * @returns {string} the functions base URL.
 */
function getFunctionsUrl(context, environment, options) {
  const running = environment || context.getEnvironment(options);
  const projectId = context.config?.cloud?.config?.projectId;

  if (!projectId) {
    throw new Error('cloud.config.projectId not set in config/omega.json5');
  }

  // Local for development OR testing; production otherwise. The port rides the
  // same chain getApiUrl() walks: the OMEGA_*_PORT env channel (N7), then the
  // baked map, then a loud miss.
  if (running === 'development' || running === 'testing') {
    return chain.localFunctionsUrl(bakedPorts(context), projectId, DEV_FACT_WRITER, options);
  }

  return `https://${FUNCTIONS_REGION}-${projectId}.cloudfunctions.net`;
}

/**
 * The API base: the local stack in development and testing, the brand's
 * `apiAddress` in production (api.<host>, or the functions url on a Pages host).
 * @param {object} context - the instance asking (its `config` and `getEnvironment()`).
 * @param {string} [environment] - an override of the running environment.
 * @param {object} [options] - `env`, the env object to read.
 * @returns {string} the API base URL.
 */
function getApiUrl(context, environment, options) {
  const running = environment || context.getEnvironment(options);

  // Local for development OR testing; production otherwise. The client chain
  // answers the mkcert proxy on localhost, else the hosting emulator on 127.0.0.1.
  if (running === 'development' || running === 'testing') {
    return chain.localApiUrl(bakedPorts(context), DEV_FACT_WRITER, options);
  }

  // Prod: api.<brand host>, or the functions address on a default Pages host.
  // Mirrors @omega.js/client.getApiUrl. Never derive from authDomain: it is an
  // auth concern (the brand host, with /__/auth/* self-hosted at build time)
  // and must stay free to change independently.
  const brandUrl = context.config?.brand?.url;
  if (!brandUrl) {
    throw new Error('brand.url not set in config/omega.json5');
  }

  const address = apiAddress(brandUrl, context.config?.cloud?.config?.projectId);
  if (!address) {
    throw new Error('cloud.config.projectId not set in config/omega.json5: a default Pages brand.url has no API address without it');
  }
  return address;
}

/**
 * The auth emulator's origin, for a testing run's `connectAuthEmulator`.
 * @param {object} context - the instance asking (its baked `config`).
 * @param {object} [options] - `env`, the env object to read.
 * @returns {string} the auth emulator URL.
 */
function getAuthEmulatorUrl(context, options) {
  return chain.localAuthEmulatorUrl(bakedPorts(context), DEV_FACT_WRITER, options);
}

/**
 * The brand website's URL, for every link out to it, so a dev run never opens the real
 * domain. Dev: the origin the live website published, else a port over https, because
 * `omega dev` fronts its public port with the mkcert proxy. There is deliberately no
 * default origin: a wrong one fails as a silent connection refusal.
 *
 * @param {object} context - the instance asking (its `config` and `getEnvironment()`).
 * @param {string} [environment] - an override of the running environment.
 * @param {object} [options] - `env`, the env object to read.
 * @returns {string} the website origin (dev) or brand.url (production).
 */
function getWebsiteUrl(context, environment, options) {
  const running = environment || context.getEnvironment(options);

  // Local for development OR testing; production otherwise.
  if (running === 'development' || running === 'testing') {
    const origin = context.config?.dev?.origin;
    if (origin) {
      return origin;
    }

    return `https://localhost:${requiredPort(context, 'website', options)}`;
  }

  const url = context.config?.brand?.url;
  if (!url) {
    throw new Error('brand.url not set in config/omega.json5');
  }
  return url;
}

/**
 * The sign-in URL that round-trips an auth token back to the app: the website's /signin,
 * chained through its /token page, which mints a custom token and redirects to the final
 * hop with `?authToken=`. lib/auth-flow.js overrides that hop in dev, where the custom
 * scheme isn't OS-registered.
 *
 * @param {object} context - the instance asking (its `config` and `getEnvironment()`).
 * @param {string} [environment] - an override of the running environment.
 * @param {string} [returnUrl] - the final hop, `<brand.id>://auth/token` by default.
 * @param {object} [options] - `env`, the env object to read.
 * @returns {string} the sign-in URL.
 */
function getAuthUrl(context, environment, returnUrl, options) {
  const site = getWebsiteUrl(context, environment, options);
  const brandId = context.config?.brand?.id;
  if (!brandId) {
    throw new Error('brand.id not set in config/omega.json5');
  }

  const tokenUrl = new URL('/token', site);
  tokenUrl.searchParams.set('returnUrl', returnUrl || `${brandId}://auth/token`);

  const signinUrl = new URL('/signin', site);
  signinUrl.searchParams.set('returnUrl', tokenUrl.toString());
  return signinUrl.toString();
}

module.exports = {
  localPort,
  requiredPort,
  getFunctionsUrl,
  getApiUrl,
  getAuthEmulatorUrl,
  getWebsiteUrl,
  getAuthUrl,
};
