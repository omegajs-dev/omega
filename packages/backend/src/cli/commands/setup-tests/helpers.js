const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

// The framework-owned block of a rules file, replaced wholesale. Its open marker
// carries the rules schema stamp (RULES_VERSION), never a package version.
const omegaAllRulesRegex = /(\/\/ ========== OMEGA Rules \(v.*?\) ==========)(.*?)(\/\/ ========== End OMEGA Rules ==========)/sgm;

/** Read a JSON5 file, `{}` when it is missing or empty. Throws on one it cannot parse. */
function loadJSON(filePath) {
  const contents = jetpack.read(filePath);
  return contents ? JSON5.parse(contents) : {};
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
