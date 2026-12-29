/**
 * The files a run and its backend hand each other in a project's `.temp/`: one of each for every local
 * stack, so two stacks of one project never read each other's. The port of the hub tells them apart.
 * Every stack has a hub, no two on a computer have it on the same port, and both sides know that port,
 * as OMEGA_HUB_PORT.
 */
const path = require('path');
const { envPort } = require('@omega.js/config');

const TEMP_DIR_NAME = '.temp';

/**
 * Where a stack keeps one of these files.
 * @param {string} projectDir - Consumer project root (the directory that holds `firebase.json`).
 * @param {string} name - The file's bare name, `test-emails.jsonl` say.
 * @param {object} [options]
 * @param {object} [options.env] - The environment of whoever asks (default `process.env`).
 * @returns {string} Its path with the hub's port ahead of the ending, `.temp/test-emails-24400.jsonl`,
 *   and the bare name where no stack is up.
 */
function stackFile(projectDir, name, { env = process.env } = {}) {
  const hub = envPort('hub', { env });
  const { name: stem, ext } = path.parse(name);
  return path.join(projectDir, TEMP_DIR_NAME, hub ? `${stem}-${hub}${ext}` : name);
}

module.exports = { stackFile, TEMP_DIR_NAME };
