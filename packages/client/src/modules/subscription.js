/**
 * subscription: what somebody's stored subscription comes to right now, and the free plan,
 * reachable from a page. Both live ONCE, in `@omega.js/account`, whose `User` reads the
 * signed-in account through them: that package is private, and this package's dist carries
 * it vendored.
 */
export { FREE_PLAN, resolveSubscription } from '@omega.js/account/subscription';
