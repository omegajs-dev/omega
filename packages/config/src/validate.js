/**
 * Schema-driven validation for resolved omega.json5 configs. runSchema walks
 * the rules (required/type/itemType/match/itemMatch/enum/itemEnum, the value checks
 * only on a PRESENT value; schema.js has the rule format). validateConfig() adds the
 * target's refinements, the sections that must hold an object, the `targets`
 * sanity (each key a dir-safe NAME, each entry a known `type`), `repo` and
 * web-only `hosting`, the brand's own authDomain, the currency, the price and feature shapes,
 * each connection provider's `max`, each collection under `records`, each desktop `protocols`
 * entry, each app at Apple, a line that takes the unsubscribe groups away, and secret-shaped
 * keys. The schema is STRICT: a path no rule declares is an error, naming `omega migrate`, the
 * one code that knows an old name.
 */

const { isDeepStrictEqual } = require('node:util');

const { appleAppErrors } = require('./apple-apps.js');
const { TARGETS, assertTargetType, SHARED_SCHEMA, TARGET_SCHEMAS, isCustomTargetEntry, backendProjectType } = require('./schema.js');
const { findSecretKeys } = require('./secrets.js');
const { keyPath, itemPath, getAtPath, offAt } = require('./paths.js');
const { CLIENT_FACT_KEYS } = require('./client-config.js');
const { RESOLVED_COMPANY_KEYS } = require('./company.js');
const { isPlainObject } = require('./merge.js');
const { TARGET_NAME_PATTERN, TARGET_TYPES, brandHost } = require('./targets.js');
const { REPO_PROVIDERS, HOSTING_PROVIDERS } = require('./repo.js');
const { COLLECTIONS } = require('./records.js');
const { isDemoProject } = require('./demo.js');
const { isCountedFeature } = require('@omega.js/account/features');
const { currencyDigits, toUnitAmount, moneyText } = require('./amounts.js');
const { TWO_SHAPES_ERROR, hasTwoShapes } = require('./offer-shape.js');
const { SUBSCRIPTION_CADENCES } = require('./payment-cadences.js');
const { resolvedBrandHost } = require('./brand-host.js');
const { hasSwitch } = require('./switches.js');

// Seven with three digits, which are on no payment service's list, and the two Stripe
// counts with two digits they do not have
const UNSOLD_CURRENCIES = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND', 'ISK', 'UGX'];

// Firebase's own default authDomain shape: a third-party host by definition
const FIREBASE_AUTH_DOMAIN = /\.firebaseapp\.com$/;

// The company facts the loader fills: a staged compose output carries them on
// purpose, and the loader refuses a TYPED one in a brand or company file.
const RESOLVED_PATHS = RESOLVED_COMPANY_KEYS.map((key) => `company.${key}`);

// The build facts a surface bakes AFTER the load: declared only for
// `decorated: true`, the re-validation of a baked config (a desktop boot).
const BUILD_FACT_PATHS = CLIENT_FACT_KEYS;

function isPresent(v) {
  if (v == null) return false;
  if (typeof v === 'string' && v.length === 0) return false;
  if (Array.isArray(v) && v.length === 0) return false;
  if (isPlainObject(v) && Object.keys(v).length === 0) return false;
  return true;
}

/**
 * Whether a value is of a rule's type ('|' unions allowed: 'string|boolean').
 * @param {*} value
 * @param {string} types - A rule's `type` or `itemType`.
 * @returns {boolean}
 */
function hasType(value, types) {
  return types.split('|').some((type) => {
    switch (type) {
      case 'string':  return typeof value === 'string';
      case 'boolean': return typeof value === 'boolean';
      case 'number':  return typeof value === 'number' && Number.isFinite(value);
      case 'integer': return Number.isInteger(value);
      case 'array':   return Array.isArray(value);
      case 'object':  return isPlainObject(value);
      default:        return true;
    }
  });
}

/**
 * The one line a value of the wrong type prints.
 * @param {string} path - The value's config path, a list position in brackets.
 * @param {*} value
 * @param {string} expected - The type or union the rule names.
 * @returns {string}
 */
function wrongTypeLine(path, value, expected) {
  const got = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

  return `config.${path} has wrong type: got ${got}, expected ${expected}`;
}

/**
 * Walk a config object against a schema array and collect human-readable errors.
 * @param {object} config - The (resolved) config object.
 * @param {object[]} schema - Rule array in the schema.js entry format.
 * @returns {string[]} Errors; empty when the config passes.
 */
