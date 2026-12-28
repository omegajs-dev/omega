/**
 * An Apple push key: where it is found, the one value a backend gets of it, and the copy this
 * computer keeps for the desktop apps installed here. The key itself is a kept file, found
 * through its env schema row (@omega.js/config's heldFile), and apns.js sends with it.
 * The contract: docs/manager/certificates.md.
 */

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const jetpack = require('fs-jetpack');
const { APPLE_PUSH_ENVIRONMENTS, heldFile, heldFolder, findBrandRoot, resolveCompanyRoot, composeTargetEnv } = require('@omega.js/config');
const { sendsPush } = require('@omega.js/config/env-when');

const { replacePrivateJson } = require('./write-json.js');

// The two `.env` names of each push environment: the key's id, and the key as a backend gets it
const PUSH_KEY_NAMES = {
  sandbox: { id: 'APPLE_PUSH_KEY_ID_SANDBOX', key: 'APPLE_PUSH_KEY_SANDBOX' },
  production: { id: 'APPLE_PUSH_KEY_ID_PRODUCTION', key: 'APPLE_PUSH_KEY_PRODUCTION' },
};

// The walk that makes a key nobody holds yet
const CERTIFICATES_WALK = 'omega manage --service certificates';

// What is wrong with a value somebody typed for a key, and what it takes. The value itself is never said
const UNREADABLE = 'the value typed in the .env is not readable. It takes the one line of base64 omega makes of a kept .p8, its id and the team\'s id, never the path of the file or its text. Delete the line: each build and each deploy works the value out by itself';

/** A value that is really there, its blanks cut, else null. */
const setOrNull = (value) => String(value ?? '').trim() || null;

/**
 * The push key of an environment, as the brand or its company holds it.
 * @param {object} options
 * @param {string} options.environment - 'sandbox' or 'production'.
 * @param {string} options.brandRoot
 * @param {string|null} [options.companyRoot] - As heldFile takes it.
 * @param {object} [options.env] - What holds the key's id and the team's (default: process.env).
 * @returns {{ keyId: string|null, teamId: string|null, path: string|null, level: string|null, places: string[] }}
 *   Each of the first four null when it is not there. `places` is where the file would be; with no
 *   id its name is not known, so they are the folders alone.
 */
function findPushKey({ environment, brandRoot, companyRoot, env = process.env }) {
  const names = PUSH_KEY_NAMES[environment];
  const keyId = setOrNull(env[names.id]);
  const teamId = setOrNull(env.APPLE_TEAM_ID);
  const company = companyRoot === undefined ? resolveCompanyRoot(brandRoot, { env }) : companyRoot;

  if (!keyId) {
    const folder = heldFolder(names.key);
    const places = [brandRoot, company].filter(Boolean).map((root) => path.join(root, folder));

    return { keyId, teamId, path: null, level: null, places };
  }

  const held = heldFile(names.key, { brandRoot, companyRoot: company, env, parts: { keyId } });
  return { keyId, teamId, path: held.path, level: held.level, places: held.places };
}

/**
 * A push key as the one value a backend gets: base64, so it holds no line break and no
 * backslash, which Firebase's own `.env` reader would change.
 * @param {{ key: string, keyId: string, teamId: string }} held - `key` the text of its .p8.
 * @returns {string}
 */
function packPushKey({ key, keyId, teamId }) {
  return Buffer.from(JSON.stringify({ key, keyId, teamId })).toString('base64');
}

/**
 * The push key a packed value holds.
 * @param {string} [text] - packPushKey's answer.
 * @returns {{ key: string, keyId: string, teamId: string }|null} null for a text that holds none.
 */
function unpackPushKey(text) {
  try {
    const { key, keyId, teamId } = JSON.parse(Buffer.from(text, 'base64').toString('utf8'));

    return key && keyId && teamId ? { key, keyId, teamId } : null;
  } catch {
    return null;
  }
}

/**
 * What is wrong with the value typed for a backend's push key.
 * @param {string} environment - 'sandbox' or 'production'.
 * @param {object} values - An env map.
 * @returns {{ key: string, reason: string }|null} By the key's name alone; null when the value is a
 *   key, or none is typed.
 */
function typedKeyProblem(environment, values) {
  const { key } = PUSH_KEY_NAMES[environment];

  return setOrNull(values[key]) && !unpackPushKey(values[key]) ? { key, reason: UNREADABLE } : null;
}

