/**
 * The one delivery renderer: every workflow secrets block, bake list and
 * push-secrets set, derived from the env schema's `delivery` field (the three
 * modes: docs/shared/config.md § The env schema). Lists carry the `.env` name,
 * which GitHub and the run hold; only the bake list carries the name a target's
 * code reads (`deliveredName`). `machineLocal` keys never appear in one.
 * Keys the schema cannot name (a `match` family member, a consumer's own key) come from
 * the target's composed production `values`; a custom key travels in the target's file
 * mode. Every list comes out of one primitive, `deliveredKeys`, so a workflow, push-secrets
 * and the backend's `.env` writer never disagree. No `values` means the schema half alone.
 * Every function takes an optional `schema` (a test fixture); the default is the real one.
 */

const { ENV_SCHEMA, envSchemaEntry } = require('./env-schema.js');

// Keys a generated workflow's own `env:` block already declares. The generated
// block never restates one (a repeated YAML mapping key is invalid) — they are
// still PUBLISHED, they just aren't re-rendered.
const WORKFLOW_OWNED_KEYS = ['GH_TOKEN', 'CLOUDFLARE_TOKEN', 'NODE_VERSION', 'NODE_ENV'];

// Rendered in place of the block when a target delivers nothing, so the
// generated region is always a valid, self-explaining line of YAML.
const EMPTY_BLOCK = '# (no CI-delivered keys for this target: the next omega verb regenerates this block)';

// What a target's generated workflow carries in the runner env. The default is `ci` plus
// `bake` (a bake is injected before it is baked). The BACKEND adds `env`: its artifact
// ships a composed `.env`, and the runner has no brand checkout to compose one from, so
// the workflow WRITES that file from the runner env.
const WORKFLOW_MODES = {
  backend: ['env', 'ci', 'bake'],
};

const DEFAULT_WORKFLOW_MODES = ['ci', 'bake'];

/**
 * The mode a key the schema does not declare travels in, per target: the
 * target's own FILE mode where it has one (backend, whose workflow writes the
 * `.env` its upload ships with), the runner env everywhere else.
 *
 * A custom key declares no delivery, so it takes the channel its target
 * already uses for the keys it composes. A packaged app carries no `.env`, so
 * there is nothing on web, desktop or the extension for a file mode to mean.
 *
 * @param {string} target - Target name.
 * @returns {string} `'env'` or `'ci'`.
 */
function customDeliveryMode(target) {
  return (WORKFLOW_MODES[target] || DEFAULT_WORKFLOW_MODES).includes('env') ? 'env' : 'ci';
}

/**
 * The name a target's code reads a key under: its `deliverAs`, or else the key itself.
 * A composed env and a build's env hold a value under this name, never the `.env` one.
 *
 * @param {string} key - The key's `.env` name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries (default: the real schema).
 * @returns {string} The env var name.
 */
function deliveredName(key, { schema = ENV_SCHEMA } = {}) {
  return envSchemaEntry(key, schema)?.deliverAs || key;
}

/**
 * The keys the schema names for a target in the given modes, sorted and deduplicated.
 * The publicAtRest gate lives here, so EVERY lane that walks a baking entry refuses a
 * `secret: true` key that does not declare it.
 *
 * @param {string} target - Target name ('web', 'backend', 'desktop', …).
 * @param {string[]} modes - The delivery modes to collect.
 * @param {object[]} schema - Env schema entries.
 * @returns {string[]} `.env` names.
 * @throws {Error} When a bake carries a secret with no `publicAtRest`.
 */
function declaredKeys(target, modes, schema) {
  const names = new Set();

  for (const entry of schema) {
    const mode = entry.delivery && entry.delivery[target];
    if (!mode) continue;

    if (mode === 'bake' && entry.secret && !entry.publicAtRest) {
      throw new Error(`${entry.name || entry.match}: bakes into the ${target} artifact but declares no publicAtRest — a secret can never ride a shipped build`);
    }

    if (!modes.includes(mode)) continue;
    if (!entry.name) continue;
    if (entry.machineLocal) continue;

    names.add(entry.name);
  }

  return [...names].sort();
}

// GitHub's own rule for a secret name: letters, digits and underscores, never
// leading with a digit. A composed key that breaks it is refused by name.
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The ONE delivered key set every list in this file derives from: the schema's named
 * deliveries, plus the composed keys the schema cannot name (a `match` family member, a
 * custom key). What a composed set never adds: docs/shared/config.md § The env schema.
 * @param {string} target - Target name ('web', 'backend', …).
 * @param {string[]} modes - The delivery modes to collect.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries (default: the real schema).
 * @param {Object<string, string>} [options.values] - Composed production values; only names are read.
 * @returns {string[]} `.env` names, sorted.
 * @throws {Error} When a composed name is not one GitHub can hold as a secret.
 */
function deliveredKeys(target, modes, { schema = ENV_SCHEMA, values = null } = {}) {
  const declared = declaredKeys(target, modes, schema);
  if (!values) return declared;

  const names = new Set(declared);
  const composedNames = new Set(declared.map((key) => deliveredName(key, { schema })));
  const customMode = customDeliveryMode(target);

  for (const key of Object.keys(values)) {
    if (composedNames.has(key)) continue;

    const entry = envSchemaEntry(key, schema);

    if (entry) {
      // A fixed name is the walk above's business, whatever it decided.
      if (entry.name) continue;
      if (entry.machineLocal) continue;
      if (!modes.includes(entry.delivery && entry.delivery[target])) continue;
      names.add(key);
      continue;
    }

    if (!modes.includes(customMode)) continue;
    if (WORKFLOW_OWNED_KEYS.includes(key)) continue;
    // GitHub REFUSES an Actions secret whose name starts with GITHUB_ (the prefix is the
    // runner's own), so publishing one would fail the deploy precheck. A brand .env
    // carrying GITHUB_TOKEN is a plausible typo for GH_TOKEN.
    if (key.startsWith('GITHUB_')) continue;
    // dotenv reads `[\w.-]+` as a key, so a brand `.env` can carry a name
    // GitHub's secret API refuses outright (`ACME.WEBHOOK`). Delivering it
    // would render a workflow line nothing can resolve and fail the publish
    // three layers from the typo, so it fails HERE, by name.
    if (!SECRET_NAME.test(key)) {
      throw new Error(`${key}: a delivered env key must be a GitHub secret name (${SECRET_NAME.source.replace(/^\^|\$$/g, '')}), so rename it in the target's .env`);
    }
    names.add(key);
  }

  return [...names].sort();
}

