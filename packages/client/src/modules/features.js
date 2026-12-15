/**
 * features: the features contract, reachable from a page. The derivations live
 * ONCE, in `@omega.js/account`, which @omega.js/backend's `consume` gate also
 * reads, so a usage card never draws a number the gate would not enforce.
 *
 * A frontend imports it from here: `@omega.js/account` is a private package a
 * consumer's install never resolves by name, and this package's dist carries it
 * vendored. The catalog itself is config, `omega.config.features`.
 */
export {
  isCountedFeature,
  isPacedFeature,
  featureMirrors,
  featureOverride,
  featureCounters,
  productFeatureValue,
  daysInMonth,
  dayShare,
  nextReset,
  resolveFeature,
  resolveFeatures,
} from '@omega.js/account/features';
