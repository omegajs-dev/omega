/**
 * Eleventy's own dev server and the wrapper it puts around an answer, for a suite that proves
 * what omega hands them. Eleventy brings its server and web names it for its suites alone, so an
 * installed package may have none at hand, and such a case skips there: `{ skip: DEV_SERVER_SKIP }`.
 */
let EleventyDevServer = null;
let wrapResponse = null;

try {
  EleventyDevServer = require('@11ty/eleventy-dev-server');
  wrapResponse = require('@11ty/eleventy-dev-server/server/wrapResponse.js');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

const DEV_SERVER_SKIP = EleventyDevServer ? false : 'needs @11ty/eleventy-dev-server, a library of the monorepo\'s own suites';

module.exports = { EleventyDevServer, wrapResponse, DEV_SERVER_SKIP };
