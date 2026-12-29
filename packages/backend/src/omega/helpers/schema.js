/**
 * The ONE request-schema adapter: a route's schema file returns a plain field
 * declaration, and this turns it into a zod schema and validates with it.
 *
 *   { limit: { type: 'number', default: 10, min: 1, max: 100 } }
 *
 * The declaration stays a plain object until it gets here, so a schema function
 * can split it on any request fact (`fields.limit.max = 200`) before zod sees it.
 * Each field is a z.preprocess() pipe: the preprocess coerces the value and raises
 * the refusals, then zod validates the resolved shape underneath. The whole field
 * vocabulary: docs/backend/schemas.md.
 */
const { z } = require('zod');
const _ = require('lodash');
const powertools = require('node-powertools');
const { isPlainObject } = require('@omega.js/config/merge');

// The base types a field declares, alone or as a list
const TYPES = ['string', 'number', 'boolean', 'array', 'object', 'any'];

// Every key a field may carry; anything else is a typo and throws
const FIELD_KEYS = ['type', 'required', 'default', 'min', 'max', 'enum', 'pattern', 'clean', 'of', 'fields', 'path', 'value', 'trim', 'sanitize', 'description'];

// JSON Schema's name for `min` on the types the route refuses below it: a number
// clamps and `max` cuts, so neither is a bound the route refuses past
const JSON_BOUNDS = { string: 'minLength', array: 'minItems' };

// Per declared type: `keeps` says a sent value is of the type as sent, `converts`
// turns its legal string or number form into it (undefined when it has none)
const SENT_FORMS = {
  string: { keeps: (value) => typeof value === 'string', converts: (value) => (isFiniteNumber(value) ? String(value) : undefined) },
  number: { keeps: isFiniteNumber, converts: numberFromString },
  boolean: { keeps: (value) => typeof value === 'boolean', converts: (value) => (typeof value === 'string' ? BOOLEAN_STRINGS.get(value) : undefined) },
  array: { keeps: Array.isArray, converts: (value) => (typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : undefined) },
  object: { keeps: (value, field) => (field.fields ? isPlainObject(value) : typeof value === 'object'), converts: () => undefined },
  any: { keeps: () => true, converts: () => undefined },
};

// The string form a query string or a form carries a number in, trimmed
const DECIMAL_TEXT = /^-?(\d+|\d*\.\d+)$/;

// The string forms a query string or a form carries a boolean in
const BOOLEAN_STRINGS = new Map([['true', true], ['1', true], ['false', false], ['0', false]]);

// What coerce() answers for a sent value of the wrong type
const WRONG_TYPE = Symbol('wrong type');

/**
 * Turn a declaration into the zod schema that validates it.
 * @param {object} declaration - Map of input key to field.
 * @returns {import('zod').ZodType} A z.object() that strips unknown keys.
 * @throws {Error} When a field is malformed, naming its dot-path.
 */
function toZod(declaration) {
  return objectSchema(declaration, '', true);
}

/**
 * Turn a declaration into JSON Schema: the inputs an MCP tool offers for its
 * route. A field the caller cannot set through the body (`value`, `path`) is
 * left out, and so are `clean`, `trim`, `sanitize` and a function default.
 * @param {object} declaration - Map of input key to field.
 * @returns {{type: 'object', properties: object, required?: string[]}}
 * @throws {Error} When a field is malformed, as toZod() throws, or its
 *   `pattern` carries flags, naming its dot-path.
 */
function toJsonSchema(declaration) {
  toZod(declaration);

  return objectJson(declaration, '');
}

/**
 * Validate an input against a declaration.
 * @param {object} declaration - Map of input key to field.
 * @param {object} input - The raw input (a non-object validates as {}).
 * @param {object} [options] - { pathParams }: the request path's trailing
 *   segments, filled into the top-level `path: true` fields in declaration
 *   order; a path field reads ONLY the path, never the input.
 * @returns {{data: object}|{error: string}} The validated data, or the first
 *   refusal as a message (`Required key {x} is missing in settings`,
 *   `Invalid settings {x}: <why>`).
 * @throws {Error} When the declaration is malformed.
 */
function validate(declaration, input, { pathParams: params = [] } = {}) {
  const schema = toZod(declaration);
  const raw = isPlainObject(input) ? { ...input } : {};

  Object.keys(declaration)
    .filter((key) => declaration[key].path === true)
    .forEach((key, index) => {
      raw[key] = params[index];
    });

  const result = schema.safeParse(raw);

  if (result.success) {
    return { data: result.data };
  }

  return { error: describe(result.error.issues[0]) };
}

