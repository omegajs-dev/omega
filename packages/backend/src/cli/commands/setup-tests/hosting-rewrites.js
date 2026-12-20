const BaseTest = require('./base-test');
const { writeJson } = require('@omega.js/devkit/write-json');
const _ = require('lodash');

// The expected source pattern for omega_api hosting rewrite
// Includes /omega/* routes and the root-level MCP OAuth paths that Claude Chat
// sends directly (e.g. /authorize, /token, /.well-known/*)
const OMEGA_API_SOURCE = '{/omega,/omega/**,/mcp,/mcp/**,/.well-known/oauth-protected-resource,/.well-known/oauth-authorization-server,/authorize,/token,/register}';
const OMEGA_API_REWRITE = { source: OMEGA_API_SOURCE, function: 'omega_api' };

/**
 * Whether a hosting site carries today's omega_api rewrite first, and only once.
 * @param {object} [site] - One hosting object of firebase.json.
 * @returns {boolean}
 */
function servesOmegaApi(site) {
  const rewrites = site?.rewrites || [];
  const firstRewrite = rewrites[0];
  const firstIsCorrect = firstRewrite?.source === OMEGA_API_SOURCE && firstRewrite?.function === 'omega_api';

  return firstIsCorrect && rewrites.filter(r => r.function === 'omega_api').length === 1;
}

/**
 * The backend's hosting carries the omega_api rewrite. One hosting object is
 * healed; a list of sites is the brand's own, right when one site carries it.
 */
class HostingRewritesTest extends BaseTest {
  getName() {
    return 'hosting rewrites have omega_api';
  }

  async run() {
    const hosting = this.self.firebaseJSON?.hosting;

    if (Array.isArray(hosting) && !hosting.some(servesOmegaApi)) {
      return new Error(`firebase.json names ${hosting.length} hosting sites and none carries the omega_api rewrite first and once. A list of hosting sites is never rewritten for you: put ${JSON.stringify(OMEGA_API_REWRITE)} first in "rewrites" on the backend's site by hand, with no other omega_api rewrite there.`);
    }

    return Array.isArray(hosting) || servesOmegaApi(hosting);
  }

  // Reached only past run()'s stop: hosting is one object, or absent
  async fix() {
    const hosting = this.self.firebaseJSON?.hosting || {};

    // Set default
    hosting.rewrites = hosting.rewrites || [];

    // Remove every omega_api rewrite, whatever its source, so today's lands once and first
    hosting.rewrites = hosting.rewrites.filter(rewrite => rewrite.function !== 'omega_api');

    // Add to top with full pattern including MCP OAuth paths
    hosting.rewrites.unshift({ ...OMEGA_API_REWRITE });

    // Set
    _.set(this.self.firebaseJSON, 'hosting.rewrites', hosting.rewrites);

    // Write
    writeJson(`${this.self.firebaseProjectPath}/firebase.json`, this.self.firebaseJSON);
  }
}

module.exports = HostingRewritesTest;