/** Why a backend's key could not be worked out, as a refusal ends on it. */
function missingKeyFix({ path: file, teamId, places }) {
  return file && !teamId
    ? `${file} is there, and APPLE_TEAM_ID is not set. Set it in the .env of the brand or its company, then re-run.`
    : `no push key at ${places.join(' or ')}. Run ${CERTIFICATES_WALK} to make it, then re-run.`;
}

/**
 * Work out the push keys of a backend from the kept files. MUTATES `values`: a key nobody typed is
 * filled in, and one the config sends from no backend is taken out, typed by hand or not.
 * @param {object} input - `values`, the target's composed ones, and `config`, the brand's or the target's view of it
 * @param {string} input.targetDir - The target root; its brand holds the kept files.
 * @param {string} [input.environment] - The `.env` overlay the ids are read with (default: the running one).
 * @param {object} [input.env] - The environment the levels are resolved in (default: process.env).
 * @returns {{ derived: Array<{ key: string, value: string }>, fixes: Object<string, string>, problems: Array<{ key: string, reason: string }> }}
 *   `derived` the path of each file, never the key; `fixes` what to do about a key that is not there;
 *   `problems` a typed value that is no key, which stays as typed.
 */
function derivePushKeys({ values, config, targetDir, environment, env = process.env }) {
  const derived = [];
  const fixes = {};
  const { true: sent = [], false: unsent = [] } = Object.groupBy(APPLE_PUSH_ENVIRONMENTS, (name) => sendsPush('backend', name)(config));
  for (const name of unsent) delete values[PUSH_KEY_NAMES[name].key];

  const problems = sent.map((name) => typedKeyProblem(name, values)).filter(Boolean);
  const owed = sent.filter((name) => !setOrNull(values[PUSH_KEY_NAMES[name].key]));
  if (owed.length === 0) return { derived, fixes, problems };

  // The ids and the team's are no backend's keys, so they are read from every level's own file
  const ids = { ...composeTargetEnv({ targetDir, env, ...(environment ? { environment } : {}) }).values, ...values };
  const brandRoot = findBrandRoot(targetDir) || targetDir;
  const companyRoot = resolveCompanyRoot(brandRoot, { env });

  for (const name of owed) {
    const { key } = PUSH_KEY_NAMES[name];
    const held = findPushKey({ environment: name, brandRoot, companyRoot, env: ids });

    if (held.path && held.teamId) {
      values[key] = packPushKey({ key: fs.readFileSync(held.path, 'utf8'), keyId: held.keyId, teamId: held.teamId });
      derived.push({ key, value: held.path });
    } else {
      fixes[key] = missingKeyFix(held);
    }
  }

  return { derived, fixes, problems };
}

/** What a JSON file of this computer's holds, an empty object for one that is not there or does not parse. */
function readKept(file) {
  try {
    return jetpack.read(file, 'json') || {};
  } catch {
    return {};
  }
}

/**
 * This computer's own copy of a company's push keys, which every installed app of its brands reads.
 * @param {string} companyId - The `brand.id` of the company (@omega.js/config's companyBrandId).
 * @param {object} [options]
 * @param {object} [options.env] - What names OMEGA's folder on this computer (default: process.env).
 * @returns {{ file: string, read: function(): object, write: function(object): boolean, signed: { read: function, write: function } }}
 *   `read` answers `{ <environment>: { key, keyId, teamId } }`. `write` takes the environments to change,
 *   keeps every other one, and answers whether anything changed. `signed` is where createPushClient
 *   keeps its signatures, in a file beside that one.
 */
function computerPushKeys(companyId, { env = process.env } = {}) {
  const { home: file } = heldFile('APPLE_PUSH_KEY_COPY', { env, parts: { companyId } });
  const signedFile = file.replace(/\.json$/, '.signed.json');
  const read = () => readKept(file);

  return {
    file,
    read,
    write(changes) {
      const kept = read();
      const next = { ...kept, ...changes };
      if (isDeepStrictEqual(kept, next)) return false;

      replacePrivateJson(file, next);
      return true;
    },
    signed: { read: () => readKept(signedFile), write: (value) => replacePrivateJson(signedFile, value) },
  };
}

module.exports = { PUSH_KEY_NAMES, CERTIFICATES_WALK, findPushKey, packPushKey, unpackPushKey, typedKeyProblem, derivePushKeys, computerPushKeys };
