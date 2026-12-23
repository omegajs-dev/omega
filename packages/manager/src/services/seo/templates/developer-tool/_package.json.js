/**
 * package.json generator for the developer-tool template.
 */

const { repoUrl } = require('@omega.js/devkit/git-remote');
const { formatJson } = require('@omega.js/devkit/write-json');

/**
 * Generate package.json from content item + brand data
 *
 * @param {Object} data - { name, owner, title, description, cta, topics, brand }
 * @returns {string} Stringified JSON
 */
module.exports = function generatePackageJson(data) {
  const { name, owner, title, description, cta, topics, brand } = data;

  const pkg = {
    name: `${owner}-${name}`,
    version: '1.0.0',
    description: `${title} ${description}`,
    main: 'src/index.js',
    scripts: {
      start: 'node src/index.js',
    },
    keywords: topics || [],
    author: brand?.name || '',
    license: 'ISC',
    homepage: cta?.platform || cta?.url || brand?.url || '',
    repository: {
      type: 'git',
      url: `git+${repoUrl(owner, name)}`,
    },
  };

  return formatJson(pkg);
};