/**
 * The segments of a request path that follow its route path: the ids a
 * `path: true` field reads. `/items/abc` under the route `items` gives
 * ['abc'], and so does `/omega/items/abc`. A request path that does not carry
 * the route path at all (a Cloud Function called at its own root) is ALL
 * params.
 * @param {string} requestPath - The request's path (e.g. '/items/abc').
 * @param {string} routePath - The route's path (e.g. 'items').
 * @returns {string[]} The trailing segments.
 */
function pathParams(requestPath, routePath) {
  const segments = String(requestPath || '').split('/').filter(Boolean);
  const route = String(routePath || '').split('/').filter(Boolean);

  for (let start = segments.length - route.length; start >= 0; start--) {
    if (route.every((segment, index) => segments[start + index] === segment)) {
      return segments.slice(start + route.length);
    }
  }

  return segments;
}

/**
 * The validated fields the caller actually sent: the adapter fills every absent
 * field with a value, so an edit route reads which ones were named here.
 * @param {object} data - The validated data.
 * @param {object} raw - The input it was validated from (`ctx.request.data`).
 * @returns {object} Each entry of `data` whose key `raw` carries with a value
 *   other than undefined, the adapter's own test of a sent value.
 * @throws {Error} When `raw` is not a plain object.
 */
function sentFields(data, raw) {
  if (!isPlainObject(raw)) {
    throw new Error(`sentFields: the raw input is a plain object, received ${Object.prototype.toString.call(raw)}`);
  }

  return Object.fromEntries(Object.entries(data).filter(([key]) => Object.hasOwn(raw, key) && typeof raw[key] !== 'undefined'));
}

// A group of fields as a z.object(), which strips unknown keys
function objectSchema(fields, where, top) {
  if (!isPlainObject(fields)) {
    throw new Error(`Invalid schema at "${where || '(root)'}": a declaration is a plain object of fields`);
  }

  const shape = {};

  for (const [key, field] of Object.entries(fields)) {
    shape[key] = fieldSchema(field, where ? `${where}.${key}` : key, top);
  }

  return z.object(shape);
}

// A group of fields as a JSON Schema object, its required fields listed
function objectJson(fields, where) {
  const settable = Object.entries(fields).filter(([, field]) => typeof field.value === 'undefined' && field.path !== true);
  const required = settable.filter(([, field]) => field.required === true).map(([key]) => key);

  return {
    type: 'object',
    properties: Object.fromEntries(settable.map(([key, field]) => [key, fieldJson(field, where ? `${where}.${key}` : key)])),
    ...(required.length ? { required } : {}),
  };
}

// JSON Schema has no regex flags: dropping them would offer a stricter rule than the route enforces
function patternSource(pattern, where) {
  const regex = new RegExp(pattern);

  if (regex.flags) {
    throw new Error(`Invalid schema at "${where}": \`pattern\` ${regex} carries flags (${regex.flags}), which JSON Schema cannot say`);
  }

  return regex.source;
}

// One field as a JSON Schema property, offering null where a sent null is kept
function fieldJson(field, where) {
  const types = [].concat(field.type);
  const minBound = types.length === 1 ? JSON_BOUNDS[types[0]] : undefined;
  const offered = keepsAsSent(null, field) ? [...types, 'null'] : types;

  return {
    ...(types.includes('any') ? {} : { type: offered.length === 1 ? offered[0] : offered }),
    ...(typeof field.description === 'string' ? { description: field.description } : {}),
    ...(Array.isArray(field.enum) ? { enum: field.enum } : {}),
    ...(Object.hasOwn(field, 'default') && typeof field.default !== 'function' ? { default: field.default } : {}),
    ...(field.pattern ? { pattern: patternSource(field.pattern, where) } : {}),
    ...(minBound && typeof field.min !== 'undefined' ? { [minBound]: field.min } : {}),
    ...(field.of ? { items: fieldJson(field.of, `${where}[]`) } : {}),
    ...(field.fields ? objectJson(field.fields, where) : {}),
  };
}

// One field: the preprocess resolves the value and raises the refusals, the
// inner schema validates the resolved shape
function fieldSchema(field, where, top) {
  assertField(field, where, top);

  return z.preprocess((raw, zctx) => resolveField(raw, field, zctx), shapeOf(field, where));
}

