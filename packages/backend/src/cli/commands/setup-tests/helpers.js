const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

// The framework-owned block of a rules file, replaced wholesale. Its open marker
// carries the rules schema stamp (RULES_VERSION), never a package version. The
// pre-family markers are NOT matched here: converting them is
// `npx omega migrate:markers`' job, run alone.
const omegaAllRulesRegex = /(\/\/ ========== OMEGA Rules \(v.*?\) ==========)(.*?)(\/\/ ========== End OMEGA Rules ==========)/sgm;

function loadJSON(path) {
  const contents = jetpack.read(path);
  if (!contents) {
    return {};
  }
  return JSON5.parse(contents);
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