/**
 * The keys a target's generated workflow needs in the runner env: every `ci`
 * delivery, plus every `bake` (a bake is injected before it is baked).
 *
 * @param {string} target - Target name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries (default: the real schema).
 * @returns {string[]} `.env` names, sorted.
 */
function workflowSecretKeys(target, { schema = ENV_SCHEMA, values = null } = {}) {
  return deliveredKeys(target, WORKFLOW_MODES[target] || DEFAULT_WORKFLOW_MODES, { schema, values });
}

/**
 * The keys the workflow writes into the target's `.env`, which the stage composes the
 * artifact's own from: every `env` delivery, and ONLY those. A `ci` key (the deploy
 * credential, the license key) is deliberately not here: the shipped artifact must never
 * carry it. `artifactEnvValues` applies the same rule to the stage's composer.
 *
 * @param {string} target - Target name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries.
 * @returns {string[]} `.env` names, sorted.
 */
function envFileKeys(target, { schema = ENV_SCHEMA, values = null } = {}) {
  return deliveredKeys(target, ['env'], { schema, values });
}

/**
 * Composed env values, narrowed to what a target's shipped artifact may carry:
 * everything the composer resolved, minus every key the schema delivers to this
 * target as `ci`. `composeTargetEnv` (env.js) resolves the `ci` values too, because the
 * secrets publisher needs them, so the `.env` written INTO an artifact is narrowed here.
 *
 * @param {string} target - Target name.
 * @param {Object<string, string>} values - The composed values.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries.
 * @returns {Object<string, string>} A new map, runner-only keys removed.
 */
function artifactEnvValues(target, values, { schema = ENV_SCHEMA } = {}) {
  const runnerOnly = new Set(deliveredKeys(target, ['ci'], { schema }).map((key) => deliveredName(key, { schema })));
  const shipped = {};

  for (const [key, value] of Object.entries(values)) {
    if (runnerOnly.has(key)) continue;
    shipped[key] = value;
  }

  return shipped;
}

/**
 * The keys a target's build writes INTO its shipped artifact — what a packaged
 * app carries because it runs with no .env. Every one is public at rest.
 *
 * @param {string} target - Target name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries.
 * @returns {string[]} The names the bundled code reads them under, sorted.
 */
function bakeKeys(target, { schema = ENV_SCHEMA } = {}) {
  return deliveredKeys(target, ['bake'], { schema }).map((key) => deliveredName(key, { schema })).sort();
}

/**
 * The repo Actions secrets a push-secrets publisher sends for a target: the
 * same set the workflow consumes (a secret CI never reads has no business in
 * the repo, and a key the workflow injects must exist as one). Workflow-owned
 * names are included — the template's `${{ secrets.GH_TOKEN }}` needs the
 * secret to exist even though the generated block never restates it.
 *
 * @param {string} target - Target name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries.
 * @returns {string[]} `.env` names, sorted.
 */
function publishSecretKeys(target, options) {
  return workflowSecretKeys(target, options);
}

/**
 * Render a workflow's generated env block: one `KEY: ${{ secrets.KEY }}` line
 * per CI-delivered key, sorted (a deterministic block re-renders
 * byte-identical, so a scaffold's idempotency check reports no write). Lines
 * join at `indent`; the template's token supplies the first line's.
 *
 * @param {string} target - Target name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries.
 * @param {string} [options.indent] - The token's indent (default two spaces).
 * @returns {string} The block body (no leading indent).
 */
function renderSecretsBlock(target, { schema = ENV_SCHEMA, indent = '  ', values = null } = {}) {
  const lines = workflowSecretKeys(target, { schema, values })
    .filter((key) => !WORKFLOW_OWNED_KEYS.includes(key))
    .map((key) => `${key}: \${{ secrets.${key} }}`);

  return lines.length ? lines.join(`\n${indent}`) : EMPTY_BLOCK;
}

/**
 * The KEY NAMES a workflow writes its target's `.env` from, as a JSON array
 * ready to drop into the template's writer step. NAMES only, never `KEY="$KEY"` lines:
 * in a shell heredoc a value carrying a NEWLINE injects a key of its own, so the step
 * reads each name out of the runner env and writes through `serializeEnv` (env.js).
 *
 * @param {string} target - Target name.
 * @param {object} [options]
 * @param {object[]} [options.schema] - Env schema entries.
 * @returns {string} A JSON array of names, sorted (`[]` when the target ships no .env).
 */
function renderEnvFileKeys(target, { schema = ENV_SCHEMA, values = null } = {}) {
  return JSON.stringify(envFileKeys(target, { schema, values }));
}

module.exports = {
  WORKFLOW_OWNED_KEYS,
  deliveredName,
  deliveredKeys,
  workflowSecretKeys,
  envFileKeys,
  artifactEnvValues,
  bakeKeys,
  publishSecretKeys,
  renderSecretsBlock,
  renderEnvFileKeys,
};
