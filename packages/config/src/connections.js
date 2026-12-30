/**
 * The providers a user may connect an account of (`connections.<name>`): which ones a config
 * turns on, and the `.env` keys each was registered with. The backend's connection routes and
 * the step that deletes old keys at GitHub both ask here.
 */

const { onUnlessOff } = require('./env-when.js');

/**
 * The key pair of one provider: its name in capitals, each dash an underscore.
 * @param {string} provider - The name of its entry, such as `google`.
 * @returns {{ clientId: string, clientSecret: string }} `.env` names. A public client has no secret.
 */
function connectionEnvKeys(provider) {
  const name = provider.toUpperCase().replace(/-/g, '_');

  return { clientId: `CONNECTIONS_${name}_CLIENT_ID`, clientSecret: `CONNECTIONS_${name}_CLIENT_SECRET` };
}

/**
 * Whether a config leaves a provider on. A `null` takes it out, as a `false` does; a missing
 * entry leaves a brand's own provider on, since the schema names each packaged one.
 * @param {object} config - The backend's resolved config.
 * @param {string} provider - The name of its entry.
 * @returns {boolean}
 */
function isConnectionOn(config, provider) {
  const { connections } = config;
  const cleared = connections === null || connections?.[provider] === null;

  return !cleared && onUnlessOff(`connections.${provider}.enabled`)(config);
}

module.exports = { connectionEnvKeys, isConnectionOn };
