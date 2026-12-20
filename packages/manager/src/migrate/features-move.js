/**
 * The products-list move of `omega migrate`: each product's `limits` and old
 * `features` list become the `features` catalog written beside the products
 * and the product's own `features` map, or the whole list is refused with the
 * clash that keeps the old copy from becoming one catalog.
 */
const { isDeepStrictEqual } = require('node:util');

const { getAtPath, keyPath, itemPath, pathSteps, spellSteps } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { sentenceCase } = require('@omega.js/client/modules/text-case.js');
const { parseIconClasses } = require('@omega.js/client/modules/icon-core.js');
const { AGAIN } = require('@omega.js/devkit/migrate-move');
const { ConvertRefused } = require('./converters.js');

const COPY = ['name', 'icon', 'definition'];
const CLASH = {
  name: (id) => `two products name the feature ${id} differently`,
  icon: (id) => `two products give the feature ${id} different icons`,
  definition: (id) => `two products define the feature ${id} differently`,
};

/**
 * The shared convert of the `limits` and old features list rows: the writes
 * that move the whole products list the finding sits in, per product its map
 * (a product that authors a map gets only its new entries), then one catalog
 * entry per id the catalog does not author yet, in the order the ids first appear.
 * @param {*} value - The finding's value; the list is read whole from the file.
 * @param {{ config: object, path: string }} at - The parsed file, and the finding's path inside the list.
 * @returns {Array<{ path: string, value: *, from?: string[] }>}
 * @throws {ConvertRefused} Naming the product, the id and the clash; the whole list holds.
 */
function productsFeatures(value, { config, path }) {
  const list = listPath(path);
  const products = getAtPath(config, list);
  const catalogPath = spellSteps([...pathSteps(list).slice(0, -2), 'features']);
  const authored = getAtPath(config, catalogPath);
  const catalog = isPlainObject(authored) ? authored : {};
  const refuse = (index, key, clash) => {
    throw new ConvertRefused(`${clash}, ${AGAIN}`, { path: keyPath(itemPath(list, index), key), holds: list });
  };

  const { entries, counted } = catalogCopy(products, refuse);
  const writes = products.flatMap((product, index) => productWrites(product, itemPath(list, index), counted, (key, clash) => refuse(index, key, clash)));

  for (const [id, copy] of entries) {
    if (Object.hasOwn(catalog, id)) {
      if (counted.has(id) && !(isPlainObject(catalog[id]) && catalog[id].usage !== undefined)) {
        refuse(counted.get(id), 'limits', `the catalog authors the feature ${id} as a perk (no usage), and a product limits it; give features.${id} a usage block or drop the limit by hand`);
      }
      continue;
    }

    const value = { name: copy.name ?? sentenceCase(id), ...pick(copy, 'icon'), ...pick(copy, 'definition'), ...(counted.has(id) ? { usage: {} } : {}) };
    writes.push({ path: keyPath(catalogPath, id), value });
  }

  return writes;
}

/**
 * One catalog copy per id, in first-appearance order (each product's list rows,
 * then its limits): the first non-empty name, icon and definition across the
 * products, and the first product limiting each counted id.
 * @param {object[]} products
 * @param {Function} refuse - (index, key, clash), throws.
 * @returns {{ entries: Map<string, object>, counted: Map<string, number> }}
 */
function catalogCopy(products, refuse) {
  const entries = new Map();
  const counted = new Map();

  products.forEach((product, index) => {
    for (const row of rowsOf(product, (clash) => refuse(index, 'features', clash))) {
      const entry = entries.get(row.id) || {};
      for (const field of COPY.filter((key) => row[key] !== undefined && row[key] !== null && row[key] !== '')) {
        const value = field === 'icon' ? iconClass(row.icon) : row[field];
        if (entry[field] !== undefined && entry[field] !== value) {
          refuse(index, 'features', `${CLASH[field](row.id)} (${JSON.stringify(entry[field])}, ${JSON.stringify(value)}); make them one ${field} by hand`);
        }
        entry[field] ??= value;
      }
      entries.set(row.id, entry);
    }

    for (const id of Object.keys(limitsOf(product, (clash) => refuse(index, 'limits', clash)))) {
      if (!entries.has(id)) entries.set(id, {});
      if (!counted.has(id)) counted.set(id, index);
    }
  });

  return { entries, counted };
}

