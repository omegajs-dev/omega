import _ from 'lodash';
import jetpack from 'fs-jetpack';
import powertools from 'node-powertools';
import path from 'path';
import { deepMerge, isPlainObject } from '@omega.js/config/merge';
import { validate } from '../../../../helpers/schema.js';
import { loadHandler } from '../../../../libraries/load-handler.js';

/**
 * POST /user/settings/validate - Validate user settings against defaults
 * Merges user settings with subscription-specific defaults from defaults.js
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID
  const uid = data.uid;

  // Require admin to validate other users' settings
  if (uid !== user.auth.uid && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  // Get user data for subscription
  let userData = user;

  if (uid !== user.auth.uid) {
    const doc = await admin.firestore().doc(`users/${uid}`).get();

    if (!doc.exists) {
      return ctx.respond('User not found', { code: 404 });
    }

    userData = doc.data();
  }

  // The new settings over the stored ones
  const mergedSettings = deepMerge(data.existingSettings, data.newSettings);

  // Resolve defaults path
  const resolvedPath = path.join(omega.cwd, 'defaults.js');

  // Check if file exists
  if (!jetpack.exists(resolvedPath)) {
    return ctx.respond(`Defaults file at ${resolvedPath} does not exist, please add it manually.`, { code: 500 });
  }

  // Load and process defaults
  try {
    const defaults = _.get(loadHandler(resolvedPath)(), data.defaultsPath);
    const combined = combineDefaults(defaults.all, defaults[userData.subscription?.product?.id] || {});

    ctx.log('Combined settings', combined);

    // The defaults are a field declaration: a sent setting of the wrong type is refused, as is what they declare
    const { data: validated, error } = validate(combined, mergedSettings);

    if (error) {
      return ctx.respond(error, { code: 400 });
    }

    return ctx.respond(validated);
  } catch (e) {
    return ctx.respond(`Unable to load file at ${resolvedPath}: ${e}`, { code: 500 });
  }
};

function combineDefaults(base, override) {
  const done = [];

  powertools.getKeys(override)
    .forEach((keyPath) => {
      const pathMinusLast = keyPath.split('.').slice(0, -1).join('.');
      const valueAtPath = _.get(override, keyPath);
      const valueAtParent = _.get(override, pathMinusLast);

      if (done.includes(pathMinusLast) || isPlainObject(valueAtPath)) {
        return;
      }

      _.set(base, pathMinusLast, valueAtParent);
      done.push(pathMinusLast);
    });

  return base;
}
