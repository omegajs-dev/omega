/**
 * Firestore's typed values, which its REST API reads and writes a document in:
 * `encodeFields(data)` from a plain object, `decodeFields(fields)` back to one.
 */
const { isPlainObject } = require('@omega.js/config/merge');

/**
 * Encode a plain JS value as a Firestore typed value.
 */
function encodeValue(value) {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    // REST integers are string-encoded (int64)
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(encodeValue) } };
  }
  if (isPlainObject(value)) {
    return { mapValue: { fields: encodeFields(value) } };
  }
  throw new Error(`Cannot encode value of type ${typeof value} for Firestore`);
}

function encodeFields(obj) {
  const fields = {};
  for (const [key, value] of Object.entries(obj)) {
    fields[key] = encodeValue(value);
  }
  return fields;
}

/**
 * Decode a Firestore typed value back to plain JS.
 */
function decodeValue(typed) {
  if ('nullValue' in typed) return null;
  if ('booleanValue' in typed) return typed.booleanValue;
  if ('integerValue' in typed) return parseInt(typed.integerValue, 10);
  if ('doubleValue' in typed) return typed.doubleValue;
  if ('stringValue' in typed) return typed.stringValue;
  if ('timestampValue' in typed) return typed.timestampValue;
  if ('referenceValue' in typed) return typed.referenceValue;
  if ('arrayValue' in typed) return (typed.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in typed) return decodeFields(typed.mapValue.fields || {});
  return null;
}

function decodeFields(fields) {
  const obj = {};
  for (const [key, typed] of Object.entries(fields)) {
    obj[key] = decodeValue(typed);
  }
  return obj;
}

module.exports = { encodeFields, decodeFields };
