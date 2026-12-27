/**
 * Campaign Payload
 * Pure transforms between the campaign editor's form data and the campaign
 * route's body: no DOM, no requests.
 */

import { UTM_KEYS } from '@omega.js/client/modules/attribution.js';

/**
 * Turn the editor's form data into the campaign route's payload. Every field the
 * editor shows for the campaign's type is named, blank or not: an edit removes a
 * field it is sent empty and keeps one it is not sent.
 * @param {object} formData - FormManager data, the fields under `campaign`
 * @returns {object} The payload the route takes
 */
export function buildCampaignPayload(formData) {
  const c = formData.campaign || {};
  const type = c.type || 'email';
  const providersCb = c.providers || {};
  const utm = c.utm || {};

  const payload = {
    type,
    name: trimmed(c.name),
    subject: trimmed(c.subject),
    sendAt: dateTimeToISO(c.date, c.time),

    // Config: no provider ticked is an empty list, which sends through the campaigns role alone
    test: Boolean(c.test),
    providers: Object.keys(providersCb).filter((p) => providersCb[p]),

    // Targeting
    all: Boolean(c.all),
    lists: csvToArray(c.lists),
    segments: csvToArray(c.segments),
    excludeSegments: csvToArray(c.excludeSegments),

    // Advanced
    group: trimmed(c.group),
    categories: csvToArray(c.categories),
    utm: Object.fromEntries(UTM_KEYS.map((key) => [key, trimmed(utm[key])])),

    recurrence: c.recurring ? recurrenceOf(c.recurrence || {}) : null,
  };

  if (type === 'email') {
    payload.preheader = trimmed(c.preheader);
    payload.template = c.template;
    payload.sender = c.sender;
    payload.data = { content: { message: c.content || '', discountCode: trimmed(c.discountCode) } };
  }

  if (type === 'push') {
    const filters = c.filters || {};

    payload.icon = trimmed(c.icon);
    payload.clickAction = trimmed(c.clickAction);
    payload.filters = { tags: csvToArray(filters.tags), owner: trimmed(filters.owner) };
  }

  return payload;
}

// A text field's value, '' when blank
function trimmed(value) {
  return (value || '').trim();
}

// The schedule of a ticked "recurring" box, with the fields its pattern reads
function recurrenceOf(rec) {
  const pattern = rec.pattern || 'monthly';
  const recurrence = {
    pattern,
    hour: parseInt(rec.hour, 10) || 0,
    minute: parseInt(rec.minute, 10) || 0,
    day: recurrenceDay(pattern, rec.day),
  };

  if (pattern === 'monthly-weekday') {
    recurrence.nth = parseInt(rec.nth, 10) || 1;
  }
  if (pattern === 'yearly') {
    recurrence.month = parseInt(rec.month, 10) || 1;
  }

  return recurrence;
}

/**
 * Whether a recurrence pattern's day is a day of the week (0 to 6, 0 is Sunday),
 * rather than a day of the month (1 to 31).
 * @param {string} pattern - weekly | monthly | monthly-weekday | quarterly | yearly
 * @returns {boolean}
 */
export function isWeekdayPattern(pattern) {
  return pattern === 'weekly' || pattern === 'monthly-weekday';
}

/**
 * A recurrence's day as a number: 1 when it is missing or unreadable, or is 0
 * where the pattern has no day 0.
 * @param {string} pattern
 * @param {string|number} [day]
 * @returns {number}
 */
export function recurrenceDay(pattern, day) {
  const number = parseInt(day, 10);

  return number === 0 && isWeekdayPattern(pattern) ? 0 : number || 1;
}

/**
 * The editor's UTC date and time as the route's `sendAt`.
 * @param {string} date - `YYYY-MM-DD`
 * @param {string} time - `HH:MM`
 * @returns {string} An ISO string, or `now` when either is empty
 */
export function dateTimeToISO(date, time) {
  if (!date || !time) {
    return 'now';
  }
  return `${date}T${time}:00Z`;
}

/**
 * A comma-separated field as a list of trimmed, non-empty entries.
 * @param {string|string[]} value - the field's text, or a list already
 * @returns {string[]}
 */
export function csvToArray(value) {
  if (!value) {
    return [];
  }
  // Handle both string and array inputs
  if (Array.isArray(value)) {
    return value;
  }
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * A recurrence moved so its seed falls on this date: the hour and minute, plus
 * the day, nth and month fields its pattern reads, for the backend cron.
 * @param {object} recurrence - the template's recurrence, left untouched
 * @param {Date} date - the new seed time
 * @returns {object} A new recurrence
 */
export function recurrenceForDate(recurrence, date) {
  const next = { ...recurrence };

  next.hour = date.getUTCHours();
  next.minute = date.getUTCMinutes();
  if (next.pattern === 'weekly') {
    next.day = date.getUTCDay();
  } else if (next.pattern === 'monthly-weekday') {
    next.day = date.getUTCDay();
    // Which occurrence of this weekday falls on this date (1st, 2nd, 3rd, 4th)
    next.nth = Math.ceil(date.getUTCDate() / 7);
  } else if (next.pattern === 'monthly' || next.pattern === 'quarterly') {
    next.day = date.getUTCDate();
  } else if (next.pattern === 'yearly') {
    next.month = date.getUTCMonth() + 1;
    next.day = date.getUTCDate();
  }

  return next;
}
