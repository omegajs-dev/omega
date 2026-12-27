/**
 * Check what the Beehiiv key may do before the live backend needs it: the walk adds no
 * subscriber, so a key that may not would first fail on a sign-up.
 *
 * Beehiiv tells only a key that may ask. One that may not is warned about like any other missing
 * permission, and the steps after this one still run.
 */
const { accessTitle } = require('@omega.js/config');
const { checkPermissions, warnPermissions } = require('../../../lib/key-permissions.js');

const KEY = 'BEEHIIV_API_KEY';

module.exports = async function ensurePermissions(context) {
  let held;
  try {
    held = await context.beehiivApi.getScopes();
  } catch (error) {
    if (!error.refused?.permission) throw error;
    return warnPermissions(accessTitle(KEY), [error.message]);
  }

  return checkPermissions(context, KEY, held);
};