// The zod shape a resolved value must have. A union, never .optional(): a
// key-absent optional would silence the preprocess refusals.
function shapeOf(field, where) {
  const bases = [].concat(field.type).map((type) => baseSchema(type, field, where));

  return admitsNull(field) ? z.union([...bases, z.null(), z.undefined()]) : bases[0];
}

// A number, an open object and a type list can fall back to the author's
// default as written, so their resolved value admits null and undefined
function admitsNull(field) {
  const types = [].concat(field.type);

  return !(types.length === 1 && (field.fields || !['number', 'object'].includes(types[0])));
}

function baseSchema(type, field, where) {
  if (type === 'string') {
    return z.string();
  } else if (type === 'number') {
    return z.number();
  } else if (type === 'boolean') {
    return z.boolean();
  } else if (type === 'array') {
    return z.array(field.of ? fieldSchema(field.of, `${where}[]`, false) : z.any());
  } else if (type === 'object') {
    // Open (no `fields`): any object passes through whole, and like typeof, an array is an object
    return field.fields
      ? objectSchema(field.fields, where, false)
      : z.union([z.looseObject({}), z.array(z.any())]);
  }

  return z.any();
}

// Resolve one field's raw input: required, default, coercion, bounds, forced value, clean, refusals
function resolveField(raw, field, zctx) {
  // Required reads the RAW input, before any default: missing is undefined or ''
  if (field.required === true && (typeof raw === 'undefined' || raw === '')) {
    zctx.addIssue({ code: 'custom', message: 'missing', params: { required: true } });

    return raw;
  }

  const def = typeof field.default === 'function' ? field.default() : _.cloneDeep(field.default);
  // A forced value ignores what the caller sent, so the type step never judges it
  const coerced = coerce(typeof field.value === 'undefined' ? raw : undefined, field, def);

  if (coerced === WRONG_TYPE) {
    zctx.addIssue({ code: 'custom', message: wrongType(field) });

    return raw;
  }

  let value = bound(coerced, field);

  if (typeof field.value !== 'undefined') {
    value = _.cloneDeep(field.value);
  }

  if (field.clean instanceof RegExp) {
    value = value.replace(field.clean, '');
  } else if (typeof field.clean === 'function') {
    value = field.clean(value);
  }

  refuse(raw, value, field, zctx);

  return value;
}

// A sent value is kept as sent, else converted by the first member of its type
// that has a legal form for it, else WRONG_TYPE. The author's default is forced
// to a single type and never judged.
function coerce(raw, field, def) {
  const types = [].concat(field.type);

  if (typeof raw !== 'undefined') {
    if (keepsAsSent(raw, field)) {
      return raw;
    }

    const converted = types.map((type) => SENT_FORMS[type].converts(raw)).find((value) => typeof value !== 'undefined');

    return typeof converted === 'undefined' ? WRONG_TYPE : converted;
  }

  if (field.fields) {
    return isPlainObject(def) ? def : {};
  } else if (types.length > 1 || types.some((type) => matches(def, type))) {
    return def;
  } else if (types[0] === 'object') {
    return undefined;
  }

  return powertools.force(def, types[0]);
}

/**
 * Whether a sent value is of its field's declared type as sent, with no
 * conversion; a type list keeps what any member keeps. coerce() and the JSON
 * Schema's null offer both read it, so the two never disagree.
 * @param {*} value - The value as sent.
 * @param {object} field - The field declaration.
 * @returns {boolean}
 */
function keepsAsSent(value, field) {
  return [].concat(field.type).some((type) => SENT_FORMS[type].keeps(value, field));
}

