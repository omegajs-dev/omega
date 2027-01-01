/**
 * Company-tree scaffolding: the file plan `omega company init` writes into
 * `company/`, INSIDE the company brand's own repo.
 *
 * The tree is shaped like a brand, because a file a child brand lacks resolves
 * from `company/` at the same relative path. Git tracks the config, the README
 * and the .gitignore; `.env*` (secrets) and `.omega/` (the signing private
 * keys) never enter it (docs/manager/company.md).
 */

const path = require('node:path');
const { envSchemaEntry, heldFolder, COMPANY_CODE_FOLDERS } = require('@omega.js/config');
const { ENV_FILE } = require('@omega.js/devkit/env-file');

// The .env stub is the marker template with NO values: the one template the
// brand stub and every .env writer share, so the two files look alike.
const { renderEnvTemplate } = require('./env-order.js');
// The marked .gitignore the workspace service heals every manage
const { renderCompanyGitignore } = require('./gitignore.js');

// Directories init guarantees inside the tree, company-dir-relative. The signing
// tree is created empty so the App Store Connect `AuthKey_*.p8` has an obvious
// home before any run; the assets service reads a PSD the brand lacks from templates.
const CERTIFICATES_DIR = heldFolder('APPLE_CERTIFICATE');
const REQUESTS_DIR = heldFolder('APPLE_CERTIFICATE_REQUEST');
const COMPANY_DIRS = [CERTIFICATES_DIR, REQUESTS_DIR, 'assets/templates'];

// A key's file as the README names it: the id stands in the file's name
const keyFile = (name, id) => path.posix.basename(envSchemaEntry(name).heldAt.company).replace('{keyId}', `<${id}>`);
const APPLE_KEY_FILE = keyFile('APPLE_API_KEY', 'APPLE_API_KEY_ID');
const PUSH_KEY_FILE = keyFile('APPLE_PUSH_KEY_SANDBOX', 'id');

/**
 * The company config LAYER: brand-agnostic placeholders only. Every key here
 * is a default the company's brands inherit and can override, and the file
 * itself is never a brand: it carries no `brand.id`, declares no target, and
 * says nothing about the parent brand it sits inside. A `targets.<name>` entry
 * gives values only to the brands that declare that target themselves.
 *
 * @param {string} name - The company brand's display name.
 * @returns {string} The file contents.
 */
function renderCompanyConfig(name) {
  return [
    `// ${name}: the COMPANY config layer, every brand naming this company with`,
    '// `company: { id }` inherits it (schema defaults ← framework defaults ← THIS FILE ←',
    '// the brand ← its targets ← local), so a key set here is a default any brand can',
    '// override in its own config/omega.json5. Nothing brand-specific belongs here, and',
    '// secrets NEVER do: they go in the gitignored .env beside this file.',
    '{',
    '  // Company identity: a brand without its own value inherits these.',
    '  // brand: {',
    '  //   contact: { email: "support@example.com" },',
    '  // },',
    '',
    '  // Managed Firebase Auth accounts every brand should carry (account service).',
    '  // Passwords never live here. See the brand scaffold\'s notes on the seed.',
    '  // account: {',
    '  //   admins: [',
    '  //     { email: "you@example.com", account: true, marketing: false },',
    '  //   ],',
    '  // },',
    '',
    '  // The company GA account: a brand\'s analytics setup defaults to it instead',
    '  // of prompting for one (a brand-level accountId always wins).',
    '  // analytics: {',
    '  //   providers: { google: { accountId: "123456789" } },',
    '  // },',
    '',
    '  // Error monitoring: the Sentry org every brand\'s projects live under.',
    '  // monitoring: {',
    '  //   providers: { sentry: { org: "my-company" } },',
    '  // },',
    '',
    '  // Apple signing: ONE Apple account signs everything the company ships, so',
    '  // the reverse-DNS prefix (and the signing tree beside this file) belongs here.',
    '  // certificates: {',
    '  //   providers: { apple: { bundleIdPrefix: "com.mycompany" } },',
    '  // },',
    '',
    '  // A value for one target sits under its name, as in a brand file. It reaches',
    '  // only the brands that declare that target in their own config, and never',
    '  // turns one on: the brand\'s own entry names its type.',
    '  // targets: {',
    '  //   extension: { listings: { chrome: { publisher: "<publisher id>" } } },',
    '  // },',
    '}',
    '',
  ].join('\n');
}