function runSchema(config, schema) {
  const errors = [];

  for (const rule of schema) {
    const value = getAtPath(config, rule.path);
    const present = isPresent(value);

    // ─── Required check ─────────────────────────────────────────────────────
    let isRequired = false;
    if (typeof rule.required === 'function') {
      // A throwing required() is a broken first-party schema rule — report
      // it loud instead of silently treating the field as optional
      try { isRequired = !!rule.required(config); }
      catch (e) {
        errors.push(`config.${rule.path} required() threw: ${e.message}`);
        continue;
      }
    } else {
      isRequired = !!rule.required;
    }

    if (!present) {
      if (isRequired) {
        const why = rule.description ? ` — ${rule.description}` : '';
        errors.push(`config.${rule.path} is required${why}`);
      } else if (value === null && rule.nullable === false) {
        errors.push(wrongTypeLine(rule.path, value, rule.type));
      }
      // Absent + not required → nothing else to check.
      continue;
    }

    // ─── Short form: `false` turns off a section with its own `enabled` rule ─
    if (value === false && hasSwitch(schema, rule.path)) continue;

    // ─── Type check ─────────────────────────────────────────────────────────
    if (rule.type && !hasType(value, rule.type)) {
      errors.push(wrongTypeLine(rule.path, value, rule.type));
      continue;          // skip secondary checks if the type is wrong
    }

    // ─── Item type check (arrays): one line per item, at its position ───────
    if (rule.itemType && Array.isArray(value)) {
      value.forEach((item, index) => {
        if (!hasType(item, rule.itemType)) errors.push(wrongTypeLine(itemPath(rule.path, index), item, rule.itemType));
      });
    }

    // ─── Min check (numbers) ────────────────────────────────────────────────
    if (typeof rule.min === 'number' && typeof value === 'number' && value < rule.min) {
      const why = rule.description ? ` — ${rule.description}` : '';
      errors.push(`config.${rule.path} ${value} is below the minimum ${rule.min}${why}`);
    }

    // ─── Max check (numbers) ────────────────────────────────────────────────
    if (typeof rule.max === 'number' && typeof value === 'number' && value > rule.max) {
      const why = rule.description ? ` — ${rule.description}` : '';
      errors.push(`config.${rule.path} ${value} is above the maximum ${rule.max}${why}`);
    }

    // ─── Match check (strings) ──────────────────────────────────────────────
    if (rule.match && typeof value === 'string' && !rule.match.test(value)) {
      const why = rule.description ? ` — ${rule.description}` : '';
      errors.push(`config.${rule.path} "${value}" does not match expected pattern ${rule.match}${why}`);
    }

    // ─── Item match check (arrays): one line per item, at its position ──────
    if (rule.itemMatch && Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item !== 'string' || rule.itemMatch.test(item)) return;
        const why = rule.description ? `: ${rule.description}` : '';
        errors.push(`config.${itemPath(rule.path, index)} "${item}" does not match expected pattern ${rule.itemMatch}${why}`);
      });
    }

    // ─── Enum check ─────────────────────────────────────────────────────────
    if (rule.enum && !rule.enum.includes(value)) {
      errors.push(`config.${rule.path} "${value}" is not allowed — must be one of [${rule.enum.join(', ')}]`);
    }

    // ─── Item enum check (arrays) ───────────────────────────────────────────
    // A LIST of allowed values (the extension's AMO categories): every member
    // is named on its own line, so one bad slug in a good list is the one the
    // error points at.
    if (rule.itemEnum && Array.isArray(value)) {
      for (const item of value) {
        if (!rule.itemEnum.includes(item)) {
          errors.push(`config.${rule.path} "${item}" is not allowed: must be one of [${rule.itemEnum.join(', ')}]`);
        }
      }
    }
  }

  return errors;
}

