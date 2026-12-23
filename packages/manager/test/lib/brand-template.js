/**
 * The brand-template repo's two files, as the template ships them: a
 * `package.json` carrying the template marker, whose `npm start` installs and
 * runs onboard, and a README whose first line is the marker comment. The Node
 * they ask for is omega's `node.toolchain` default, and `templateDrift` and
 * `readmeDrift` say what a real copy has to change to match.
 */
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { schemaDefaults } = require('@omega.js/config');

const NODE_MAJOR = schemaDefaults().node.toolchain;

// The one sentence the template's README and omega's own both say.
const README_NODE_LINE = `You need Node ${NODE_MAJOR} and a GitHub account.`;

const TEMPLATE_PACKAGE = {
  name: 'omega-brand-template',
  private: true,
  engines: { node: `^${NODE_MAJOR}` },
  omega: { template: true },
  scripts: {
    prestart: "node -e \"const want = require('./package.json').engines.node.slice(1); if (process.versions.node.split('.')[0] !== want) { console.error('OMEGA needs Node ' + want + '. You have ' + process.version + '.'); process.exit(1) }\"",
    start: 'npm install && omega onboard',
  },
  devDependencies: { '@omega.js/manager': 'latest' },
};

const TEMPLATE_README = `<!-- omega:template -->\n# OMEGA brand template\n\nClick "Use this template", clone your copy, and run \`npm start\`.\n\n${README_NODE_LINE}\n`;

/**
 * Write the template's two files into `dir`, as a fresh copy of the repo holds them.
 * @param {string} dir - The folder to stage into (created when missing).
 * @returns {string} The folder.
 */
function stageTemplate(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(TEMPLATE_PACKAGE, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'README.md'), TEMPLATE_README);
  return dir;
}

/**
 * What a README has to change to name the Node omega needs.
 * @param {string} text - The README's text.
 * @returns {string[]} One line naming the sentence it lacks, empty when it has it.
 */
function readmeDrift(text) {
  return text.includes(README_NODE_LINE) ? [] : [`README.md: no line says "${README_NODE_LINE}"`];
}

/**
 * What a copy of the template has to change to match omega.
 * @param {string} dir - The copy's folder.
 * @returns {string[]} One line per change, each naming its file; empty when it matches.
 */
function templateDrift(dir) {
  const found = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const keys = [...new Set([...Object.keys(TEMPLATE_PACKAGE), ...Object.keys(found)])];
  const changed = keys.filter((key) => !isDeepStrictEqual(found[key], TEMPLATE_PACKAGE[key])).map((key) => {
    const wrongNode = key === 'engines' && found.engines?.node !== TEMPLATE_PACKAGE.engines.node;
    return wrongNode
      ? `package.json: engines.node is ${JSON.stringify(found.engines?.node)}, omega needs "${TEMPLATE_PACKAGE.engines.node}"`
      : `package.json: ${key} differs from TEMPLATE_PACKAGE`;
  });
  return [...changed, ...readmeDrift(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'))];
}

module.exports = { TEMPLATE_PACKAGE, TEMPLATE_README, stageTemplate, templateDrift, readmeDrift };
