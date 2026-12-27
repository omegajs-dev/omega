/**
 * Check what the SendGrid key may do before the live backend needs it: the walk sends no email,
 * so a key that may not send one would first fail on a customer's.
 */
const { checkPermissions } = require('../../../lib/key-permissions.js');

module.exports = async function ensurePermissions(context) {
  return checkPermissions(context, 'SENDGRID_API_KEY', await context.sendgridApi.getScopes());
};
