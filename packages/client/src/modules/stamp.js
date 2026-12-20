/**
 * stamp: the one builder of a stored date, reachable from a page and from the
 * backend. It lives ONCE, in `@omega.js/account`, which owns the pair's shape:
 * that package is private, and this package's dist carries it vendored.
 */
export { stamp } from '@omega.js/account/stamp';