/**
 * A section no rule names itself, only its keys (`node`, with a rule for
 * `node.toolchain`), holds an object. Any other value would drop every key below
 * it without a word. `false` is left to the section's reader: some take it as off.
 *
 * @param {object} config - The resolved config object.
 * @param {object[]} schema - Rule array in the schema.js entry format.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateSections(config, schema) {
  const ruled = new Set(schema.map((rule) => rule.path));
  const sections = new Set([...ruled].flatMap((path) => {
    const keys = path.split('.');
    return keys.slice(1).map((key, index) => keys.slice(0, index + 1).join('.'));
  }));

  return [...sections]
    .filter((path) => !ruled.has(path))
    .map((path) => [path, getAtPath(config, path)])
    .filter(([, value]) => isPresent(value) && value !== false && !isPlainObject(value))
    .map(([path, value]) => wrongTypeLine(path, value, 'object'));
}

/**
 * The repo block and the hosting key.
 *
 * A `repo` block with no usable owner fails loudly here, because every derivation would
 * otherwise answer null and each reader would skip in its own quiet way. `hosting` on a
 * target that is not web is a statement nothing reads, so it fails too.
 *
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateRepo(config) {
  const errors = [];
  const repo = config ? config.repo : undefined;

  if (isPlainObject(repo)) {
    if (repo.provider !== undefined && !REPO_PROVIDERS.includes(repo.provider)) {
      errors.push(`config.repo.provider ${JSON.stringify(repo.provider)} is not a host OMEGA builds for: one of [${REPO_PROVIDERS.join(', ')}]`);
    }

    if (typeof repo.owner !== 'string' || !repo.owner.trim()) {
      errors.push(
        'config.repo.owner is required when the repo block is present: it is the GitHub owner every repo the brand owns lives under '
        + '(`<brand.id>-omega`, `<brand.id>-releases`, `<brand.id>-<web target>`), and no repo name is configurable anywhere',
      );
    }
  }

  const targets = config ? config.targets : undefined;
  if (!isPlainObject(targets)) return errors;

  Object.entries(targets).forEach(([name, entry]) => {
    if (!isPlainObject(entry) || entry.hosting === undefined) return;

    if (entry.type !== 'web') {
      errors.push(`config.targets.${name}.hosting is a web-target key: a ${JSON.stringify(entry.type)} target has no built site to serve`);
      return;
    }

    const provider = isPlainObject(entry.hosting) ? entry.hosting.provider : undefined;
    if (provider !== undefined && !HOSTING_PROVIDERS.includes(provider)) {
      errors.push(`config.targets.${name}.hosting.provider ${JSON.stringify(provider)} is not a host OMEGA builds for: one of [${HOSTING_PROVIDERS.join(', ')}]`);
    }
  });

  return errors;
}

/**
 * An address nobody can read, such as one with a space in it, would count as none at all: the
 * services step aside, and a password made from the brand's domain would be another one.
 * @param {object} config - The resolved config object.
 * @returns {string[]} One error per address; empty when each can be read.
 */
function validateAddresses(config) {
  const targets = Object.entries(getAtPath(config, 'targets') || {}).map(([name, entry]) => [`targets.${name}.url`, entry?.url]);

  return [...['brand.url', 'url'].map((place) => [place, getAtPath(config, place)]), ...targets]
    .filter(([, url]) => typeof url === 'string' && url !== '' && !resolvedBrandHost({ url }))
    .map(([place, url]) => `config.${place} "${url}" is no web address: write it whole, such as https://example.com`);
}

/**
 * authDomain must be the brand's OWN host. Firebase's default
 * `<project>.firebaseapp.com` is a third-party host: under browser storage
 * partitioning its redirect sign-in loses the session, which is why the web
 * build self-hosts Firebase's `/__/auth/*` helper files on the brand domain.
 *
 * demo-* projects are exempt because they are emulator-only (no real GCP project
 * exists), so no redirect sign-in ever leaves the emulator.
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateAuthDomain(config) {
  const authDomain = getAtPath(config, 'cloud.config.authDomain');

  if (typeof authDomain !== 'string' || !authDomain.trim()) {
    return [];
  }

  if (isDemoProject(getAtPath(config, 'cloud.config.projectId'))) {
    return [];
  }

  // The reader that keeps a port, since no authDomain may name one
  const host = brandHost(authDomain.trim());

  if (FIREBASE_AUTH_DOMAIN.test(host)) {
    return [
      `config.cloud.config.authDomain "${authDomain}" is a firebaseapp.com domain, but it must be this brand's own host, `
      + `which self-hosts /__/auth/* so redirect sign-in survives browser storage partitioning `
      + `(docs/shared/config.md → "authDomain is the brand's own host")`,
    ];
  }

  const ownHost = resolvedBrandHost(config);

  // No URL anywhere: nothing to compare against, and brand.url is optional
  if (!ownHost || host === ownHost) {
    return [];
  }

  return [
    `config.cloud.config.authDomain "${authDomain}" is not this brand's host "${ownHost}": `
    + `authDomain must be the host the site is served from, which self-hosts /__/auth/* `
    + `(docs/shared/config.md → "authDomain is the brand's own host")`,
  ];
}

/**
 * The one currency of a brand. Its own three capital letters, since they stand on every
 * record beside an amount, and one that every payment service counts the same way.
 *
 * @param {string} currency - `payment.currency` as resolved.
 * @returns {string|null} The error, or null when omega sells in it.
 */
