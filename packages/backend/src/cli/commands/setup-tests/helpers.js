const jetpack = require('fs-jetpack');
const JSON5 = require('json5');
const { readConfigFile } = require('@omega.js/config');

// The framework-owned block of a rules file, replaced wholesale. Its open marker
// carries the rules schema stamp (RULES_VERSION), never a package version.
const omegaAllRulesRegex = /(\/\/ ========== OMEGA Rules \(v.*?\) ==========)(.*?)(\/\/ ========== End OMEGA Rules ==========)/sgm;

/** Read a JSON5 file, `{}` when it is missing or empty. One it cannot parse throws, naming the file. */
function loadJSON(filePath) {
  return jetpack.read(filePath) ? readConfigFile(filePath) : {};
}

function saveJSON5(filePath, data) {
  jetpack.write(filePath, `${JSON5.stringify(data, null, 2)}\n`);
}

function hasContent(object) {
  return Object.keys(object).length > 0;
}

module.exports = {
  omegaAllRulesRegex,
  loadJSON,
  saveJSON5,
  hasContent,
};
