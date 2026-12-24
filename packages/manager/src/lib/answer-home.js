/**
 * Where an answer of the owner is saved. A schema row carrying `answerLevel: 'company'` is
 * an answer every brand of a company shares, so it goes to the company's folder; any other
 * is the brand's. The two writers, config-write.js and env-secret.js, ask here, and a
 * service never picks a level (docs/manager/company.md).
 */
const { basename, join } = require('node:path');

const { ENV_FILE } = require('@omega.js/devkit/env-file');

/**
 * The folder whose file holds one answer, and the words a line names that file by.
 *
 * @param {object} context - The run's folders: `brandRoot`, and `companyRoot`, the company's
 *   folder on this machine (absent or null with none)
 * @param {object|undefined} row - The answer's schema row, undefined for a name no row declares
 * @param {string} file - The file, relative to either folder
 * @returns {{ root: string, place: string }} e.g. `the company .env (/work/acme/company/.env)`
 */
function answerHome({ brandRoot, companyRoot }, row, file) {
  if (companyRoot && row?.answerLevel === 'company') {
    return { root: companyRoot, place: `the company ${basename(file)} (${join(companyRoot, file)})` };
  }

  return { root: brandRoot, place: file === ENV_FILE ? `the brand ${ENV_FILE}` : file };
}

/**
 * Whether an answer's home is the company's folder, which every brand of it reads.
 *
 * @param {object} context - The run's folders, as answerHome takes them
 * @param {{ root: string }} home - answerHome's answer
 * @returns {boolean}
 */
function isShared({ companyRoot }, { root }) {
  return Boolean(companyRoot) && root === companyRoot;
}

/**
 * What a line that says an answer was saved ends on.
 *
 * @param {object} context - The run's folders, as answerHome takes them
 * @param {{ root: string }} home - answerHome's answer
 * @returns {string} The end of the line, empty for an answer saved in the brand
 */
function savedFor(context, home) {
  return isShared(context, home) ? ', for every brand of it' : '';
}

module.exports = { answerHome, isShared, savedFor };
