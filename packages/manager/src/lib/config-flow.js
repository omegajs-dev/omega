/**
 * Config-landing flows: ask for a missing config value, by selection from an API
 * list or by paste, and land it in the omega.json5 it belongs in (config-write.js)
 * AND in the in-memory brandConfig, so the rest of the run sees it. A headless or
 * dry run gets null back and the service keeps its clean skip.
 *
 * The tri-state rule: a missing or null value means ASK, `false` at the path or
 * any ancestor section means the user OPTED OUT (never prompt or warn again),
 * and any other value means USE IT (docs/manager/index.md § The setup contract).
 */
const chalk = require('chalk').default;
const { setAtPath, getAtPath, resolvedBrandHost } = require('@omega.js/config');
const { onUnlessOff } = require('@omega.js/config/env-when');
const { input, select, isInteractive, openOrPrint } = require('@omega.js/devkit/prompt');
const { writeBrandConfig, configHome, writtenConfig } = require('./config-write.js');
const { canPrompt } = require('./run-gates.js');

const CREATE_NEW = '__CREATE_NEW__';
const OPT_OUT = '__OPT_OUT__';

/**
 * Read a dot-notation path for the tri-state standard: opted out when
 * config's switch rule (onUnlessOff: `false` at the path or any ancestor
 * section) reads it off, else the value there (undefined when missing).
 */
function readTriState(obj, path) {
  if (!onUnlessOff(path)(obj)) {
    return { optedOut: true, value: undefined };
  }
  return { optedOut: false, value: getAtPath(obj, path) };
}

/**
 * Whether a config leaves a path for somebody else to answer: no value there (a null
 * placeholder is none), and no `false` at it or above it.
 *
 * @param {Object|null|undefined} config - A config, or the merge of several
 * @param {string} path - Dot path
 * @returns {boolean}
 */
function isOpen(config, path) {
  const { optedOut, value } = readTriState(config, path);
  return !optedOut && (value === undefined || value === null);
}

/**
 * Whether the brand's own config/omega.json5 or its company's holds a dot path,
 * whatever the merged config says: the one way to tell a schema default from an answer.
 *
 * @param {Object} context - Service context (brandRoot, and companyConfig, the company's file)
 * @param {string} path - Dot path
 * @returns {boolean}
 */
function isAuthored(context, path) {
  return [writtenConfig(context.brandRoot), context.companyConfig].some((config) => getAtPath(config, path) !== undefined);
}

/**
 * Whether an item's display name fuzzily matches the brand (id, name, or
 * domain, ignoring case/spaces/hyphens, and dots for the domain): those sort
 * to the top of lists.
 */
function matchesBrand(itemName, brand) {
  if (!brand) {
    return false;
  }

  const joined = (domain) => domain.replace(/[.-]/g, '');

  const brandId = (brand.id || '').toLowerCase().replace(/-/g, '');
  const brandName = (brand.name || '').toLowerCase().replace(/\s+/g, '');
  const brandHost = joined(resolvedBrandHost({ brand }));
  const name = itemName.toLowerCase().replace(/[\s-]/g, '');

  return Boolean(
    (brandId && (name.includes(brandId) || brandId.includes(name)))
    || (brandName && (name.includes(brandName) || brandName.includes(name)))
    || (brandHost && joined(name).includes(brandHost)),
  );
}

/**
 * Build a select() choices array from API items: "create new", the default item
 * (cursor lands there), brand matches, then the rest alphabetically.
 * @param {Array} items - Raw API items
 * @param {Object} brand - brandConfig.brand (for match sorting)
 * @param {Object} spec
 * @param {Function} [spec.getName] - item → display name
 * @param {Function} [spec.getValue] - item → choice value
 * @param {*} [spec.defaultValue] - Value whose item sorts to the top
 * @param {string} [spec.createNewLabel] - Adds a "+ Create new …" choice
 * @returns {{ choices: Array, defaultValue: * }} - defaultValue resolved for select()
 */
