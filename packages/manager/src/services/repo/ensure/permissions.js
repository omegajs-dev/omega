/**
 * Check what the GitHub sign-in, or the token in its place, may do, before a deploy needs it: the
 * walk itself never writes a workflow file, so nothing here would be refused for that.
 */
const { checkPermissions } = require('../../../lib/key-permissions.js');

module.exports = async function ensurePermissions(context) {
  return checkPermissions(context, 'GH_TOKEN', context.githubApi.getScopes());
};
