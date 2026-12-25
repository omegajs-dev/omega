/**
 * Ensure the brand root .gitattributes is the marked file: the framework's list
 * of the files that are content healed on every manage, the brand's own lines
 * under Custom kept verbatim. A company tree holds no content, so it gets none.
 */
const { renderGitattributes } = require('@omega.js/devkit/gitattributes');
const { healMarkedFile } = require('../../../lib/marked-file-op.js');

module.exports = async ({ brandRoot, options = {} }) => healMarkedFile({
  fileName: '.gitattributes',
  roots: [{ label: 'brand', root: brandRoot, template: renderGitattributes() }],
  options,
});
