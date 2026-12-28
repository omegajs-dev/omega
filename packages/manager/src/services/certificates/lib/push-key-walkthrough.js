/**
 * Interactive walkthrough for an Apple push key. Apple's API has none, so a person makes it
 * once for the whole team on Apple's page. This automates everything around that page: it
 * opens it, says what to choose, takes the download, asks Apple whether the key works, and
 * files it. A key Apple refuses stays in Downloads, and the walk goes on.
 */
const { createPrivateKey } = require('node:crypto');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { heldParts } = require('@omega.js/config');
const { createPushClient } = require('@omega.js/devkit/apns');
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { PUSH_KEY_NAMES } = require('@omega.js/devkit/push-keys');

const { downloadsDir, takeKeyFile } = require('./manual-walkthrough.js');
const { validateKey, verdictLine } = require('./push-key-check.js');

const PUSH_KEYS_URL = 'https://developer.apple.com/account/resources/keys/list';

// How long a file Apple did not take waits before Apple is asked about it again
const RECHECK_MS = 30000;

/** A push environment as Apple's page and a key's own name spell it: `Sandbox`, `Production`. */
const environmentLabel = (environment) => `${environment[0].toUpperCase()}${environment.slice(1)}`;

/**
 * Whether a file's text is a P-256 private key, the one kind Apple hands out for push.
 *
 * @param {string} text
 * @returns {boolean}
 */
function isPushKeyText(text) {
  try {
    return createPrivateKey(text).asymmetricKeyDetails?.namedCurve === 'prime256v1';
  } catch {
    return false;
  }
}

/**
 * The downloads that can be a push key, by the name its row gives one.
 *
 * @param {string} name - The key's row
 * @param {string[]} taken - The ids that are never this key
 * @param {object} env - What the Downloads folder is found by
 * @returns {Array<{ keyId: string, file: string, path: string, key: string }>}
 */
function findDownloads(name, taken, env) {
  const downloads = downloadsDir({ env });

  return (jetpack.list(downloads) || [])
    .map((file) => ({ file, path: join(downloads, file), keyId: heldParts(name, file)?.keyId }))
    .filter(({ keyId, path }) => keyId && !taken.includes(keyId) && jetpack.exists(path) === 'file')
    .map((found) => ({ ...found, key: jetpack.read(found.path) || '' }))
    .filter(({ key }) => isPushKeyText(key));
}

/**
 * Walk the user through making a push key, filed into the signing folder. The key's id is the
 * caller's to save.
 * @param {object} options - `environment`, and `topic`, the bundle ID of an app that is sent to there
 * @param {string} options.keyName - What the key is to be called at Apple
 * @param {Function} options.signingFile - The service's lookup of a signing file's row
 * @param {string[]} options.taken - The ids that are never this key
 * @param {string} options.teamId
 * @param {object} [options.origins] - Apple's push addresses, or a test's
 * @param {object} [options.env] - What the prompt and the Downloads folder read (default `process.env`)
 * @returns {Promise<{ keyId: string }|null>} null when the person skipped
 */
async function runPushKeyWalkthrough({ environment, topic, keyName, signingFile, taken, teamId, origins, env }) {
  const { key: row } = PUSH_KEY_NAMES[environment];
  // By path: the one client of each file, when Apple was asked about it last, and what was printed of it
  const asked = new Map();

  /** Ask Apple about one download, no more often than RECHECK_MS allows. */
  const judge = async ({ file, path, key, keyId }) => {
    const known = asked.get(path) || { client: createPushClient({ keys: { [environment]: { key, keyId, teamId } }, origins }), said: new Set() };
    if (Date.now() - known.at < RECHECK_MS) return false;

    const answer = await validateKey({ key, keyId, teamId, environment, topic, client: known.client });
    asked.set(path, { ...known, at: Date.now() });
    if (answer.works) return true;

    if (!known.said.has(answer.reason)) {
      known.said.add(answer.reason);
      console.log(`\n        ${chalk.yellow('⚠')} ${verdictLine(file, environment, answer)}`);
    }
    return false;
  };

  const steps = [
    `Apple has no API for a push key, so a person makes it, ${chalk.bold('once for the whole team')}:`,
    '          1. Sign in as the Account Holder or an Admin, and choose + beside Keys',
    `          2. Name it ${chalk.cyan(keyName)}, and tick ${chalk.bold('Apple Push Notifications service (APNs)')}`,
    `          3. Choose Configure beside it, then ${chalk.bold(environmentLabel(environment))} and ${chalk.bold('Team Scoped')}, and Save`,
    '          4. Continue, Register, then Download; I\'ll detect it in Downloads and take it from there',
    `           ${chalk.dim('(both places taken? put the file of a key you have in Downloads, or revoke one nobody uses)')}`,
  ].join('\n');

  const result = await openBrowserAndPoll({
    url: PUSH_KEYS_URL,
    promptMessage: steps,
    label: 'the Apple Developer keys page',
    waitMessage: `Waiting for the ${environment} push key`,
    intervalMs: 3000,
    env,
    check: async () => {
      for (const download of findDownloads(row, taken, env)) {
        if (!await judge(download)) continue;

        const { keyId } = download;
        takeKeyFile(download.path, signingFile(row, { keyId }).home);
        return { done: true, result: { keyId } };
      }
      return { done: false };
    },
  });

  if (result.error) console.log(`        ${chalk.yellow('⚠')} The walk ended${chalk.dim(`: ${result.error}`)}`);

  return result.success ? result.result : null;
}

module.exports = { runPushKeyWalkthrough, environmentLabel, PUSH_KEYS_URL, RECHECK_MS };