function currencyError(currency) {
  if (UNSOLD_CURRENCIES.includes(currency)) {
    return `config.payment.currency "${currency}" is not a currency omega sells in: the payment services count it in different ways`;
  }

  return Intl.supportedValuesOf('currency').includes(currency)
    ? null
    : `config.payment.currency "${currency}" is no currency: write its three capital letters, such as USD`;
}

/**
 * The line for an amount somebody may have typed in whole dollars: under 50 cents, which
 * the payment services take no charge of. 0 is free, and a currency without cents has none.
 *
 * @param {string} name - The amount, as the line names it.
 * @param {number} unitAmount
 * @param {string} currency
 * @returns {string[]} The warning; empty for any other amount.
 */
function smallAmountWarnings(name, unitAmount, currency) {
  if (currencyDigits(currency) === 0 || unitAmount <= 0 || unitAmount >= 50) return [];

  const meant = toUnitAmount(unitAmount, currency);

  return [
    `${name} is ${moneyText(unitAmount, currency)}. Amounts are whole numbers in the smallest unit: `
    + `write ${meant} for ${moneyText(meant, currency)}`,
  ];
}

/**
 * The features catalog, and the values each product names against it: the two halves have
 * to agree or the promise a page renders is fiction. Three disagreements, each an error:
 *   - a value on an id the catalog does not define: the row silently vanishes;
 *   - a NUMBER on a perk: it claims a meter that will never count;
 *   - true or a string on a counted feature: the gate reads no number as zero and refuses.
 * `false` is legal on ANY feature: the tier does not include it.
 *
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateFeatures(config) {
  const errors = [];
  const catalog = config ? getAtPath(config, 'features') : undefined;

  if (isPresent(catalog) && !isPlainObject(catalog)) {
    return [`config.features must be a map of feature id → definition — got ${Array.isArray(catalog) ? 'array' : typeof catalog}`];
  }

  const entries = isPlainObject(catalog) ? catalog : {};

  Object.entries(entries).forEach(([id, entry]) => {
    if (!isPlainObject(entry)) {
      errors.push(`config.features.${id} must be an object — { name, icon, definition, usage? }`);
      return;
    }

    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      errors.push(`config.features.${id}.name is required — it is the label every surface prints (pricing rows, comparison matrix, account usage cards)`);
    }

    if (entry.usage === undefined) {
      return;
    }

    if (!isPlainObject(entry.usage)) {
      errors.push(`config.features.${id}.usage must be an object — { pace: 'daily' | false, mirror: ['<doc kind>'] }; omit it entirely to make ${id} a perk`);
      return;
    }

    if (entry.usage.pace !== undefined && entry.usage.pace !== 'daily' && entry.usage.pace !== false) {
      errors.push(
        `config.features.${id}.usage.pace must be 'daily' (the default) or false — a month limit is either spread over the days of the month or spent whenever the user likes`,
      );
    }

    if (entry.usage.mirror !== undefined
      && (!Array.isArray(entry.usage.mirror) || entry.usage.mirror.some((kind) => typeof kind !== 'string'))) {
      errors.push(`config.features.${id}.usage.mirror must be an array of document kinds — e.g. ['teams']`);
    }
  });

  const products = config ? getAtPath(config, 'payment.products') : undefined;

  if (!Array.isArray(products)) {
    return errors;
  }

  products.forEach((product, index) => {
    const values = isPlainObject(product) ? product.features : undefined;
    const label = `config.payment.products[${index}] (${(product && product.id) || 'unnamed'})`;

    if (values === undefined || values === null) {
      return;
    }

    if (!isPlainObject(values)) {
      errors.push(`${label} features must be a map of feature id → value, got ${Array.isArray(values) ? 'array' : typeof values}`);
      return;
    }

    Object.entries(values).forEach(([id, value]) => {
      const entry = entries[id];

      if (!entry) {
        errors.push(
          `${label} names the feature "${id}", which the top-level features catalog does not define — `
          + `add it to \`features\` (nothing reads a value with no definition behind it)`,
        );
        return;
      }

      // Not included is not a claim: `false` says so on any kind of feature.
      if (value === false) {
        return;
      }

      if (isCountedFeature(entry)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          errors.push(
            `${label} gives "${id}" the value ${JSON.stringify(value)}, but ${id} is a counted feature `
            + `(it carries a \`usage\` block) — its value is the MONTHLY limit as a number, or -1 for unlimited`,
          );
        }
        return;
      }

      if (typeof value === 'number') {
        errors.push(
          `${label} gives "${id}" the number ${value}, but ${id} is not a counted feature `
          + `(no \`usage\` block in the catalog) — give it true or a string, or add \`usage: {}\` to \`features.${id}\` to meter it`,
        );
      }
    });
  });

  return errors;
}

/**
 * `connections.<provider>.max` on every provider entry. The provider set is
 * open (a brand ships its own), so no schema row can name the path: the rule
 * walks the map instead. An absent value is the default, 1.
 *
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateConnectionLimits(config) {
  const connections = config ? getAtPath(config, 'connections') : undefined;

  if (!isPlainObject(connections)) {
    return [];
  }

  return Object.entries(connections)
    .filter(([, entry]) => isPlainObject(entry) && entry.max !== undefined)
    .filter(([, entry]) => !Number.isInteger(entry.max) || entry.max < 1)
    .map(([provider, entry]) => `config.connections.${provider}.max must be a positive whole number (the most ${provider} accounts one user may link), got ${JSON.stringify(entry.max)}`);
}

/**
 * Every collection under the backend's `records`: what sets it apart, and the reason. `ids`,
 * `scan`, `nobody` and `files` are omega's own keys: a resolved config holds them as omega's
 * list wrote them, and omega's `remove` too where a brand's `keep: false` lies over it.
 *
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateRecords(config) {
  const records = config ? getAtPath(config, 'records') : undefined;

  if (!isPlainObject(records)) {
    return [];
  }

  return Object.entries(records).flatMap(([collection, entry]) => {
    const path = keyPath('records', collection);

    if (!isPlainObject(entry)) {
      return [wrongTypeLine(path, entry, 'object')];
    }

    const { owner, keep, remove = [], download = false, reason, ...others } = entry;
    const isOmegas = (key) => isDeepStrictEqual(entry[key], COLLECTIONS[collection]?.[key]);
    const isFields = Array.isArray(remove) && remove.every((field) => typeof field === 'string' && field);

    return [
      ...Object.entries({ owner, keep })
        .filter(([, value]) => value !== undefined && typeof value !== 'boolean')
        .map(([key, value]) => wrongTypeLine(keyPath(path, key), value, 'boolean')),
      ...(isFields ? [] : [`config.${path}.remove must be a list of fields, such as ['address', 'request.ip']`]),
      ...(!('remove' in entry) || keep === true || isOmegas('remove') ? [] : [`config.${path}.remove needs \`keep: true\` beside it: without it the whole document goes`]),
      ...(download === false ? [] : [`config.${path}.download can only be false: every other collection is in the copy already`]),
      ...(typeof reason === 'string' && reason.trim() ? [] : [`config.${path} needs a reason: one sentence that says why`]),
      ...Object.keys(others)
        .filter((key) => !isOmegas(key))
        .map((key) => `config.${keyPath(path, key)} is not a key of a collection: those are owner, keep, remove, download and reason`),
    ];
  });
}

/**
 * Every entry of a desktop app's `protocols` names the link types it adds: one word, or a
 * list of words. The packager and the app read `schemes` alone, so an entry without any
 * is a type nobody opens.
 *
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateLinkTypes(config) {
  const protocols = config ? getAtPath(config, 'protocols') : undefined;

  if (!Array.isArray(protocols)) {
    return [];
  }

  return protocols.flatMap((entry, index) => {
    const schemes = [entry?.schemes ?? []].flat();
    const named = schemes.length > 0 && schemes.every((scheme) => typeof scheme === 'string' && scheme);

    return named ? [] : [`config.${itemPath('protocols', index)} names no link type in \`schemes\`: write \`{ name: 'Mail', schemes: ['mailto'] }\``];
  });
}

/**
 * The unsubscribe groups of every email, account and payment email included, live under the
 * marketing section, so a `false` or `null` on the way to them would stop those emails too.
 * The one section whose `false` is no short form of its `enabled: false`.
 *
 * @param {object} config - The resolved config object.
 * @returns {string[]} Errors; empty when the config passes.
 */
