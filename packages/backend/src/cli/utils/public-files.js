// Hosting boilerplate: public/index.html + public/404.html from
// templates/public/, framework output no consumer edits or tracks. The target
// checks overwrite it through writePublicFiles with the brand's URL.

const jetpack = require('fs-jetpack');
const path = require('path');
const powertools = require('node-powertools');
const { TEMPLATES_DIR } = require('../../utils/package-root.js');

const TEMPLATE_DIR = path.join(TEMPLATES_DIR, 'public');
const FILES = ['index.html', '404.html'];

function writePublicFiles(projectPath, { url }) {
  FILES.forEach((file) => {
    const template = jetpack.read(path.join(TEMPLATE_DIR, file));
    jetpack.write(path.join(projectPath, 'public', file), powertools.template(template, { url: url || '' }));
  });
}

module.exports = { writePublicFiles };
