// The environment and backend-URL surface of main and preload: methods mixed
// into each `Omega` class (src/main.js, src/preload.js) with
// `Object.assign(Omega.prototype, ...)`, so they stay `omega.getEnvironment()`,
// `omega.getApiUrl()`, ... on the instance.

const { getEnvironment, isDevelopment, isProduction, isTesting, getVersion } = require('../utils/mode-helpers.js');
const { getFunctionsUrl, getApiUrl, getWebsiteUrl, getAuthUrl } = require('../utils/url-helpers.js');

module.exports = {
  // The environment surface: @omega.js/config's ONE implementation, reading the
  // OMEGA_ENVIRONMENT of `options.env` (default: the process's own), then this
  // instance's baked `config.environment`
  getEnvironment(options) {
    return getEnvironment.call(this, options);
  },

  isDevelopment(options) {
    return isDevelopment.call(this, options);
  },

  isProduction(options) {
    return isProduction.call(this, options);
  },

  isTesting(options) {
    return isTesting.call(this, options);
  },

  getVersion() {
    return getVersion();
  },

  // The backend URL helpers (utils/url-helpers.js): local in development and
  // testing, the brand's hosts in production. `environment` overrides the
  // running one, and `options.env` is the env object to read.
  getFunctionsUrl(environment, options) {
    return getFunctionsUrl(this, environment, options);
  },

  getApiUrl(environment, options) {
    return getApiUrl(this, environment, options);
  },

  getWebsiteUrl(environment, options) {
    return getWebsiteUrl(this, environment, options);
  },

  getAuthUrl(environment, returnUrl, options) {
    return getAuthUrl(this, environment, returnUrl, options);
  },
};
