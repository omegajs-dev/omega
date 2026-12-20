/**
 * Shared utilities for marketing campaign routes: the doc a create stores, the
 * writes an edit makes, and the one empty test both read.
 */
const _ = require('lodash');
const moment = require('moment');
const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { normalizeSendAt } = require('../../../libraries/email/prepare.js');
const { checkRecurrence } = require('../../../libraries/email/constants.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

// Fields that live at the doc level, not inside doc.settings
const DOC_LEVEL_FIELDS = ['id', 'sendAt', 'type', 'recurrence', 'generator', 'recurringId'];

// The fields every campaign has, which an edit cannot clear
const UNCLEARABLE_FIELDS = ['name', 'subject', 'type', 'sendAt'];

/**
 * Whether a campaign field is empty: an empty field is a key the campaign does
 * not hold. `false` and `0` are values.
 * @param {*} value
 * @returns {boolean}
 */
function isEmptyField(value) {
  return value === undefined
    || value === null
    || value === ''
    || (Array.isArray(value) && !value.length)
    || (_.isPlainObject(value) && !Object.keys(value).length);
}

/**
 * Separate settings into doc-level fields and nested settings.
 * A doc-level field the caller did not give is left out; a send time of 'now' is
 * the current second. Settings keep only set values, at every depth.
 * @param {object} data - The validated create
 * @param {string} [uid] - The admin saving it, stamped as `_testUid` on a test campaign
 * @returns {{docFields: object, campaignSettings: object, now: object}}
 * @throws {Error} A coded 400 for a send time or recurrence that cannot be scheduled
 */
function buildCampaignDoc(data, uid) {
  const now = moment();

  if (data.recurrence) {
    checkRecurrence(data.recurrence);
  }

  const docFields = {
    ...(data.sendAt ? { sendAt: normalizeSendAt(data.sendAt) ?? now.unix() } : {}),
    ...(data.type ? { type: data.type } : {}),
    ...(data.recurrence ? { recurrence: data.recurrence } : {}),
    ...(data.generator ? { generator: data.generator } : {}),
    ...(data.recurringId ? { recurringId: data.recurringId } : {}),
  };

  const campaignSettings = stripEmpty(withTestUid(_.omit(data, DOC_LEVEL_FIELDS), uid));

  return { docFields, campaignSettings, now };
}

/**
 * The writes of an edit: a value replaces the stored one, an empty value removes
 * the key. Doc-level fields are written whole; a settings object is entered key
 * by key, so a key it does not name is kept.
 * @param {object} edits - The validated fields the request sent (sentFields())
 * @param {string} uid - The admin saving it, stamped as `_testUid` when `test` is on
 * @returns {Array<[FieldPath, *]>} Each path and its value or `FieldValue.delete()`
 * @throws {Error} A coded 400 for an empty name, subject, type or send time, or a recurrence that cannot be scheduled
 */
function buildCampaignEdit(edits, uid) {
  const fields = withTestUid(_.omit(edits, 'id'), uid);
  const cleared = UNCLEARABLE_FIELDS.find((key) => key in fields && isEmptyField(fields[key]));

  if (cleared) {
    throw errorWithCode(`Campaign field "${cleared}" cannot be cleared`, 400);
  }

  if (!isEmptyField(fields.recurrence)) {
    checkRecurrence(fields.recurrence);
  }

  return Object.entries(fields).flatMap(([key, value]) => {
    if (key === 'sendAt') {
      return [writeOf(['sendAt'], normalizeSendAt(value) ?? moment().unix())];
    }

    return DOC_LEVEL_FIELDS.includes(key) ? [writeOf([key], value)] : settingsWrites(['settings', key], value);
  });
}

// A test campaign carries the admin who saved it, one that is not carries no one
function withTestUid(settings, uid) {
  return 'test' in settings ? { ...settings, _testUid: settings.test === true ? uid : null } : settings;
}

// An object without its empty values at every depth, nor the objects they leave empty
function stripEmpty(object) {
  return _.omitBy(_.mapValues(object, (value) => (_.isPlainObject(value) ? stripEmpty(value) : value)), isEmptyField);
}

// A settings value: a non-empty object is entered key by key, anything else written whole
function settingsWrites(path, value) {
  return _.isPlainObject(value) && !isEmptyField(value)
    ? Object.entries(value).flatMap(([key, inner]) => settingsWrites([...path, key], inner))
    : [writeOf(path, value)];
}

// One write at a FieldPath, so a key holding a `.` stays one key
function writeOf(path, value) {
  return [new FieldPath(...path), isEmptyField(value) ? FieldValue.delete() : value];
}

module.exports = { buildCampaignDoc, buildCampaignEdit };