function sortChoicesForBrand(items, brand, spec = {}) {
  const { getName, getValue, defaultValue, createNewLabel } = spec;
  const nameOf = (item) => (getName ? getName(item) : String(item));
  const valueOf = (item) => (getValue ? getValue(item) : item);
  const isDefault = (item) => defaultValue !== undefined && defaultValue !== null && valueOf(item) === defaultValue;

  const sorted = [...items].sort((a, b) => {
    const aMatches = matchesBrand(nameOf(a), brand);
    const bMatches = matchesBrand(nameOf(b), brand);
    if (aMatches !== bMatches) {
      return aMatches ? -1 : 1;
    }
    if (isDefault(a) !== isDefault(b)) {
      return isDefault(a) ? -1 : 1;
    }
    return nameOf(a).toLowerCase().localeCompare(nameOf(b).toLowerCase());
  });

  const defaultItem = sorted.find(isDefault) || null;
  const choices = [];

  if (createNewLabel) {
    choices.push({ name: `+ Create new ${createNewLabel}`, value: CREATE_NEW });
  }
  if (defaultItem) {
    choices.push({ name: nameOf(defaultItem), value: valueOf(defaultItem) });
  }
  for (const item of sorted) {
    if (item === defaultItem) {
      continue;
    }
    choices.push({ name: nameOf(item), value: valueOf(item) });
  }

  // Cursor: the default item when given, else the best real item (the
  // brand match after sorting) — never "+ Create new" by accident
  const cursorItem = defaultItem || sorted[0] || null;

  return { choices, defaultValue: cursorItem ? valueOf(cursorItem) : undefined };
}

/**
 * Land a value: write it into the omega.json5 it belongs in (comment-preserving)
 * and patch the in-memory brandConfig so the rest of the run sees it.
 */
function landValue(context, path, value) {
  writeBrandConfig(context, { [path]: value });
  setAtPath(context.brandConfig, path, value);
}

/**
 * The Yes / Skip / Disable gate every setup ask leads with, the ONE home of that
 * wording. "Disable" lands `false` at disablePath and says where to delete it.
 *
 * @param {Object} context - Service context
 * @param {Object} spec
 * @param {string} spec.label - Human name ("Meta Pixel", "GA4 property")
 * @param {string[]} [spec.instructions] - Numbered guidance lines
 * @param {string} spec.disablePath - Where Disable writes `false`
 * @returns {Promise<'yes'|'skip'|'disable'>} - The chosen outcome
 */
async function confirmSetup(context, spec) {
  const { label, instructions, disablePath } = spec;
  const brandName = context.brandConfig.brand?.name || context.brandId;

  console.log(`    ${chalk.yellow('!')} ${label} not configured for ${chalk.cyan(brandName)}`);
  for (const line of instructions || []) {
    console.log(`        ${line}`);
  }

  const action = await select({
    message: 'Set up now?',
    choices: [
      { name: 'Yes', value: 'yes' },
      { name: 'Skip for now', value: 'skip' },
      { name: 'Disable (stop prompting)', value: 'disable' },
    ],
    default: 'yes',
    yes: 'yes',
    env: context.options?.env,
  });

  if (action === 'disable') {
    landValue(context, disablePath, false);
    console.log(`    ${chalk.yellow('!')} ${label} disabled in omega.json5 (${disablePath}: false; delete the line to be asked again)`);
  }

  return action;
}

/**
 * Selection flow: list items from the API, pick one (or create new via
 * API handler / browser + refresh). Returns the picked value or null.
 */
async function runSelection(context, spec) {
  const { label, choices: listItems, getName, getValue, defaultValue, createNew } = spec;
  const env = context.options?.env;

  const items = await listItems(context);
  const built = sortChoicesForBrand(items, context.brandConfig.brand, {
    getName,
    getValue,
    defaultValue,
    createNewLabel: createNew ? (createNew.label || label) : null,
  });

  // Inline opt-out (tri-state): picking it lands `false` — resolveConfigValue
  // handles the landing so this stays a pure selection
  if (spec.optOut) {
    built.choices.push({ name: spec.optOut.label || `No ${label}, don't ask again`, value: OPT_OUT });
  }

  const picked = await select({
    message: spec.message || `Select ${label}:`,
    choices: built.choices,
    default: built.defaultValue,
    env,
  });

  if (picked !== CREATE_NEW) {
    return picked;
  }

  // Create new via API handler
  if (createNew.handler) {
    console.log(`    ${chalk.dim('→')} Creating new ${createNew.label || label}...`);
    const value = await createNew.handler(context);
    // Null: nothing was made, and the refused change said so itself
    if (value !== null) console.log(`    ${chalk.green('✓')} Created`);
    return value;
  }

  // Create new via browser, then re-list or paste back
  console.log(`    ${chalk.dim('→')} Opening browser to create a new ${createNew.label || label}...`);
  console.log(`    ${chalk.dim('→')} URL: ${chalk.cyan(createNew.url)}`);
  await openOrPrint(createNew.url, { env, write: (line) => console.log(line), indent: '    ' });
  await input({ message: 'Press ENTER when done...', env });

  if (createNew.refreshChoices) {
    console.log(`    ${chalk.dim('→')} Refreshing list...`);
    const fresh = await listItems(context);
    const rebuilt = sortChoicesForBrand(fresh, context.brandConfig.brand, { getName, getValue, defaultValue });
    return select({
      message: `Select the new ${createNew.label || label}:`,
      choices: rebuilt.choices,
      default: rebuilt.defaultValue,
      env,
    });
  }

  return input({ message: `Enter the ${createNew.label || label} you just created:`, env });
}

