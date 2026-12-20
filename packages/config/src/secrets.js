/**
 * Secret-shaped key detection — secrets NEVER live in omega.json5; they live
 * in .env. loadConfig() scans the raw files and throws before a resolved
 * config is even produced; validateConfig() reports the same keys as errors.
 *
 * This is a key-NAME test, not a value test: a secret key with an empty or
 * placeholder value is still in the wrong home. Public credentials pass by
 * design — publishableKey, clientId, cloud.config.apiKey (the Firebase web
 * API key is public) all fail to match.
 */

const { keyPath, itemPath } = require('./paths.js');
const { isPlainObject } = require('./merge.js');

// Suffix-anchored shapes: *secret / *password / *token / *credential(s) /
// secretKey / secret_key / privateKey / private_key (+ _id — the pasted
// service-account JSON classic). Public credentials stay non-matching by
// design: publishableKey, clientId, apiKey, vapidKey, siteKey.
const SECRET_KEY_PATTERN = /(secret|password|passwd|token|credentials?|(secret|private)[_-]?key([_-]?id)?)$/i;

function walk(node, path, found) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => walk(item, itemPath(path, index), found));
    return;
  }

  if (!isPlainObject(node)) {
    return;
  }

  Object.keys(node).forEach((key) => {
    const childPath = keyPath(path, key);

    if (SECRET_KEY_PATTERN.test(key)) {
      found.push(childPath);
    }

    walk(node[key], childPath, found);
  });
}

/**
 * Recursively find config keys whose names look like secrets.
 * @param {object} object - Parsed config (or any sub-tree of one).
 * @returns {string[]} Paths of offending keys (array indices included, `list[0]`).
 */
function findSecretKeys(object) {
  const found = [];
  walk(object, '', found);
  return found;
}

module.exports = { findSecretKeys, SECRET_KEY_PATTERN };
