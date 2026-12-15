import { isDisposable } from '../../libraries/email/validation.js';
import { runAuthHook, resolveSignupLimit } from './utils.js';

const ERROR_TOO_MANY_ATTEMPTS = 'Unable to create account at this time. Please try again later.';
const ERROR_DISPOSABLE_EMAIL = 'This email domain is not allowed. Please use a different email address.';

/**
 * beforeUserCreated: disposable email blocking + IP rate limiting. Never create the
 * user doc here: the Admin SDK does NOT fire this trigger, while on-create.js fires
 * for every creation. What `user` (AuthUserRecord) and `context` (AuthEventContext)
 * carry: docs/backend/auth-hooks.md.
 */
export default async ({ ctx, omega, user, context }) => {
  const startTime = Date.now();
  const functions = omega.firebase.functions;
  const ipAddress = context.ipAddress || '';

  // The UID and nothing else: the record and the context carry the email, the name,
  // the IP and the credential, and Cloud Logging keeps a line for its whole
  // retention window. Both are one level down, at debug.
  ctx.log(`beforeCreate: ${user.uid}`);
  ctx.debug(`beforeCreate: ${user.uid} record`, user, context);

  // Block disposable email domains
  if (isDisposable(user.email)) {
    ctx.error(`beforeCreate: Blocked disposable email ${user.email}`);

    throw new functions.auth.HttpsError('invalid-argument', ERROR_DISPOSABLE_EMAIL);
  }

  // Skip rate limiting if no IP (shouldn't happen in production)
  if (!ipAddress) {
    ctx.log(`beforeCreate: No IP address, skipping rate limit check (${Date.now() - startTime}ms)`);
    return;
  }

  // IP rate limiting, on a counter keyed by IP: the caller has no account yet, so
  // the limit is this backend's `auth.signup.maxPerIpPerDay`, never a plan's.
  // consume() checks, counts and writes in one, and a refusal is a throw.
  const usage = ctx.usage.configure({ log: true }).forKey(ipAddress);
  const maxSignupsPerDay = resolveSignupLimit(omega.config);

  try {
    await usage.consume('signups', 1, { limit: maxSignupsPerDay });
  } catch (e) {
    // ONLY a rate limit is a rate limit. consume() also throws 500s — a
    // Firestore outage, a feature the catalog does not define — and selling one
    // of those as "too many signups from your IP" is a diagnosis nobody can act
    // on, told to a user who did nothing wrong.
    if (e.code !== 429) {
      throw e;
    }

    ctx.error(`beforeCreate: Too many signups from ${ipAddress} (limit ${maxSignupsPerDay}/day)`);

    throw new functions.auth.HttpsError('resource-exhausted', ERROR_TOO_MANY_ATTEMPTS);
  }

  // Run consumer hook (can throw HttpsError to block signup)
  await runAuthHook('before-create', { omega, ctx, user, context });

  ctx.log(`beforeCreate: Completed for ${user.uid} (${Date.now() - startTime}ms)`);
};
