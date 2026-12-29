/**
 * Brand-monorepo scaffolding: the file plan the onboard wizard writes.
 * buildScaffoldPlan() turns the answers into config/omega.json5, the root
 * package.json (targets/* workspaces), .gitignore, .gitattributes, the .env stubs,
 * README.md and a package.json per target; applyScaffoldPlan() writes it fill-missing,
 * so a rerun only fills gaps. A target's package.json carries its framework
 * (a dependency for the backend, a devDependency elsewhere), and each
 * framework's setup owns the interior. Every `@omega.js/*` spec is an exact
 * pin at the manager's own version: the family ships lockstep, so only
 * `omega update` moves it, every target together. An existing `file:` spec
 * is never rewritten, since an existing file is never touched.
 */

const path = require('node:path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;

// The environment vocabulary is @omega.js/config's — the same three names the
// overlay files are suffixed with and every runtime's environment() answers
const { ENV_ENVIRONMENTS, envLayerFiles, targetType } = require('@omega.js/config');
// The stub is the marker template every .env writer converges onto, with
// the generated keys minted: a scaffolded .env is already converged.
const { renderEnvTemplate } = require('./env-order.js');
const { generatedEnvKeys } = require('@omega.js/config');
// The one home of each root script value: the scaffold writes what the heal mints
const { START_SCRIPT, MANAGE_SCRIPT, DEPLOY_SCRIPT } = require('./package-scripts.js');
// The marked .gitignore and .gitattributes the workspace service heals every manage
const { renderBrandGitignore } = require('./gitignore.js');
const { renderGitattributes } = require('@omega.js/devkit/gitattributes');
const { dryRunLine } = require('@omega.js/devkit/dry-run');
const { TEMPLATE_URL, carriesTemplateMarker } = require('./template-marker.js');
const { isOpen } = require('./config-flow.js');
const { formatJson } = require('@omega.js/devkit/write-json');
const { ENV_FILE } = require('@omega.js/devkit/env-file');

// The backend framework is a Cloud Functions RUNTIME dependency — the stage
// step derives dist/package.json from the target manifest's `dependencies`
// (src/dist pillar). Every other target's framework is build-time only.
const RUNTIME_DEP_TARGETS = ['backend'];

// The pin every scaffolded @omega.js/* spec carries — the manager's OWN
// version, read at run time. The family releases lockstep, so the
// manager's number IS the family's number; nothing here keeps a copy of it.
const FAMILY_VERSION = require('../../package.json').version;

// The reverse-DNS prefix every Bundle ID mints under
const BUNDLE_ID_PREFIX = 'certificates.providers.apple.bundleIdPrefix';

// The keys a target type needs beyond its own entry
const TARGET_SEEDS = {
  // demo-* ids are EMULATOR-ONLY: the emulator boots before any real project exists
  backend: (answers) => ({ 'cloud.provider': 'firebase', 'cloud.config.projectId': `demo-${answers.id}` }),
  desktop: (answers) => (answers.bundleIdPrefix ? { [BUNDLE_ID_PREFIX]: answers.bundleIdPrefix } : {}),
};

/**
 * The keys the answers' targets need and the config leaves open, as config dot-paths. A
 * fresh scaffold prints the `cloud` ones, which are always the brand's; the prefix, and
 * every key of a rerun that adds a target, goes through the one writer (config-write.js).
 *
 * @param {Object} answers - { id, bundleIdPrefix, targets: [{ name, type }] }
 * @param {Object} [config] - What the brand reads without them, its company's file included
 * @returns {Object<string, *>} Dot-path to value
 */
function targetSeeds(answers, config) {
  const seeds = Object.assign({}, ...answers.targets.map((entry) => TARGET_SEEDS[entry.type]?.(answers) ?? {}));
  return Object.fromEntries(Object.entries(seeds).filter(([dotPath]) => isOpen(config, dotPath)));
}

/**
 * Render the brand-level config/omega.json5 (fresh brands only — an existing
 * config is never regenerated). String values go through JSON.stringify, so
 * user input can't break the file.
 */
function renderOmegaConfig(answers) {
  const lines = [
    `// ${answers.name}: brand-level omega.json5, the shared config layer every target`,
    '// under targets/ inherits. Local files override any key per-surface; key presence',
    '// under `targets` = this brand supports that target. Secrets NEVER live here:',
    '// they go in the gitignored .env (the loader hard-fails on secret-shaped keys).',
    '{',
    '  brand: {',
    `    id: ${JSON.stringify(answers.id)},`,
    `    name: ${JSON.stringify(answers.name)},`,
  ];

  if (answers.description) {
    lines.push(`    description: ${JSON.stringify(answers.description)},`);
  }
  if (answers.tagline) {
    lines.push(`    tagline: ${JSON.stringify(answers.tagline)},`);
  }

  lines.push(`    url: ${JSON.stringify(answers.url)},`);
  // No address where the company names one, or where a default Pages host derives none
  if (answers.email) {
    lines.push(
      '    contact: {',
      `      email: ${JSON.stringify(answers.email)},`,
      '    },',
    );
  }
  lines.push('  },', '');

  // The ONE key that joins this brand to its company: the parent's own
  // brand.id, or "self" when this brand IS the company. Unanswered writes
  // nothing: a standalone brand carries no `company` key at all.
  if (answers.company) {
    lines.push(
      '  // The company this brand belongs to: the parent\'s brand.id ("self" when this',
      '  // brand IS the company). Its config layer, .env, hooks and signing tree resolve',
      '  // from the company/ folder in that brand\'s repo.',
      `  company: { id: ${JSON.stringify(answers.company.id)} },`,
      '',
    );
  }

  // The brand's own GitHub owner. One its company names is inherited and written
  // nowhere; with none at all, the repo service skips until `repo.owner` is set.
  if (answers.repo) {
    lines.push(
      '  // Where the brand\'s repos live: <brand.id>-omega and the rest, under this',
      '  // GitHub owner (an org or a user).',
      `  repo: { owner: ${JSON.stringify(answers.repo.owner)} },`,
      '',
    );
  }

  lines.push(
    '  // Social handles (platform: "handle"): each entry lights its footer icon, its JSON-LD sameAs entry, and a /<platform> shortlink.',
    '  socials: {},',
    '',
    '  // Theme. Unset, this brand takes its company\'s, else "classy" with the "system"',
    '  // look. Uncomment to pick its own:',
    '  // theme: {',
    '  //   id: "classy",',
    '  //   appearance: "system", // "system" | "light" | "dark"',
    '  // },',
    '',
    '  // AI translation (web /{lang}/ pages, extension _locales). Provider',
    '  // "claude" (default) rides the local Claude Code install, no API key;',
    '  // "chatgpt" needs OPENAI_API_KEY in .env. Uncomment to enable:',
    '  // translation: {',
    '  //   languages: ["es", "fr", "de"],',
    '  // },',
    '',
  );

  // Only a CUSTOMIZED admin list lands here — an inherited one (company
  // config or the built-in support@{domain} default) stays unwritten so the
  // source layer keeps owning it.
  if (answers.accountAdmins) {
    lines.push(
      '  // Managed Firebase Auth accounts (account service). Passwords never live',
      '  // here: OMEGA_ACCOUNT_PASSWORD__* env vars, config/hooks/account/password.js,',
      '  // or the generated ACCOUNT_PASSWORD_SEED.',
      '  account: {',
      '    admins: [',
    );
    for (const entry of answers.accountAdmins) {
      lines.push(`      { email: ${JSON.stringify(entry.email)}, account: ${!!entry.account}, marketing: ${!!entry.marketing} },`);
    }
    lines.push('    ],', '  },', '');
  }

  // Backend brands get a bootable cloud project out of the box: demo-* ids
  // are the emulator-only convention (never touch live Firebase), so the
  // emulator boots before any real project exists. A company can name either key.
  const { 'cloud.provider': cloudProvider, 'cloud.config.projectId': projectId } = targetSeeds(answers, answers.inherited);
  if (projectId) {
    lines.push(
      '  // Cloud project (backend target). demo-* ids are EMULATOR-ONLY: the',
      '  // emulators boot against this immediately; swap in a real Firebase project',
      '  // id at launch (the cloud service can create one).',
    );
  }
  if (cloudProvider || projectId) {
    lines.push(
      '  cloud: {',
      ...(cloudProvider ? [`    provider: ${JSON.stringify(cloudProvider)},`] : []),
      ...(projectId ? ['    config: {', `      projectId: ${JSON.stringify(projectId)},`, '    },'] : []),
      '  },',
      '',
    );
  }

  lines.push(
    '  // Payment catalog: pricing pages render THESE products (no products =',
    '  // honest empty state). Uncomment + edit to start selling; ids are',
    '  // permanent once live. Provider id fields (stripe/paypal/chargebee) are',
    '  // filled by the payment service, so leave them null. A product\'s features',
    '  // name values from the features catalog (a `usage` block makes one counted);',
    '  // tagline and popular are optional card garnish.',
    '  // features: {',
    '  //   requests: { name: "Requests", usage: {} },',
    '  // },',
    '  // payment: {',
    '  //   products: [',
    '  //     {',
    '  //       id: "premium",',
    '  //       name: "Premium",',
    '  //       type: "subscription",',
    '  //       tagline: "best for teams",',
    '  //       popular: true,',
    '  //       unitAmount: { monthly: 999, annually: 9999 }, // $9.99 and $99.99: whole numbers in the smallest unit',
    '  //       trial: { days: 14 },',
    '  //       features: { requests: 10000 },',
    '  //     },',
    '  //     { id: "launch-kit", name: "Launch Kit", type: "one-time", unitAmount: { once: 4999 } },',
    '  //   ],',
    '  // },',
    '',
  );

  lines.push(
    '  // Key = the target NAME, which is its folder under targets/; `type` says',
    '  // which framework runs there. Any shared key inside overrides it there.',
    '  targets: {',
  );

  // The key is the target NAME and the folder; its `type` says which
  // framework runs there, so `admin: { type: 'web' }` is targets/admin.
  for (const entry of answers.targets) {
    lines.push(`    ${entry.name}: { type: '${entry.type}' },`);
  }

  lines.push('  },', '}');

  return `${lines.join('\n')}\n`;
}

// The license every scaffolded manifest starts with: npm's own value
// for closed-source commercial code, and the one the extension's Firefox lane
// maps to AMO's `all-rights-reserved`. One name, root and targets alike.
const BRAND_LICENSE = 'UNLICENSED';

/**
 * Render the brand root's package.json. Its `private` field is also the ONE
 * statement of the brand's visibility: the manage walk reconciles the
 * source repo to it, and a fresh brand starts private.
 *
 * @param {object} answers - The onboard answers.
 * @returns {string} The file contents.
 */
function renderRootPackageJson(answers) {
  return formatJson({
    name: answers.id,
    private: true,
    // A REAL field, not decoration: the extension's Firefox lane sends a target's
    // license to AMO when it creates the listing, and AMO refuses an unstated
    // one. A brand that open-sources itself edits this to its SPDX id.
    license: BRAND_LICENSE,
    ...(answers.description ? { description: answers.description } : {}),
    workspaces: ['targets/*'],
    // npm scripts put node_modules/.bin on PATH, so plain `omega` (the
    // context-aware dispatcher) resolves — never the retired omega-manager name
    // `npm start` boots the dev stack (`dev` stays as its alias); the bare
    // manage cycle is `npm run manage`
    scripts: {
      start: START_SCRIPT,
      dev: START_SCRIPT,
      manage: MANAGE_SCRIPT,
      deploy: DEPLOY_SCRIPT,
    },
    // Brand-level verbs resolve @omega.js/manager FROM THE BRAND ROOT: without
    // this nothing installs it outside the monorepo and every brand-root command
    // dies. Pinned exactly: the root and every target ride ONE family version.
    devDependencies: {
      '@omega.js/manager': FAMILY_VERSION,
    },
  });
}

function renderEnvStub() {
  return renderEnvTemplate(Object.fromEntries(Object.entries(generatedEnvKeys()).map(([key, generate]) => [key, generate()])));
}

/**
 * An environment overlay stub: a header comment and NOTHING else.
 * The base `.env`
 * stays the one file that documents every key (it carries the canonical
 * placeholder list); an overlay only ever holds the handful a brand wants
 * different for one environment, so pre-listing anything here would be a second
 * inventory to drift.
 *
 * @param {string} environment - `development` | `testing` | `production`.
 * @returns {string} The file contents.
 */
function renderEnvOverlayStub(environment) {
  return [
    `# .env.${environment}: overlays .env when this brand runs in ${environment} (gitignored).`,
    '# Only the keys that differ; anything not set here falls through to .env.',
    '',
  ].join('\n');
}

function renderReadme(answers) {
  const targetList = answers.targets
    .map((entry) => {
      const framework = targetType(entry.type)?.framework;
      return `- \`targets/${entry.name}/\`: the ${entry.name} target${framework ? ` (framework: \`${framework}\`)` : ''}`;
    })
    .join('\n') || '- `targets/`: none yet (`npx omega onboard --targets=web` adds one)';

  return `# ${answers.name}

${answers.description || 'An OMEGA brand monorepo.'}

One repo, every surface of the brand. \`config/omega.json5\` is the single
source of user choices; \`omega\` reconciles every external service
to it, idempotently.

## Structure

- \`config/omega.json5\`: brand-level shared config (targets inherit + override)
${targetList}
- \`.env\`: credentials (gitignored; see the stub for every service's keys)
- \`.env.<environment>\`: the per-environment overlay (\`development\`, \`testing\`, \`production\`): only the keys that differ there
- \`.omega/\`: manager state + run output (gitignored, machine-owned)

## Next steps

1. \`npm install\`: every target gets its framework through the workspaces.
2. \`npm start\` (\`npx omega dev\`): boot the local stack. A project made from
   the [brand template](${TEMPLATE_URL}) runs both on its first \`npm start\`.
3. Fill in \`.env\` as the brand adopts external services.
4. \`npm run manage\`: reconcile everything; rerun any time.
5. Add a target later: \`npx omega onboard --targets=web,backend\` adds the ones
   this brand lacks and changes nothing else.
`;
}

function renderTargetPackageJson(answers, entry) {
  const framework = targetType(entry.type)?.framework;
  // The exact family pin: satisfied by a workspace link in-monorepo,
  // `mgr i local` pre-publish (which flips the spec to `file:`), and the npm
  // registry once @omega.js/* publish — where the pin is what keeps every
  // target on ONE framework version.
  const depKey = RUNTIME_DEP_TARGETS.includes(entry.type) ? 'dependencies' : 'devDependencies';

  // version + author: electron-builder hard-requires version and warns on
  // author, so every target gets both
  return formatJson({
    name: `${answers.id}-${entry.name}`,
    version: '0.0.1',
    author: answers.name,
    private: true,
    license: BRAND_LICENSE,
    description: `${answers.name} ${entry.name} target`,
    ...(framework ? { [depKey]: { [framework]: FAMILY_VERSION } } : {}),
  });
}

/**
 * Build the scaffold plan for a brand.
 *
 * @param {Object} answers - { id, name, description, tagline, url, email, targets: [{ name, type }],
 *   inherited? (what the brand reads before it answers anything, whose keys its file never repeats) }
 * @returns {Array<{ path: string, contents: string }>} - Brand-root-relative file plan
 */
function buildScaffoldPlan(answers) {
  const plan = [
    { path: 'config/omega.json5', contents: renderOmegaConfig(answers) },
    { path: 'package.json', contents: renderRootPackageJson(answers) },
    { path: '.gitignore', contents: renderBrandGitignore() },
    { path: '.gitattributes', contents: renderGitattributes() },
    { path: ENV_FILE, contents: renderEnvStub() },
    // The overlay is the last, strongest, file envLayerFiles names
    ...ENV_ENVIRONMENTS.map((environment) => ({ path: envLayerFiles(ENV_FILE, environment).at(-1), contents: renderEnvOverlayStub(environment) })),
    { path: 'README.md', contents: renderReadme(answers) },
  ];

  // The target NAME is its folder; its `type` names the framework
  for (const entry of answers.targets) {
    plan.push({ path: `targets/${entry.name}/package.json`, contents: renderTargetPackageJson(answers, entry) });
  }

  return plan;
}

/**
 * Write a scaffold plan with fill-missing semantics: files that already
 * exist are never touched (rerunning onboard converges instead of clobbering).
 * The one exception is a file carrying the template marker, which the
 * generated file replaces.
 *
 * @param {string} brandRoot - Absolute brand root to scaffold into
 * @param {Array<{ path, contents }>} plan - From buildScaffoldPlan()
 * @param {Object} [options] - { dryRun }: plan only, zero writes
 * @returns {{ created: string[], kept: string[], replaced: string[], planned: string[] }}
 */
function applyScaffoldPlan(brandRoot, plan, { dryRun = false } = {}) {
  const created = [];
  const kept = [];
  const replaced = [];
  const planned = [];

  for (const file of plan) {
    const destination = path.join(brandRoot, file.path);
    const exists = jetpack.exists(destination);
    const takeover = exists && carriesTemplateMarker(destination);

    if (exists && !takeover) {
      kept.push(file.path);
      continue;
    }

    if (dryRun) {
      planned.push(file.path);
      continue;
    }

    jetpack.write(destination, file.contents);
    (takeover ? replaced : created).push(file.path);
  }

  return { created, kept, replaced, planned };
}

/**
 * Print what a plan did: the one rendering of created/kept/replaced/planned,
 * shared by every scaffolding verb (onboard's brand plan, company init's).
 */
function printPlanResults({ created, kept, replaced, planned }) {
  for (const file of planned) {
    console.log(`  ${chalk.dim(dryRunLine(`create ${file}`))}`);
  }
  for (const file of created) {
    console.log(`  ${chalk.green('✓')} created ${chalk.cyan(file)}`);
  }
  for (const file of replaced) {
    console.log(`  ${chalk.green('✓')} replaced ${chalk.cyan(file)} ${chalk.dim('(the template\'s copy)')}`);
  }
  for (const file of kept) {
    console.log(`  ${chalk.dim('•')} kept ${chalk.dim(file)} ${chalk.dim('(exists)')}`);
  }
}

module.exports = { buildScaffoldPlan, applyScaffoldPlan, printPlanResults, targetSeeds, BUNDLE_ID_PREFIX };
