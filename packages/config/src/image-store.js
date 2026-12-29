/**
 * The Artifact Registry store Google keeps the images of a project's functions in, and
 * the rule that clears the old ones. The Firebase CLI ends a deploy in failure when the
 * store has no rule and nobody can be asked, though the functions are live by then.
 * Named here once: `omega manage` makes the store with its rule, and a backend deploy
 * looks for the rule before it builds.
 */
const { FUNCTIONS_REGION } = require('./api-address.js');

const ARTIFACT_REGISTRY_API = 'https://artifactregistry.googleapis.com/v1';

// Google's own name for it, one in each region that has functions
const IMAGE_STORE = 'gcf-artifacts';

// The rule the Firebase CLI writes under this name, its default of one day included
const IMAGE_RULE = 'firebase-functions-cleanup';
const IMAGE_POLICIES = {
  [IMAGE_RULE]: { id: IMAGE_RULE, condition: { tagState: 'ANY', olderThan: '86400s' }, action: 'DELETE' },
};

// The label the Firebase CLI leaves on a store whose owner wants no rule
const NO_RULE_LABEL = 'firebase-functions-cleanup-opted-out';

/**
 * Where a project's image stores are listed and made.
 *
 * @param {string} projectId - The brand's cloud project.
 * @returns {string} The address at Artifact Registry.
 */
function imageStoresUrl(projectId) {
  return `${ARTIFACT_REGISTRY_API}/projects/${projectId}/locations/${FUNCTIONS_REGION}/repositories`;
}

/**
 * The one store the functions use.
 *
 * @param {string} projectId - The brand's cloud project.
 * @returns {string} The address at Artifact Registry.
 */
function imageStoreUrl(projectId) {
  return `${imageStoresUrl(projectId)}/${IMAGE_STORE}`;
}

/**
 * Whether the Firebase CLI is content with a store: any rule on it counts, the brand's own
 * too, and so does the label that says its owner wants none.
 *
 * @param {object} store - The store as Artifact Registry answers it.
 * @returns {boolean}
 */
function hasImageRule({ cleanupPolicies = {}, labels = {} }) {
  return Object.keys(cleanupPolicies).length > 0 || labels[NO_RULE_LABEL] === 'true';
}

module.exports = { ARTIFACT_REGISTRY_API, IMAGE_STORE, IMAGE_POLICIES, imageStoresUrl, imageStoreUrl, hasImageRule };
