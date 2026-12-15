// Auth analytics — the three auth outcomes, fired as canonical events (#328).
// The catalog decides what each provider is told; the transport under it is
// guarded per provider, so a blocked pixel never takes the sign-in with it (#306).
import { event } from '__main_assets__/js/libs/analytics.js';

export function trackLogin(method, user) {
  event('login', {
    method: method,
    user_id: user.uid,
  });
}

/**
 * The BROWSER half of `sign_up`. The server half fires from the backend's signup
 * route, and the two MUST deduplicate or every registration is counted twice:
 *
 *   THE DEDUPE ID IS `sign_up.<uid>`.
 *
 * Meta and TikTok deduplicate on it. GA4 has NO cross-source deduplication, so
 * the server half never sends it there: this half owns GA4 outright.
 */
export function trackSignup(method, user) {
  event('sign_up', {
    method: method,
    user_id: user.uid,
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