/**
 * One product's writes: its whole map at `features`, or, for a product that
 * already authors a map, one write per entry it gains.
 * @param {*} product
 * @param {string} at - The product's path.
 * @param {Map<string, number>} counted - The ids a product limits.
 * @param {Function} refuse - (key, clash), throws.
 * @returns {Array<{ path: string, value: *, from: string[] }>}
 */
function productWrites(product, at, counted, refuse) {
  if (!isPlainObject(product) || (product.limits === undefined && !Array.isArray(product.features))) return [];

  const limits = limitsOf(product, (clash) => refuse('limits', clash));
  const map = {};
  for (const row of rowsOf(product, (clash) => refuse('features', clash))) {
    const limited = Object.hasOwn(limits, row.id);
    if (limited && row.value !== undefined) {
      refuse('features', `the feature ${row.id} has both a limit (${JSON.stringify(limits[row.id])}) and a value (${JSON.stringify(row.value)}) on this product, and a product names one value per feature now; keep one by hand`);
    }
    if (!limited && row.value === undefined && counted.has(row.id)) {
      refuse('features', `the feature ${row.id} is counted (a product limits it), but this product lists it with neither a limit nor a value; write its number by hand`);
    }
    map[row.id] = limited ? limits[row.id] : row.value ?? true;
  }
  for (const [id, limit] of Object.entries(limits)) {
    if (!Object.hasOwn(map, id)) map[id] = limit;
  }

  const from = [...(product.limits === undefined ? [] : [keyPath(at, 'limits')]), ...(Array.isArray(product.features) ? [keyPath(at, 'features')] : [])];
  if (!isPlainObject(product.features)) return [{ path: keyPath(at, 'features'), value: map, from }];

  return Object.entries(map).flatMap(([id, value]) => {
    if (!Object.hasOwn(product.features, id)) return [{ path: keyPath(keyPath(at, 'features'), id), value, from }];
    if (!isDeepStrictEqual(product.features[id], value)) {
      refuse('limits', `the product's features map already gives ${id} ${JSON.stringify(product.features[id])}, and its limit says ${JSON.stringify(value)}; keep one by hand`);
    }
    return [];
  });
}

/**
 * The path of the products list a finding's path sits in: everything before its first list position.
 * @param {string} path - e.g. 'targets.web.payment.products[2].limits'.
 * @returns {string} e.g. 'targets.web.payment.products'.
 */
function listPath(path) {
  const steps = pathSteps(path);
  return spellSteps(steps.slice(0, steps.findIndex((step) => typeof step === 'number')));
}

/** A product's old features list, each row naming its own id, or refused. */
function rowsOf(product, refuse) {
  const rows = isPlainObject(product) && Array.isArray(product.features) ? product.features : [];
  rows.forEach((row, index) => {
    if (!isPlainObject(row) || typeof row.id !== 'string' || !row.id) refuse('a features row names no id, so it can become no catalog entry; give it one by hand');
    if (rows.slice(0, index).some((earlier) => earlier.id === row.id)) refuse(`this product lists the feature ${row.id} twice; keep one row by hand`);
  });
  return rows;
}

/** A product's limits, `{}` when it has none, or refused when they are not an object. */
function limitsOf(product, refuse) {
  if (!isPlainObject(product) || product.limits === undefined) return {};
  if (!isPlainObject(product.limits)) refuse(`limits is ${JSON.stringify(product.limits)}, not an object of feature ids, so it can become no features map; write the product's features map by hand`);
  return product.limits;
}

/** A bare icon name as the class string the old renderer wrapped it in; a class string the client's parser reads an icon from stays. */
function iconClass(icon) {
  return typeof icon === 'string' && !parseIconClasses(icon.split(/\s+/)) ? `fa-solid fa-${icon}` : icon;
}

/** `{ [key]: copy[key] }` when the copy has one, else nothing. */
function pick(copy, key) {
  return copy[key] === undefined ? {} : { [key]: copy[key] };
}

module.exports = { productsFeatures };