/**
 * @param {string} name - The company brand's display name.
 * @returns {string} The README contents.
 */
function renderCompanyReadme(name) {
  return `# ${name}: company layer

The files every brand of this company inherits. A brand joins by naming it:
\`company: { id: '<this brand's brand.id>' }\` in its own \`config/omega.json5\`.

The company is one level of the cascade: a file a brand holds at the same
relative path wins over the one here, and one the brand lacks resolves from here.

- \`config/omega.json5\`: the config layer (under the brand's own file).
- \`.env\`: the shared secrets, loaded UNDER each brand's own \`.env\`
  (shell > brand \`.env\` > this file). Gitignored.
- \`${heldFolder('APPLE_API_KEY')}/\`: the shared Apple signing tree, each file used by
  every brand that holds none of its own there. Gitignored; drop the App Store
  Connect \`${APPLE_KEY_FILE}\` here. The push keys of the Apple team stand beside it,
  \`${PUSH_KEY_FILE}\`: \`omega manage\` files each one, and \`.env\` holds its id.
- \`${envSchemaEntry('GOOGLE_SIGN_IN').heldAt.company}\`: the one Google sign-in, saved here by the first
  brand that signs in and used by every brand that holds none of its own. Gitignored.
- A key file \`.env\` names by a relative path (\`SLAPFORM_SERVICE_ACCOUNT\` and the
  other \`*_SERVICE_ACCOUNT\` keys): keep it at that path here, under the gitignored
  \`${heldFolder('OMEGA_SERVICE_ACCOUNT_JSON')}/\`. The Firebase key of a brand is never read from here.
- \`assets/templates/\`: the shared PSD templates, resolved for a brand that
  holds none of that name (the brand's own wins).
- \`assets/logo/*.svg\`: the default logos. A brand with no \`brandmark.svg\` of its
  own ships this one. A \`wordmark.svg\` or \`combomark.svg\` here serves every brand
  that has none too, and none is made from that brand's own name and \`brand.font\`:
  keep one here only when the brands share it.
- \`themes/<id>/\`: a shared website theme, won whole: a brand's own folder of that
  id stands in for it.
- \`targets/backend/src/\`: backend code every brand's backend runs as its own, in
  \`${COMPANY_CODE_FOLDERS.join('/`, `')}/\`; nothing else there is read. \`backend\` is
  the target's name in the brand. A route answers at \`/omega/company/<path>\` on each
  brand, and a brand's own file at the same path wins.
- \`config/hooks/<point>.js\`: company-wide owner hooks (the brand's own wins).
- \`config/chatsy.md\` and \`config/replyify.md\`: what the support chat and the support
  mailbox know of the company, for a brand that holds none of its own.

Resolved, never copied: nothing here is written into a brand.
`;
}

/**
 * Build the scaffold plan for a company tree.
 *
 * @param {string} name - The company brand's display name (headers only).
 * @returns {Array<{ path: string, contents: string }>} Company-dir-relative file plan.
 */
function buildCompanyScaffoldPlan(name) {
  return [
    { path: path.join('config', 'omega.json5'), contents: renderCompanyConfig(name) },
    { path: '.gitignore', contents: renderCompanyGitignore() },
    { path: ENV_FILE, contents: renderEnvTemplate() },
    { path: 'README.md', contents: renderCompanyReadme(name) },
  ];
}

module.exports = { COMPANY_DIRS, buildCompanyScaffoldPlan };