// The refusal of a sent value no member of the field's type keeps or converts
function wrongType(field) {
  const types = [].concat(field.type);

  return types.length > 1 ? `must be one of the types [${types.join(', ')}]` : `must be ${/^[aeiou]/.test(types[0]) ? 'an' : 'a'} ${types[0]}`;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// A string that is plain decimal text once trimmed ('42', '-1', ' 2.5 ', '.5') and not too large to be finite
function numberFromString(value) {
  const number = typeof value === 'string' && DECIMAL_TEXT.test(value.trim()) ? Number(value) : NaN;

  return Number.isFinite(number) ? number : undefined;
}

// typeof semantics: null and arrays are objects
function matches(value, type) {
  return type === 'any' || typeof value === type || (type === 'array' && Array.isArray(value));
}

// Numbers clamp to [min, max]; strings and arrays truncate at max. A string or
// array shorter than min is refused (refuse()), never padded.
function bound(value, field) {
  const { min, max } = field;

  if (typeof value === 'number') {
    if (typeof min !== 'undefined' && value < min) {
      return min;
    }

    if (typeof max !== 'undefined' && value > max) {
      return max;
    }
  } else if (typeof max !== 'undefined' && (typeof value === 'string' || Array.isArray(value)) && value.length > max) {
    return value.slice(0, max);
  }

  return value;
}

// The refusals on the resolved value. enum and pattern judge only what the
// caller SENT (the author's default is presumed valid); min judges every
// string or array, sent or defaulted.
function refuse(raw, value, field, zctx) {
  const sent = typeof raw !== 'undefined';

  if (sent && Array.isArray(field.enum) && !field.enum.includes(value)) {
    zctx.addIssue({ code: 'custom', message: `must be one of [${field.enum.join(', ')}]` });
  }

  if (sent && field.pattern && (typeof value !== 'string' || value.search(field.pattern) === -1)) {
    zctx.addIssue({ code: 'custom', message: `must match ${field.pattern}` });
  }

  // Firestore cannot store an empty key, so a sent value no declaration strips is judged at every depth
  const emptyAt = sent && !field.fields && !field.of && typeof field.value === 'undefined' ? emptyKeyAt(value) : null;

  if (emptyAt) {
    zctx.addIssue({ code: 'custom', message: 'holds an empty key', path: emptyAt });
  }

  const isString = typeof value === 'string';

  if (typeof field.min !== 'undefined' && (isString || Array.isArray(value)) && value.length < field.min) {
    const plural = field.min === 1 ? '' : 's';

    zctx.addIssue({
      code: 'custom',
      message: isString ? `must be at least ${field.min} character${plural}` : `must have at least ${field.min} item${plural}`,
    });
  }
}

// The path to the first object in a value that holds an empty key (a list item
// by its index), or null when none does
function emptyKeyAt(value, path = []) {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  if (!Array.isArray(value) && Object.hasOwn(value, '')) {
    return path;
  }

  for (const [key, inner] of Object.entries(value)) {
    const found = emptyKeyAt(inner, [...path, key]);

    if (found) {
      return found;
    }
  }

  return null;
}

// A schema is author-written code: a malformed field throws, naming its path,
// instead of resolving into something nobody declared
function assertField(field, where, top) {
  const fail = (why) => {
    throw new Error(`Invalid schema at "${where}": ${why}`);
  };

  if (!isPlainObject(field)) {
    fail('a field is a plain object ({ type, ... })');
  }

  const unknown = Object.keys(field).filter((key) => !FIELD_KEYS.includes(key));
  if (unknown.length) {
    fail(`unknown key(s) ${unknown.join(', ')} (allowed: ${FIELD_KEYS.join(', ')})`);
  }

  const types = [].concat(field.type);
  if (!types.length || !types.every((type) => TYPES.includes(type))) {
    fail(`\`type\` must be one of ${TYPES.join(', ')}, or a list of them, received ${JSON.stringify(field.type)}`);
  }

  if (typeof field.required !== 'undefined' && typeof field.required !== 'boolean') {
    fail('`required` is a boolean: compute it in the schema function');
  }

  // Required is checked against the raw input, so a default could never apply
  if (field.required === true && Object.prototype.hasOwnProperty.call(field, 'default')) {
    fail('`required` never pairs with `default` (a required field has nothing to fall back to); use `min: 1` to refuse an empty defaulted value');
  }

  if (field.of && field.type !== 'array') {
    fail('`of` belongs to `type: \'array\'`');
  }

  if (field.fields && field.type !== 'object') {
    fail('`fields` belongs to `type: \'object\'`');
  }

  if (typeof field.path !== 'undefined' && (field.path !== true || !top)) {
    fail('`path` is `true` on a top-level field');
  }

  if (typeof field.description !== 'undefined' && typeof field.description !== 'string') {
    fail('`description` is a string');
  }
}

// The one message a refusal answers with
function describe(issue) {
  const where = issue.path.join('.');

  if (issue.params && issue.params.required) {
    return `Required key {${where}} is missing in settings`;
  }

  return `Invalid settings {${where}}: ${issue.message}`;
}

module.exports = { toZod, toJsonSchema, validate, pathParams, sentFields };
