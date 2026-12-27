/** `adminMarkup('users/index')`: what an admin page's own layout draws, for a page case's `html`. There is no Liquid below its frontmatter. */
const fs = require('node:fs');
const path = require('node:path');
const { CORE_DIR } = require('./web-target.js');

const LAYOUTS = path.join(CORE_DIR, '_layouts', 'blueprint', 'admin');

const adminMarkup = (layout) => fs.readFileSync(path.join(LAYOUTS, `${layout}.html`), 'utf8').split(/^---$/m).slice(2).join('---');

module.exports = { adminMarkup };
