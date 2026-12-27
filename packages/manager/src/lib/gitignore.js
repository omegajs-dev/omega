/**
 * The brand root and company root .gitignore: the one home of each file's
 * framework lines, written through devkit's marked-file writer. The Default
 * section is these lines, rewritten on every manage (a retired line leaves);
 * the Custom section is the consumer's, kept verbatim. The scaffolds write the
 * marked file, the workspace service heals it.
 */

const { heldFolder } = require('@omega.js/config');
const { renderMarked } = require('@omega.js/devkit/marked-file');
const { ENV_FILE } = require('@omega.js/devkit/env-file');
const { LOCAL_SETTINGS_FILE } = require('./claude-settings.js');

const BRAND_LINES = [
  '# Dependencies',
  'node_modules/',
  '',
  '# Build output',
  'dist/',
  '',
  '# OMEGA manager state (derived data, never committed)',
  '.omega/',
  '',
  '# Run logs (truncated on every launch, never committed)',
  'logs/',
  'test/e2e/.logs/',
  '',
  '# Secrets',
  ENV_FILE,
  '.env.*',
  '',
  '# Claude Code settings for this machine alone (your own permissions and plugins)',
  LOCAL_SETTINGS_FILE,
  '',
  '# OS',
  '.DS_Store',
];

const APPLE_DIR = heldFolder('APPLE_API_KEY');
const SIGN_IN_DIR = heldFolder('GOOGLE_SIGN_IN');

// The company tree's own copy of the unshareable half, so a root-file edit or
// a copy of the tree can never commit it.
const COMPANY_LINES = [
  '# Secrets: the shared .env and its per-environment overlays',
  ENV_FILE,
  '.env.*',
  '',
  `# The SHARED KEYS: Apple private key material (${APPLE_DIR}/), the`,
  `# Google sign-in (${SIGN_IN_DIR}/) and the key files a .env line names. None of it`,
  '# goes in git; move it between machines out of band.',
  '.omega/',
];

/**
 * The brand root .gitignore a fresh brand gets and every manage heals to.
 * @returns {string}
 */
function renderBrandGitignore() {
  return renderMarked(BRAND_LINES);
}

/**
 * The company tree's .gitignore `omega company init` writes and every manage heals to.
 * @returns {string}
 */
function renderCompanyGitignore() {
  return renderMarked(COMPANY_LINES);
}

module.exports = { renderBrandGitignore, renderCompanyGitignore };
