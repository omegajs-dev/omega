/**
 * Log redaction: what a request, a response, a user and a document may put on a log line.
 *
 * Google keeps every backend log line for the whole retention window, so the lines each
 * request writes pass through one of these first: no credential and no person's address,
 * name or phone number is on them. The rule: docs/shared/logging.md § PII and secrets.
 */

const { inspect } = require('node:util');
const { EDGE_KEY_HEADER } = require('@omega.js/config/edge-key');
const { isPlainObject } = require('@omega.js/config/merge');
const redactSecret = require('./redact-secret.js');

// The header channels a credential arrives on: the two context/authenticate.js reads (the
// bearer/API-key header and the admin key), the brand's edge key, and `cookie`, which can
// hold a sign-in of another program. Anything here is rendered presence + last-4 before it
// reaches a log line, and no error report holds it.
const CREDENTIAL_HEADERS = ['authorization', 'omega-admin-key', 'cookie', EDGE_KEY_HEADER];

// The credential FAMILIES a RESPONSE carries, at any depth, matched as the END of
// a key's NORMALIZED spelling (lower-cased, `-` and `_` stripped): `token` catches
// `access_token` and `signInToken`, `secret` catches `webhook_secret`.
const CREDENTIAL_RESPONSE_SUFFIXES = ['secret', 'token', 'password', 'privatekey', 'apikey'];

// The credential names no family suffix catches. `key` is what a webhook's address carries.
const CREDENTIAL_RESPONSE_KEYS = ['sessioncookie', 'key'];

