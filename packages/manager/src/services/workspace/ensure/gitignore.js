/**
 * Ensure the brand root .gitignore (and the company root's, when the brand is
 * company-managed) is the marked file: the framework's Default section healed
 * on every manage, the consumer's Custom section kept verbatim, a file from
 * before the markers converged once. The secrets, the manager state and the
 * run logs never get committed.
 */
const { renderBrandGitignore, renderCompanyGitignore } = require('../../../lib/gitignore.js');
const { healMarkedFile } = require('../../../lib/marked-file-op.js');

module.exports = async ({ brandRoot, companyRoot, options = {} }) => healMarkedFile({
  fileName: '.gitignore',
  roots: [
    { label: 'brand', root: brandRoot, template: renderBrandGitignore() },
    ...(companyRoot ? [{ label: 'company', root: companyRoot, template: renderCompanyGitignore() }] : []),
  ],
  options,
});