function validateEmailGroups(config) {
  const off = offAt(config, 'marketing.campaigns.providers.sendgrid.groups');

  if (!off) {
    return [];
  }

  return [
    `config.${off.path} is ${off.value}, and the unsubscribe groups of every email are kept there, account and payment email included. `
    + 'To turn marketing email off, write marketing.campaigns.enabled: false in its place, then run `npx omega manage`, which writes the groups back',
  ];
}

/**
 * The LEAF paths of a config the schema does not declare. A rule declares its
 * own path; an `object`/`array` rule opens its whole subtree only when no rule
 * is declared beneath it (or it says `open: true`), so a section with typed
 * keys stays closed. An empty object (or a `false` off switch) is a leaf,
 * declared when the schema declares anything below it, and so is a list nothing
 * is declared below. `targets` is skipped whole: its own load judges each entry.
 * @param {object} config - The config object.
 * @param {object[]} schema - Rule array in the schema.js entry format.
 * @param {string[]} [written] - Paths framework code wrote onto a decorated config, each open.
 * @returns {string[]} Undeclared leaf paths, in config order.
 */
function findUndeclaredPaths(config, schema, written = []) {
  const paths = [...schema.map((rule) => rule.path), ...written];
  const open = schema
    .filter((rule) => /\b(object|array)\b/.test(rule.type || '') && (rule.open || !paths.some((other) => other.startsWith(`${rule.path}.`))))
    .map((rule) => rule.path)
    .concat(written);
  const found = [];

  // A list with keys declared below it has each plain-object item walked: the
  // reported path carries the position (`seo.github.content[0].org`), and
  // `shape` leaves positions out, the form the rules declare.
  const walk = (value, path, shape) => {
    if (isPlainObject(value) && Object.keys(value).length > 0) {
      Object.keys(value).forEach((key) => walk(value[key], keyPath(path, key), `${shape}.${key}`));
      return;
    }
    if (Array.isArray(value) && paths.some((rule) => rule.startsWith(`${shape}.`))) {
      value.forEach((item, index) => {
        if (isPlainObject(item)) walk(item, itemPath(path, index), shape);
      });
      return;
    }
    const declared = paths.includes(shape)
      || open.some((rule) => shape.startsWith(`${rule}.`))
      || paths.some((rule) => rule.startsWith(`${shape}.`));
    if (!declared) found.push(path);
  };

  Object.keys(isPlainObject(config) ? config : {})
    .filter((key) => key !== 'targets')
    .forEach((key) => walk(config[key], key, key));

  return found;
}

