/**
 * @omega.js/manager/test: a brand root's test door, what a suite under the
 * brand's own `test/e2e/` takes everything but `assert` from. It passes on
 * devkit's door and adds the end-to-end harness: the brand's whole local stack,
 * the rule that skips a file off it, and one case's ceiling.
 */

export * from '@omega.js/devkit/test';
export {
  E2eHarness, E2E_CASE_TIMEOUT, e2eSkipReason, callPage, discoverTargets, resolveLocalBin, resolveDevTarget,
} from '@omega.js/devkit/test/e2e-harness';
