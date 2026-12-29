/**
 * disabled-account: what a person reads whose account is turned off, reachable from a page. It
 * lives ONCE, in `@omega.js/account`, which the backend's refusals read too: that package is
 * private, and this package's dist carries it vendored.
 */
export { ACCOUNT_DISABLED } from '@omega.js/account/disabled-account';