/**
 * The one line the strict check prints for a path no rule declares.
 * @param {string} path - The undeclared path, as findUndeclaredPaths reports it.
 * @returns {string}
 */
function undeclaredLine(path) {
  return `config.${path} is not a key the schema declares. Remove it, or if it is a legacy key run `
    + '`npx omega migrate` at the brand root (report) and `--execute` to convert (docs/shared/config.md → Validation)';
}

/**
 * The rules a target's resolved config answers to: shared + its refinements.
 * @param {string} [target] - Canonical target name; omitted = shared only.
 * @returns {object[]}
 */
function schemaFor(target) {
  if (target) assertTargetType(target);

  return target ? [...SHARED_SCHEMA, ...TARGET_SCHEMAS[target]] : SHARED_SCHEMA;
}

/**
 * The rule that declares a path as a file spells it, a `targets.<name>.` in front left out.
 * @param {string} path - e.g. 'cloud.billingAccount', 'targets.extension.listings.chrome.publisher'.
 * @returns {object|undefined} The rule, undefined for a path no rule names.
 */
function schemaRule(path) {
  const declared = path.replace(/^targets\.[^.]+\./, '');

  return [...SHARED_SCHEMA, ...Object.values(TARGET_SCHEMAS).flat()].find((rule) => rule.path === declared);
}

/**
 * The paths a config carries that no rule declares, for one target's view:
 * what the strict check fails, for a caller (a converter) that drops them.
 * @param {object} config - A resolved config (a target's keys at the top level).
 * @param {object} [options]
 * @param {string} [options.target]
 * @returns {string[]} Undeclared leaf paths, in config order.
 */
function undeclaredPaths(config, options) {
  return findUndeclaredPaths(config, schemaFor((options || {}).target), RESOLVED_PATHS);
}

/**
 * Every path of an AUTHORED config (one omega.json5 as written) the strict
 * schema refuses: the whole file, `targets` left to its targets, then each
 * framework target entry the way its own load sees it (hoisted to the top
 * level). A target's OWN file names its type, since its top level is that
 * target's layer. A custom target's keys are its own; an unknown type is the
 * targets check's to report.
 * @param {object} config - One file's parsed config.
 * @param {object} [options]
 * @param {string} [options.target] - The type whose own file this is.
 * @returns {string[]} Dotted paths as the file spells them.
 */