/**
 * Entry flow: open the dashboard and take a pasted-back value. An array of
 * entries asks each in turn, and `spec.getValue` turns the answers into the
 * one value that lands.
 */
async function runEntry(context, spec) {
  const env = context.options?.env;
  const answers = [];

  for (const { url, message, validate } of [].concat(spec.entry)) {
    if (url) {
      await openOrPrint(url, { env, write: (line) => console.log(line), indent: '    ' });
    }

    const value = await input({
      message,
      validate: validate || ((val) => (val?.trim() ? true : 'Required')),
      env,
    });
    answers.push(value.trim());
  }

  return Array.isArray(spec.entry) ? spec.getValue(answers) : answers[0];
}

/**
 * Resolve a config value and land it in omega.json5. Returns what is there, or null without
 * asking when it or an ancestor is `false` or the run cannot prompt, or when the user skips.
 * @param {object} context - Service context (brandConfig, brandRoot, options with the run's `env`)
 * @param {object} spec - `path` (the dot path the value lands at), `disablePath` (where Disable writes `false`, default `path`), `label`, `instructions`
 * @param {boolean} [spec.gate] - false skips the Yes/Skip/Disable gate (a chained ask)
 * @param {Function} [spec.holdSave] - (save) => takes over the save of the answer, for one that counts only once another thing is made
 * @param {Function} [spec.choices] - Selection mode, with `getName`, `getValue`, `defaultValue`, `createNew`, `optOut`
 * @param {object|object[]} [spec.entry] - Paste-back mode (an array asks each, `getValue` joins)
 * @param {Function} [spec.present] - value → whether it answers, `false` included (an empty pick or list is none)
 * @returns {Promise<*>} The landed value, or null (undefined and null in config never answer)
 */
async function resolveConfigValue(context, spec) {
  const { path, label } = spec;
  const disablePath = spec.disablePath || path;

  const parent = path.slice(0, Math.max(path.lastIndexOf('.'), 0));
  if (parent && readTriState(context.brandConfig, parent).optedOut) {
    return null;
  }

  // readTriState folds the path's own `false` into optedOut
  const { optedOut, value: current } = readTriState(context.brandConfig, path);
  const existing = optedOut ? false : current;
  if (existing === false && !spec.present) {
    return null;
  }
  if (existing !== undefined && existing !== null && (!spec.present || spec.present(existing))) {
    return existing;
  }

  if (!canPrompt(context.options)) {
    // A terminal that cannot prompt is a dry run
    const rerun = isInteractive({ env: context.options?.env }) ? 'run manage without --dry-run' : 'run manage in a terminal';
    console.log(`    ${chalk.dim(`→ Set ${path} in ${configHome(context, path).place}, or ${rerun} to answer`)}`);
    return null;
  }

  if (spec.gate !== false) {
    const action = await confirmSetup(context, {
      label,
      instructions: spec.instructions,
      disablePath,
    });
    if (action !== 'yes') {
      return null;
    }
  }

  const value = spec.choices
    ? await runSelection(context, spec)
    : await runEntry(context, spec);

  if (value === undefined || value === null || value === '') {
    return null;
  }

  const optsOut = value === OPT_OUT;
  const save = () => {
    landValue(context, optsOut ? disablePath : path, optsOut ? false : value);
    if (optsOut) {
      console.log(`    ${chalk.yellow('!')} ${label}: opted out (${disablePath}: false; delete the line to be asked again)`);
    }
  };

  if (spec.holdSave) {
    spec.holdSave(save);
  } else {
    save();
  }

  return optsOut ? null : value;
}

module.exports = {
  resolveConfigValue,
  confirmSetup,
  readTriState,
  isOpen,
  isAuthored,
  sortChoicesForBrand,
  landValue,
};