// One parameter of a web address: its separator, its name, its value.
const URL_PARAMETER = /([?&])([^=?&#\s]{1,64})=[^&#\s"']+/g;

// What a credential that is not a string logs as. A connection's whole `token`
// object IS the credential (the access and refresh pair together), so it is
// replaced as one piece instead of being walked key by key.
const REDACTED_OBJECT = '***(redacted object)';

// What a person's address, name or phone number logs as.
const HIDDEN = '***';

// The keys a person stands under, in normalizeKey()'s spelling: omega's own for a name, a phone
// number and a picture, the claims a linked account keeps (`given_name`, `family_name`), and
// `identity`, that account's profile, whose own keys each service names as it likes.
const PERSON_KEYS = [
  'firstname', 'lastname', 'givenname', 'familyname', 'displayname',
  'phone', 'phonenumber', 'telephone', 'photourl', 'personal', 'identity',
];

// The keys that name a person only beside an address: a product has a `name` too.
const NAME_KEYS = ['name', 'customername'];

// An address is looked for word by word: a path such as `node_modules/@omega.js/web` holds
// none, and a text of any length costs one pass.
const WORD = /[^\s/:<>()",;]+/g;
const WORD_END = /[\s/:<>()",;]/;
const ADDRESS = /^@*[^@]+@.+\.\p{L}/u;

// The @ of an address in a web address: percent-encoded, and once more in one inside another
const ENCODED_AT = /%(?:25)*40/g;

// How much of one text a line of the request shows
const SHOWN_LENGTH = 100;

// The longest an address can be: RFC 5321 §4.5.3.1 allows 64 characters before its @, 255 after
const ADDRESS_LENGTH = 320;

// Where a service's event holds its id and its type: Stripe, PayPal, Chargebee, Coinbase,
// Beehiiv, SendGrid and Chargeblast
const EVENT_ID_KEYS = ['id', 'event_id', 'sg_event_id', 'alertId'];
const EVENT_TYPE_KEYS = ['type', 'event_type', 'event', 'alertType'];

/**
 * The user projection a log line may carry: who the caller is, the plan the
 * request runs under, and the roles that gate it.
 *
 * Built by ALLOW-LIST, not by redacting known-secret keys. The raw document
 * carries `api.privateKey` — a live credential — so logging the doc wrote a
 * durable copy of every caller's key into Cloud Logging on every authenticated
 * request. An allow-list also means a field added to the account schema later
 * stays off the line until somebody puts it here deliberately.
 * @param {object} user - The user document (ctx.user)
 * @returns {object} { id, plan: { id, status }, roles: string[] }
 */
function projectUserForLog(user) {
  const roles = user?.roles && typeof user.roles === 'object' ? user.roles : {};

  return {
    id: user?.auth?.uid || null,
    plan: {
      id: user?.subscription?.product?.id || null,
      status: user?.subscription?.status || null,
    },
    // Names of the ENABLED roles only. `roles` is a $passthrough group, so a
    // consumer can hang an arbitrary value off it; emitting names keeps any
    // such value off the line.
    roles: Object.keys(roles).filter((role) => roles[role] === true),
  };
}

/**
 * A COPY of `source` with every credential channel rendered by `render`.
 * A copy because ctx.request.headers IS req.headers — redacting in place
 * would break the authentication the line is describing.
 * @param {object} source - The request headers.
 * @param {string[]} channels - Lower-cased key names to redact.
 * @param {function} render - (value, key) → the string to log instead.
 * @returns {object} A shallow copy, credential channels replaced.
 */
function redactChannels(source, channels, render) {
  const object = source && typeof source === 'object' ? source : {};
  const redacted = { ...object };

  for (const key of Object.keys(object)) {
    if (channels.includes(key.toLowerCase())) {
      redacted[key] = render(`${object[key] || ''}`, key.toLowerCase());
    }
  }

  return redacted;
}

/**
 * The headers a log line may carry. An API key authenticates as
 * `Authorization: Bearer <api.privateKey>`, so the raw headers line would write a
 * live credential into Cloud Logging on every API-key request. The auth scheme
 * survives: it says WHICH lane the caller used, which is the diagnostic value
 * of the line. Every other header is a text, for a proxy adds the request's whole address.
 * @param {object} headers - ctx.request.headers
 * @returns {object} A copy safe to log.
 */
function redactHeadersForLog(headers) {
  const redacted = redactChannels(headers, CREDENTIAL_HEADERS, (value, key) => {
    const scheme = key === 'authorization' ? /^(\S+\s+)(.+)$/.exec(value) : null;

    return scheme ? `${scheme[1]}${redactSecret(scheme[2])}` : redactSecret(value);
  });

  return redactDataForLog(redacted);
}

/**
 * The request data a log line may carry: credentials and the person hidden at any depth
 * as on the response side (which covers the payload lanes `apiKey` and
 * `authenticationToken`), a long text (an image as base64) cut to SHOWN_LENGTH, every
 * other field intact. The line is the primary request trace and stays readable.
 * @param {object} data - ctx.request.data, or ctx.data
 * @returns {object} A copy safe to log.
 */
function redactDataForLog(data) {
  const object = data && typeof data === 'object' ? data : {};

  return { ...redactResponseForLog(object, SHOWN_LENGTH) };
}

/**
 * A body that is somebody else's words about a person, as a log line may carry it: its
 * field names, and the id and the type of the event it tells of. Each service names a
 * payer in keys of its own, so no list of keys would hide them all.
 * @param {*} body - The body as sent: one event, or a list of them.
 * @returns {{ fields: string, id?: string, type?: string }}
 */
function describeBodyForLog(body) {
  // A body nobody could parse is its raw bytes, which have no fields
  const items = [body].flat().filter(isPlainObject);
  // Coinbase holds the event one level down, under `event`
  const events = items.map((item) => (isPlainObject(item.event) ? item.event : item));
  const valuesOf = (keys) => {
    const values = events.map((event) => keys.map((key) => event[key]).find((value) => ['string', 'number'].includes(typeof value)));

    return [...new Set(values)].filter(Boolean).join(', ') || undefined;
  };

  return {
    fields: redactTextForLog(keyNames(Object.assign({}, ...items))),
    ...redactDataForLog({ id: valuesOf(EVENT_ID_KEYS), type: valuesOf(EVENT_TYPE_KEYS) }),
  };
}

/**
 * A response or request payload as a log line may carry it, at any depth and whatever a
 * key's case: a credential rendered by `redactSecret()`, what stands under a person's key
 * as `***`, and any other text through redactTextForLog().
 *
 * Only the path to a hidden value is copied, a clean branch comes back as the SAME
 * reference, so the object `res.json()` sends next is never written through.
 * @param {*} response - Whatever respond() is about to send, or ctx.request.data.
 * @param {number} [maxLength] - How much of each text is shown (default: all of it).
 * @returns {*} A value safe to log; a number, a boolean or nothing passes through.
 */
function redactResponseForLog(response, maxLength) {
  if (typeof response === 'string') {
    return redactTextForLog(response, maxLength);
  }

  if (!response || typeof response !== 'object') {
    return response;
  }

  // Anything that serializes itself is walked through THAT shape: the walk
  // reads own properties, and a Date has none, so a walked Date logged as `{}`
  // where JSON.stringify would have shown its ISO string.
  if (typeof response.toJSON === 'function') {
    return redactResponseForLog(response.toJSON(), maxLength);
  }

  if (Array.isArray(response)) {
    const items = response.map((item) => redactResponseForLog(item, maxLength));

    return items.some((item, index) => item !== response[index]) ? items : response;
  }

  const holdsAddress = Object.values(response).some(isAddress);
  let redacted = null;

  for (const [key, value] of Object.entries(response)) {
    const next = redactField(normalizeKey(key), value, { holdsAddress, maxLength });

    if (next !== value) {
      redacted = redacted || { ...response };
      redacted[key] = next;
    }
  }

  return redacted || response;
}

/**
 * What one field of a payload logs as.
 * @param {string} name - The key, in normalizeKey()'s spelling.
 * @param {*} value - The value it holds.
 * @param {object} options
 * @param {boolean} options.holdsAddress - Whether an address stands beside it.
 * @param {number} [options.maxLength] - How much of each text is shown.
 * @returns {*} The rendered value.
 */
function redactField(name, value, { holdsAddress, maxLength }) {
  if (isCredentialResponseKey(name)) {
    return renderCredential(value);
  }

  if (PERSON_KEYS.includes(name) || (holdsAddress && NAME_KEYS.includes(name))) {
    // An empty field says so: it gives nobody away
    return value ? HIDDEN : value;
  }

  return redactResponseForLog(value, maxLength);
}

/**
 * A text as a log line may carry it: `***` for every credential and every name or phone
 * number in a web address, and for every email address. An error is read as the console
 * prints it: a service's refusal can quote the address it refused.
 * @param {*} value - A text, or anything else the console can print.
 * @param {number} [maxLength] - How much of it is shown (default: all of it).
 * @returns {string} The text without them.
 */
function redactTextForLog(value, maxLength = Infinity) {
  const text = typeof value === 'string' ? value : inspect(value);

  if (text.length <= maxLength) {
    return hideInText(text);
  }

  // Cut first: a long text would be read whole for the part that is shown. A word that stands
  // across the cut is read to its end, for it may be an address
  const [across] = text.slice(maxLength, maxLength + ADDRESS_LENGTH).split(WORD_END, 1);
  const shown = hideInText(`${text.slice(0, maxLength)}${across}`);

  return `${shown.slice(0, maxLength)}... [truncated ${text.length - maxLength} chars]`;
}

// Every credential, name, phone number and address in a text, as `***`
function hideInText(text) {
  const hidden = text.replace(URL_PARAMETER, (parameter, separator, name) =>
    (isHiddenParameter(normalizeKey(name)) ? `${separator}${name}=${HIDDEN}` : parameter));

  if (!hidden.includes('@') && hidden.search(ENCODED_AT) < 0) {
    return hidden;
  }

  const shown = hidden.replace(WORD, (word) => (ADDRESS.test(word.replace(ENCODED_AT, '@')) ? HIDDEN : word));

  // An address with a space around it, as a phone's keyboard leaves one
  return shown.trim() === HIDDEN ? HIDDEN : shown;
}

// Whether what stands under a name in a web address is hidden, as it is in a payload
function isHiddenParameter(name) {
  return isCredentialResponseKey(name) || PERSON_KEYS.includes(name);
}

// Whether a value is an email address and nothing more
function isAddress(value) {
  return typeof value === 'string' && value.length <= ADDRESS_LENGTH && value.includes('@') && hideInText(value) === HIDDEN;
}

/**
 * The top-level key names of a payload, for a log line that must not carry the payload: a
 * document can hold a person's name, consent and IP. Its SHAPE is what a log reader needs,
 * and the values belong at `ctx.debug` or nowhere.
 * @param {*} value - Any payload (a non-object reads as nothing).
 * @returns {string} Comma-joined top-level key names, or '(none)'.
 */
function keyNames(value) {
  const keys = value && typeof value === 'object' ? Object.keys(value) : [];

  return keys.length ? keys.join(', ') : '(none)';
}

/**
 * How a line names a device: by the end of its push token, since whoever holds the whole
 * one can push to it.
 * @param {*} token - The push token, as an admin's request or a record holds it
 * @returns {string} Its last eight characters, after an ellipsis
 */
function shownToken(token) {
  return `…${String(token).slice(-8)}`;
}

/**
 * What a value under a credential key logs as.
 * @param {*} value - The value the credential key holds.
 * @returns {*} The rendered value.
 */
function renderCredential(value) {
  // An absent credential says so: "no token stored" is a diagnostic the line
  // exists for, and it gives nothing away. A flag or a count under a
  // credential-shaped name (`hasPassword: true`) is not a secret either.
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return value;
  }

  return typeof value === 'string' ? redactSecret(value) : REDACTED_OBJECT;
}

/**
 * Whether a response key names a credential.
 * @param {string} name - The key, in normalizeKey()'s spelling.
 * @returns {boolean}
 */
function isCredentialResponseKey(name) {
  return CREDENTIAL_RESPONSE_KEYS.includes(name)
    || CREDENTIAL_RESPONSE_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

// One spelling for `firstName`, `first_name` and `First-Name`
function normalizeKey(key) {
  return key.toLowerCase().replace(/[-_]/g, '');
}

module.exports = {
  CREDENTIAL_HEADERS,
  projectUserForLog,
  redactHeadersForLog,
  redactDataForLog,
  describeBodyForLog,
  redactResponseForLog,
  redactTextForLog,
  shownToken,
  keyNames,
};
