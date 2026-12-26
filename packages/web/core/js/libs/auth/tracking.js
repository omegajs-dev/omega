// Auth analytics: the three auth outcomes, fired as canonical events.
// The catalog decides what each provider is told; the transport under it is
// guarded per provider, so a blocked pixel never takes the sign-in with it.
import { event } from '__main_assets__/js/libs/analytics.js';

export function trackLogin(method) {
  // No event names the person: the `user_id` @omega.js/client has set rides every one
  event('login', {
    method: method,
  });
}

/**
 * The BROWSER half of `sign_up`. The server half fires from the sign-up's job in the
 * backend, and the two MUST deduplicate or every registration is counted twice:
 *
 *   THE DEDUPE ID IS `sign_up.<uid>`.
 *
 * Meta and TikTok deduplicate on it. GA4 has NO cross-source deduplication, so
 * the server half never sends it there: this half owns GA4 outright.
 */
export function trackSignup(method, user) {
  event('sign_up', {
    method: method,
  }, {
    eventId: `sign_up.${user.uid}`,
  });
}

export function trackPasswordReset() {
  event('password_reset', {
    method: 'email',
    status: 'success',
  });
}
