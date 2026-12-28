import { isDisposable } from '../../libraries/email/validation.js';
import { runAuthHook, resolveSignupLimit } from './utils.js';

const ERROR_TOO_MANY_ATTEMPTS = 'Unable to create account at this time. Please try again later.';
const ERROR_DISPOSABLE_EMAIL = 'This email domain is not allowed. Please use a different email address.';

// Google stops waiting after 7 seconds: a call older than this is given up on, or about to be
const GIVEN_UP_AFTER_MS = 6000;

/**
 * beforeUserCreated: the gate. It refuses a throwaway address and too many sign-ups from
 * one network in a day, runs the brand's hook, and writes no record: the Admin SDK does NOT fire
 * this trigger, while on-create.js fires for every creation. What `user` (AuthUserRecord)
 * and `context` (AuthEventContext) carry: docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();

  // The UID and nothing else: the record and the context carry the email, the name,
  // the IP and the credential, and Cloud Logging keeps a line for its whole
  // retention window. Both are one level down, at debug.
  ctx.log(`beforeCreate: ${user.uid}`);
  ctx.debug(`beforeCreate: ${user.uid} record`, user, context);

  // Block disposable email domains
  if (isDisposable(user.email)) {
    ctx.error(`beforeCreate: Blocked ${user.uid}, its address is a disposable one`);

    throw new omega.firebase.functions.https.HttpsError('invalid-argument', ERROR_DISPOSABLE_EMAIL);
  }

  await countSignup({ ctx, omega, context });

  // Run consumer hook (can throw HttpsError to block signup)
  await runAuthHook('before-create', { omega, ctx, user, context });

  ctx.log(`beforeCreate: Completed for ${user.uid} (${Date.now() - startTime}ms)`);
};

/**
 * Count the sign-up against its network, and refuse one past the day's limit. A call Google has
 * given up on makes no account, so it counts nothing; neither does one that names no address.
 */
async function countSignup({ ctx, omega, context }) {
  const ipAddress = context.ipAddress || '';

  // Skip rate limiting if no IP (shouldn't happen in production)
  if (!ipAddress) {
    ctx.log('beforeCreate: No IP address, skipping rate limit check');
    return;
  }

  const age = Date.now() - Date.parse(context.timestamp);

  if (age > GIVEN_UP_AFTER_MS) {
    ctx.warn(`beforeCreate: Google sent this call ${age}ms ago and no longer waits for it, so it counts nothing`);
    return;
  }

  // Counted by the network of the address: the caller has no account yet, so
  // the limit is this backend's `auth.signup.maxPerIpPerDay`, never a plan's.
  // consume() checks, counts and writes in one, and a refusal is a throw.
  const usage = ctx.usage.configure({ log: true }).forKey(ipAddress);
  const maxSignupsPerDay = resolveSignupLimit(omega.config);

  try {
    await usage.consume('signups', 1, { limit: maxSignupsPerDay });
  } catch (e) {
    // ONLY a rate limit is a rate limit. consume() also throws a 5xx (a Firestore outage,
    // a feature the catalog does not define), and calling that "too many signups from your
    // IP" is a diagnosis nobody can act on, told to a user who did nothing wrong.
    if (e.code !== 429) {
      throw e;
    }

    ctx.error(`beforeCreate: Too many signups from ${ipAddress} (limit ${maxSignupsPerDay}/day)`);

    throw new omega.firebase.functions.https.HttpsError('resource-exhausted', ERROR_TOO_MANY_ATTEMPTS);
  }
}
