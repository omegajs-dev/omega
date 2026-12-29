/**
 * image-rule: the look at the store of the functions' images, before a functions deploy
 * builds anything. The Firebase CLI ends a deploy in failure when no rule clears the old
 * images there, though the functions are live by then and hosting never goes out. The
 * deploy account may read the store and not change it, so `omega manage` makes the rule,
 * and a deploy without one stops here with that command.
 */
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { googleScopes, googleApiIsOff } = require('@omega.js/config');
const { imageStoreUrl, hasImageRule } = require('@omega.js/config/image-store');
const { createTokenProvider } = require('@omega.js/devkit/google-token');
const { resolveServiceAccountPath } = require('@omega.js/devkit/service-account');

// What `omega manage` makes the store with, in the one form a key asks for them
const SCOPE = googleScopes('cloud').join(' ');

/**
 * The project's image store, read with the deploy account's own key.
 *
 * @param {string} projectDir - The target root.
 * @param {string} projectId - The brand's cloud project.
 * @returns {Promise<object|null>} The store as Google answers it, null when there is none.
 * @throws {Error} Google's own reason, for an answer that says nothing of the store.
 */
async function readImageStore(projectDir, projectId) {
  const key = jetpack.read(resolveServiceAccountPath(projectDir), 'json');
  const token = await createTokenProvider(key, SCOPE).getAccessToken();

  const response = await fetch(imageStoreUrl(projectId), {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30000),
  });
  if (response.ok) return response.json();

  const { error } = await response.json().catch(() => ({}));
  // With its API off there is no store either: the first deploy turns it on, and makes one with no rule
  if (response.status === 404 || googleApiIsOff(error?.details)) return null;

  throw new Error(error?.message || `HTTP ${response.status}`);
}

/**
 * Whether a functions deploy must stop: no rule clears the project's old images. A store that
 * cannot be read costs one line, and the deploy goes on: the Firebase CLI, which reads it with
 * the same key, passes over it then.
 *
 * @param {object} options
 * @param {string} options.projectDir - The target root, which holds or finds the deploy account's key.
 * @param {string} options.projectId - The project of the target's `.firebaserc`.
 * @returns {Promise<boolean>} True when the deploy must stop, its message printed.
 */
async function refuseNoImageRule({ projectDir, projectId }) {
  let store;
  try {
    store = await readImageStore(projectDir, projectId);
  } catch (error) {
    console.log(chalk.gray(`  Could not look for the rule that clears old images (${error.message.split('\n')[0]}): the deploy goes on`));
    return false;
  }

  if (store && hasImageRule(store)) return false;

  console.log(chalk.yellow('\n⊘ omega deploy: No rule clears old images in this project, and Firebase would end the deploy in failure. Run npx omega manage --service=cloud at the brand root, then deploy again.'));
  return true;
}

module.exports = { refuseNoImageRule };
