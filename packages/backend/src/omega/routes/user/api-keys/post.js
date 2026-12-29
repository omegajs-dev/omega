import { v4 as uuid4 } from 'uuid';
import UIDGenerator from 'uid-generator';
import powertools from 'node-powertools';
import { mergeExisting } from '../../../libraries/existing-doc.js';
const uidgen = new UIDGenerator(256);

/**
 * POST /user/api-keys - Regenerate API keys
 * Regenerates clientId and/or privateKey for the user
 */
export default async ({ ctx, omega, user, data }) => {
  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Get target UID
  const uid = data.uid;

  // Require admin to regenerate other users' keys
  if (uid !== user.auth.uid && !user.roles.admin) {
    return ctx.respond('Admin required', { code: 403 });
  }

  // The lines from here on name the account acted on, not an admin who acts on it
  ctx = ctx.forUser(uid);

  const { ref } = await omega.utilities.getExisting('users', uid, 'User');

  // Determine which keys to regenerate
  const keys = powertools.arrayify(data.keys);
  const newKeys = {};

  keys.forEach((key) => {
    if (key.match(/client/i)) {
      newKeys.clientId = uuid4();
    } else if (key.match(/private/i)) {
      newKeys.privateKey = uidgen.generateSync();
    }
  });

  // Update user document
  const write = await mergeExisting(ref, {
    api: newKeys,
    metadata: ctx.metadata({ tag: 'user/api-keys' }),
  }).catch((e) => e);

  if (write instanceof Error) {
    return ctx.respond(`Failed to generate keys: ${write}`, { code: 500 });
  }

  // Deleted since it was read: keys that are stored nowhere open nothing
  if (!write) {
    return ctx.respond('User not found', { code: 404 });
  }

  return ctx.respond(newKeys);
};