function undeclaredAuthoredPaths(config, options) {
  const found = undeclaredPaths(config, { target: (options || {}).target });
  const targets = isPlainObject(config) && isPlainObject(config.targets) ? config.targets : {};

  for (const [name, entry] of Object.entries(targets)) {
    if (!isPlainObject(entry) || isCustomTargetEntry(entry) || !TARGETS.includes(entry.type)) continue;
    found.push(...undeclaredPaths(entry, { target: entry.type }).map((dotted) => `targets.${name}.${dotted}`));
  }

  return found;
}

/**
 * Validate a resolved config: shared schema + optional target refinements +
 * targets-key sanity + secret-shaped-key detection.
 * @param {object} config - The resolved config object.
 * @param {object} [options]
 * @param {string} [options.target] - Canonical target name; adds TARGET_SCHEMAS[target].
 * @param {boolean} [options.decorated] - The config already carries a build's
 *   facts (a baked config, validated again at boot).
 * @returns {{ errors: string[], warnings: string[] }}
 */
function validateConfig(config, options) {
  options = options || {};

  const schema = schemaFor(options.target);
  const errors = [...runSchema(config, schema), ...validateSections(config, schema)];
  const warnings = [];

  // ─── targets sanity ────────────────────────────────────────────────────
  const targets = config ? config.targets : undefined;
  if (isPlainObject(targets)) {
    const firebaseBackends = [];

    Object.keys(targets).forEach((key) => {
      const entry = targets[key];

      // The key is a NAME, and the name is the folder (targets/<name>), so it
      // has to be a dir-safe slug.
      if (!TARGET_NAME_PATTERN.test(key)) {
        errors.push(`config.targets.${key} is not a usable target name (lowercase, starts with a letter, alnum/-): the name IS the folder targets/${key}`);
        return;
      }

      if (Array.isArray(entry)) {
        errors.push(`config.targets.${key} is an array; a second instance is a sibling key, see docs/shared/breaking-changes.md 2026-09-11`);
        return;
      }

      if (!isPlainObject(entry)) {
        errors.push(`config.targets.${key} must be an object declaring its type, got ${typeof entry}`);
        return;
      }

      // The TYPE says which framework runs there, and nothing else does: a
      // name no framework owns is a deliberate brand choice, never a typo to
      // guess at, so the type is what every reader keys off.
      if (!TARGET_TYPES.includes(entry.type)) {
        errors.push(
          `config.targets.${key} must declare \`type\`, one of [${TARGET_TYPES.join(', ')}]`
          + `${entry.type === undefined ? '' : ` (got ${JSON.stringify(entry.type)})`}`,
        );
        return;
      }

      if (entry.type === 'backend' && backendProjectType(entry) === 'firebase') firebaseBackends.push(key);
    });

    // Two of them deploy their functions into one Google project, a warning and not an
    // error. A server of the brand's own beside one shares nothing with it.
    if (firebaseBackends.length > 1) {
      warnings.push(`config.targets declares ${firebaseBackends.length} Firebase backends (${firebaseBackends.join(', ')}): more than one is unsupported for now (Cloud Functions = one project surface per brand)`);
    }
  }

  // ─── the repo block, and where a web target is hosted ──────────────────
  validateRepo(config).forEach((error) => errors.push(error));

  // ─── every address can be read ─────────────────────────────────────────
  validateAddresses(config).forEach((error) => errors.push(error));

  // ─── authDomain is the brand's own host ────────────────────────────────
  validateAuthDomain(config).forEach((error) => errors.push(error));

  // ─── the snap carries brand.id as its name ─────────────────────────────
  // Required here, not at the top: validate → platforms → env-when → validate
  const snapError = require('./platforms.js').snapNameError(config);
  if (snapError) errors.push(snapError);

  // ─── the currency is one omega sells in ────────────────────────────────
  // A wrong one names no amount below, so those lines read in the default's
  const typedCurrency = config ? getAtPath(config, 'payment.currency') : undefined;
  const hasCurrency = typeof typedCurrency === 'string';
  const wrongCurrency = hasCurrency ? currencyError(typedCurrency) : null;
  if (wrongCurrency) errors.push(wrongCurrency);
  const currency = hasCurrency && !wrongCurrency ? typedCurrency : schemaRule('payment.currency').default;

  // ─── the winback offer is ONE shape ────────────────────────────────────
  // The schema walker checks fields one at a time, so the pair rule is asked here. The loader
  // lets a stronger file's shape take a weaker one's place first (offer-shape.js).
  const winback = config ? getAtPath(config, 'payment.winback') : undefined;
  if (hasTwoShapes(winback)) errors.push(TWO_SHAPES_ERROR);
  if (Number.isInteger(winback?.unitAmount)) {
    warnings.push(...smallAmountWarnings('config.payment.winback.unitAmount', winback.unitAmount, currency));
  }

  // ─── a product price has ONE spelling ──────────────────────────────────
  // Every reader takes the bare whole number, and it is settled HERE, in the one place
  // every side's catalog comes from: docs/shared/config.md § Validation.
  const products = config ? getAtPath(config, 'payment.products') : undefined;
  if (Array.isArray(products)) {
    products.forEach((product, index) => {
      if (!isPlainObject(product)) {
        return;
      }

      // Every reader takes the type as written, so a product with none, or another one, has no prices to check
      const productName = `config.payment.products[${index}] (${product.id || 'unnamed'})`;
      const type = product.type;
      if (type === undefined) {
        errors.push(`${productName} has no type: a product is "subscription" or "one-time"`);
        return;
      }

      if (type !== 'subscription' && type !== 'one-time') {
        errors.push(`${productName} type "${type}" is not a product type: a product is "subscription" or "one-time"`);
        return;
      }

      // A product sells only its type's keys: a subscription its cadences, a one-time product `once`
      const allowed = type === 'one-time' ? ['once'] : SUBSCRIPTION_CADENCES;
      const { unitAmount } = product;

      // A subscription with no prices at all is the free tier; a one-time product always sells `once`
      if (unitAmount === undefined && type === 'subscription') {
        return;
      }

      const priced = isPlainObject(unitAmount) ? unitAmount : {};
      Object.entries(priced).forEach(([key, value]) => {
        if (!allowed.includes(key)) {
          errors.push(`${productName} price "${key}" is not a ${type} price key: a ${type} product prices ${allowed.join(', ')}`);
          return;
        }

        const priceName = `${productName} unitAmount "${key}"`;
        if (!Number.isInteger(value) || value < 0) {
          errors.push(`${priceName} must be a whole number in the smallest unit of ${currency}: 999 is ${moneyText(999, currency)}`);
          return;
        }

        warnings.push(...smallAmountWarnings(priceName, value, currency));
      });

      if (!allowed.some((key) => key in priced)) {
        errors.push(`${productName} has no ${type} price`);
      }
    });
  }

  // ─── the features catalog and the values products name ─────────────────
  validateFeatures(config).forEach((error) => errors.push(error));

  // ─── each connection provider's account limit ──────────────────────────
  validateConnectionLimits(config).forEach((error) => errors.push(error));

  // ─── each collection that is an exception to omega's field names ───────
  validateRecords(config).forEach((error) => errors.push(error));

  // ─── each link type a desktop app adds has a name ──────────────────────
  validateLinkTypes(config).forEach((error) => errors.push(error));

  // ─── nothing takes the unsubscribe groups of every email away ──────────
  validateEmailGroups(config).forEach((error) => errors.push(error));

  // ─── each listed app at Apple, and who sends to it ─────────────────────
  appleAppErrors(config).forEach((error) => errors.push(error));

  // ─── the schema is strict ──────────────────────────────────────────────
  // A key nothing declares is a key nothing reads: a typo or a legacy shape.
  // One line per path, so a brand sees every key it has to move or delete.
  findUndeclaredPaths(config, schema, options.decorated ? [...RESOLVED_PATHS, ...BUILD_FACT_PATHS] : RESOLVED_PATHS).forEach((path) => {
    errors.push(undeclaredLine(path));
  });

  // ─── secrets ───────────────────────────────────────────────────────────
  findSecretKeys(config).forEach((keyPath) => {
    errors.push(`config.${keyPath} looks like a secret — secrets live in .env, never in omega.json5`);
  });

  return { errors, warnings };
}

// Render a numbered, human-readable error block. Used by callers that want to
// throw a single Error with all problems collected.
function formatErrors(errors) {
  if (!errors.length) return '';
  return errors.map((e, i) => `  ${i + 1}. ${e}`).join('\n');
}

/**
 * Stop on a config the check refuses: the one text every build and deploy throws.
 * @param {string[]} errors - What loadConfig() or validateConfig() found.
 * @throws {Error} When the list holds an error.
 */
function assertValidConfig(errors) {
  if (errors.length) throw new Error(`config/omega.json5 is invalid:\n${formatErrors(errors)}`);
}

module.exports = { validateConfig, schemaRule, undeclaredPaths, undeclaredAuthoredPaths, undeclaredLine, runSchema, formatErrors, assertValidConfig };
