/**
 * SendGrid provider: API helpers for contacts and Single Sends. It serves the
 * campaigns role (its row in @omega.js/config's EMAIL_PROVIDERS lists the
 * operations its callers use), reached through Marketing.roleProvider() by
 * marketing/index.js and the daily prune.
 */
const fetch = require('wonderful-fetch');
// The one Omega instance, read at call time: this module first loads while
// index.js is still evaluating (a circular require), when its export is not whole yet
const instance = () => require('../../../index.js');
const { SENDGRID_TIMEOUT_MS, resolveFieldValues, fieldsForProvider, tempSegmentPrefix } = require('../constants.js');
const env = require('../../env.js');
const { redactTextForLog } = require('../../../helpers/log-redaction.js');

const BASE_URL = 'https://api.sendgrid.com/v3';

// --- Internal helpers ---

function headers() {
  return {
    'Authorization': `Bearer ${env.get('SENDGRID_API_KEY')}`,
  };
}

// Cached field name → SendGrid ID map (e.g., { brand_id: 'e1_T', user_auth_uid: 'e2_T' })
let _fieldIdCache = null;

/**
 * Fetch custom field definitions from SendGrid and build a name → id map.
 * Cached in memory for the lifetime of the process.
 *
 * @param {object} [options] - { ctx }: the Context to log through (default the console)
 * @returns {object} Map of field name → SendGrid field ID
 */
async function resolveFieldIds({ ctx = console } = {}) {
  if (_fieldIdCache) {
    return _fieldIdCache;
  }

  try {
    const data = await fetch(`${BASE_URL}/marketing/field_definitions`, {
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    _fieldIdCache = {};

    for (const field of (data.custom_fields || [])) {
      _fieldIdCache[field.name] = field.id;
    }

    ctx.log(`SendGrid resolveFieldIds: ${Object.keys(_fieldIdCache).length} fields loaded:`, _fieldIdCache);

    return _fieldIdCache;
  } catch (e) {
    ctx.error('SendGrid resolveFieldIds error:', redactTextForLog(e));
    return {};
  }
}

// Cached sender from_email → sender_id map
let _senderIdCache = null;

/**
 * Fetch sender identities from SendGrid and build a from_email → id map.
 * Sender identities are made by the manager's `campaigns` service (its
 * `sender-identity` operation), one per row of `SENDERS`.
 * Cached in memory for the lifetime of the process.
 *
 * @returns {object} Map of from_email → sender ID (integer)
 */
async function resolveSenderIds() {
  if (_senderIdCache) {
    return _senderIdCache;
  }

  try {
    const data = await fetch(`${BASE_URL}/verified_senders`, {
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    _senderIdCache = {};

    for (const sender of (data?.results || [])) {
      if (sender.from_email) {
        _senderIdCache[sender.from_email] = sender.id;
      }
    }

    console.log(`SendGrid resolveSenderIds: ${Object.keys(_senderIdCache).length} senders loaded:`, redactTextForLog(_senderIdCache));

    return _senderIdCache;
  } catch (e) {
    console.error('SendGrid resolveSenderIds error:', redactTextForLog(e));
    return {};
  }
}

// Cached segment name → SendGrid segment ID map
let _segmentIdCache = null;

/**
 * Fetch segment definitions from SendGrid and build a name → id map.
 * Segments are created by OMEGA with names matching the SSOT keys in constants.js.
 * Cached in memory for the lifetime of the process.
 *
 * @returns {object} Map of segment name → SendGrid segment ID
 */
async function resolveSegmentIds() {
  if (_segmentIdCache) {
    return _segmentIdCache;
  }

  try {
    const data = await fetch(`${BASE_URL}/marketing/segments/2.0`, {
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    _segmentIdCache = {};

    for (const segment of (data.results || [])) {
      _segmentIdCache[segment.name] = segment.id;
    }

    console.log(`SendGrid resolveSegmentIds: ${Object.keys(_segmentIdCache).length} segments loaded:`, redactTextForLog(_segmentIdCache));

    return _segmentIdCache;
  } catch (e) {
    // Thrown, not an empty map: an empty map reads as every key unknown, a coded
    // 400 config fault, while an outage is a code-less failure (success: false)
    console.error('SendGrid resolveSegmentIds error:', redactTextForLog(e));
    throw e;
  }
}

// --- Dynamic Segments (the brand's temp segments) ---

/**
 * Fetch a segment's query_dsl by ID.
 */
async function getSegmentQuery(segmentId) {
  const data = await fetch(`${BASE_URL}/marketing/segments/2.0/${segmentId}`, {
    response: 'json',
    headers: headers(),
    timeout: SENDGRID_TIMEOUT_MS,
  });
  return data.query_dsl;
}

/**
 * Make a temporary segment of the brand's, under the name the manager's sweep knows. Usable
 * at once, since SendGrid evaluates it at dispatch (docs/backend/marketing-campaigns.md).
 *
 * @param {string} brandId - The brand's id, which its name starts with
 * @param {string} where - The conditions a contact has to meet
 * @returns {Promise<{ segmentId: string, cleanup: () => Promise<void> }>}
 */
async function createTempSegment(brandId, where) {
  const query = `SELECT contact_id, updated_at FROM contact_data WHERE ${where}`;
  const name = `${tempSegmentPrefix(brandId || 'global')}${Date.now()}`;

  console.log('SendGrid createTempSegment: creating temp segment', { name, query: redactTextForLog(query) });

  const start = Date.now();
  const data = await fetch(`${BASE_URL}/marketing/segments/2.0`, {
    method: 'post',
    response: 'json',
    headers: headers(),
    timeout: SENDGRID_TIMEOUT_MS,
    body: { name, query_dsl: query },
  });

  console.log(`SendGrid createTempSegment: created in ${Date.now() - start}ms`, { id: data.id, contacts_count: data.contacts_count });

  return {
    segmentId: data.id,
    cleanup: async () => {
      try {
        await fetch(`${BASE_URL}/marketing/segments/2.0/${data.id}`, {
          method: 'delete',
          headers: headers(),
          timeout: SENDGRID_TIMEOUT_MS,
        });
        console.log(`SendGrid cleanup: deleted temp segment ${data.id} (${name})`);
      } catch (e) {
        console.error(`SendGrid cleanup: failed to delete temp segment ${data.id}:`, redactTextForLog(e.message));
      }
    },
  };
}

/**
 * Create a temporary segment of one address alone, whichever brand's contact it is.
 *
 * @param {string} address - The address, in small letters as SendGrid keeps one
 * @param {string} brandId - The brand the segment is made for
 * @returns {Promise<{ segmentId: string, cleanup: () => Promise<void> }>}
 */
function createAddressSegment(address, brandId) {
  return createTempSegment(brandId, `email = '${address.replaceAll("'", "''")}'`);
}

/**
 * Create a temporary segment that ANDs existing segment queries with a brand_id filter:
 * SendGrid's send_to.segment_ids is a UNION (OR), never an intersection.
 *
 * @param {string[]} segmentIds - Original segment IDs to combine (ANDed together)
 * @param {string} brandId - Brand ID to scope to (injected as AND brand_id = '<brandId>')
 * @param {object} [options]
 * @param {boolean} [options.skipBrandFilter] - If true, don't add brand_id condition (used for the segments to leave out)
 * @returns {Promise<{ segmentId: string, cleanup: () => Promise<void> }|null>} null when a segment has no condition
 */
async function createBrandScopedSegment(segmentIds, brandId, options = {}) {
  console.log('SendGrid createBrandScopedSegment: starting', { segmentIds, brandId, options });

  const whereParts = [];

  if (!options.skipBrandFilter && brandId) {
    whereParts.push(`"brand_id" = '${brandId}'`);
    console.log(`SendGrid createBrandScopedSegment: added brand filter — "brand_id" = '${brandId}'`);
  }

  for (const id of segmentIds) {
    console.log(`SendGrid createBrandScopedSegment: fetching query for segment ${id}...`);
    const query = await getSegmentQuery(id);
    console.log(`SendGrid createBrandScopedSegment: segment ${id} query_dsl:`, redactTextForLog(query || '(empty)'));

    // A segment with no condition would drop out of the AND and widen the
    // audience to the whole brand, so the scoped segment resolves to nothing
    const whereMatch = query && query.match(/WHERE\s+(.+)$/is);

    if (!whereMatch) {
      console.warn(`SendGrid createBrandScopedSegment: segment ${id} has no WHERE clause, returning null`);
      return null;
    }

    whereParts.push(`(${whereMatch[1].trim()})`);
    console.log(`SendGrid createBrandScopedSegment: extracted WHERE clause from ${id}:`, redactTextForLog(whereMatch[1]));
  }

  if (whereParts.length === 0) {
    console.warn('SendGrid createBrandScopedSegment: no conditions resolved, returning null');
    return null;
  }

  return createTempSegment(brandId, whereParts.join(' AND '));
}

// --- Contact Management ---

/**
 * Upsert contacts to SendGrid Marketing Contacts.
 * Creates if new, merges/overwrites fields if existing.
 *
 * @param {object} options
 * @param {Array<object>} options.contacts - Array of contact objects ({ email, first_name, last_name, custom_fields })
 * @param {Array<string>} [options.listIds] - List IDs to add contacts to
 * @param {object} [options.ctx] - The Context to log through (default the console)
 * @returns {{ success: boolean, jobId?: string, error?: string }}
 */
async function upsertContacts({ contacts, listIds, ctx = console }) {
  try {
    const body = { contacts };

    if (listIds && listIds.length) {
      body.list_ids = listIds;
    }

    const data = await fetch(`${BASE_URL}/marketing/contacts`, {
      method: 'put',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
      body,
    });

    if (data.job_id) {
      return { success: true, jobId: data.job_id };
    }

    return { success: false, error: data.errors?.[0]?.message || 'Unknown error' };
  } catch (e) {
    ctx.error('SendGrid upsertContacts error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

/**
 * Look up a SendGrid contact by email: its id, email, list_ids, custom_fields and more. A
 * contact of any brand of the company is found, so its `list_ids` say whose it is.
 *
 * @param {string} email
 * @returns {Promise<object|null>} The contact, or null when SendGrid has none with the address
 * @throws {Error} When SendGrid did not answer whether it has one
 */
async function findContact(email) {
  let searchData;

  try {
    searchData = await fetch(`${BASE_URL}/marketing/contacts/search/emails`, {
      method: 'post',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
      body: { emails: [email] },
    });
  } catch (e) {
    // SendGrid's way to say that it has nobody with the address
    if (e.status === 404) {
      return null;
    }

    throw e;
  }

  // One address was asked for, so the one entry is its own, however SendGrid spells it
  const [found] = Object.values(searchData?.result || {});

  if (!found) {
    throw new Error('SendGrid did not say whether it has the contact');
  }

  return found.contact || null;
}

/**
 * Remove a contact from SendGrid by email address.
 *
 * @param {string} email
 * @param {object} [options] - { ctx }: the Context to log through (default the console)
 * @returns {{ success: boolean, jobId?: string, skipped?: boolean, error?: string }}
 */
async function removeContact(email, { ctx = console } = {}) {
  try {
    // Step 1: Get contact ID by email
    const contact = await findContact(email);

    if (!contact?.id) {
      return { success: true, skipped: true, reason: 'Contact not found' };
    }

    const contactId = contact.id;

    // Step 2: Delete contact by ID
    const deleteData = await fetch(`${BASE_URL}/marketing/contacts?ids=${contactId}`, {
      method: 'delete',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    if (deleteData.job_id) {
      return { success: true, jobId: deleteData.job_id };
    }

    return { success: false, error: deleteData.errors?.[0]?.message || 'Delete failed' };
  } catch (e) {
    ctx.error('SendGrid removeContact error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

/**
 * Get this brand's SendGrid Marketing list ID, read from
 * `marketing.campaigns.providers.sendgrid.listId`, which the manager's
 * `campaigns` service writes at onboarding (as Beehiiv's `publicationId`).
 *
 * A brand not yet onboarded logs a warning and gets null: the sync still
 * succeeds, but the contact lands in SendGrid's global pool, not the brand's
 * list. Fix: run the manager's `campaigns` service to populate the config.
 *
 * @param {object} [options] - { ctx }: the Context to log through (default the console)
 * @returns {string|null} List ID or null if not configured
 */
function getListId({ ctx = console } = {}) {
  const listId = instance().config.marketing?.campaigns?.providers?.sendgrid?.listId;

  if (!listId) {
    ctx.warn(
      'SendGrid: marketing.campaigns.providers.sendgrid.listId is not set in config. '
      + 'Contact will be added to All Contacts only, not the brand list. '
      + 'Run OMEGA to populate.',
    );
    return null;
  }

  return listId;
}

// --- Single Sends (Campaigns) ---

/**
 * Create a Single Send (marketing campaign).
 * @param {object} options
 * @param {string} options.name - Campaign name
 * @param {string} options.subject - Email subject
 * @param {string} options.htmlContent - Complete rendered HTML email
 * @param {object} options.from - { email, name }
 * @param {object} options.sendTo - { list_ids?, segment_ids?, all? }
 * @param {number} [options.asmGroupId] - Unsubscribe group ID
 * @param {Array<string>} [options.categories] - Email categories
 * @returns {{ success: boolean, id?: string, error?: string }}
 */
async function createSingleSend({ name, subject, htmlContent, from, sendTo, excludeSegments, asmGroupId, categories }) {
  try {
    const body = {
      name,
      send_to: sendTo,
      email_config: {
        subject,
        editor: 'code',
        html_content: htmlContent,
        generate_plain_content: true,
      },
    };

    // Resolve sender_id from registered Sender Identities (created by OMEGA)
    if (from) {
      const senderIdMap = await resolveSenderIds();
      const senderId = senderIdMap[from.email];

      if (senderId) {
        body.email_config.sender_id = senderId;
      } else {
        return {
          success: false,
          error: `No SendGrid Sender Identity found for "${from.email}". Run \`npm run manage -- --service=campaigns\` to create one.`,
        };
      }
    }

    if (asmGroupId) {
      body.email_config.suppression_group_id = asmGroupId;
    }

    if (categories && categories.length) {
      body.email_config.categories = categories;
    }

    if (excludeSegments && excludeSegments.length) {
      body.send_to = body.send_to || {};
      body.send_to.exclude_segment_ids = excludeSegments;
    }

    console.log('SendGrid createSingleSend body:', JSON.stringify(body, null, 2));

    const data = await fetch(`${BASE_URL}/marketing/singlesends`, {
      method: 'post',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
      body,
    });

    if (data.id) {
      return { success: true, id: data.id };
    }

    return { success: false, error: data.errors?.[0]?.message || 'Unknown error' };
  } catch (e) {
    console.error('SendGrid createSingleSend error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

/**
 * Schedule a Single Send for delivery.
 *
 * @param {string} singleSendId - The Single Send ID
 * @param {string} sendAt - ISO 8601 datetime string (e.g., '2026-04-01T14:00:00Z'), or 'now'
 * @returns {{ success: boolean, error?: string }}
 */
async function scheduleSingleSend(singleSendId, sendAt) {
  try {
    const data = await fetch(`${BASE_URL}/marketing/singlesends/${singleSendId}/schedule`, {
      method: 'put',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
      body: { send_at: sendAt },
    });

    console.log('SendGrid scheduleSingleSend response:', redactTextForLog(JSON.stringify(data, null, 2)));

    if (data.send_at || data.status === 'scheduled') {
      return { success: true };
    }

    return { success: false, error: data.errors?.[0]?.message || 'Schedule failed' };
  } catch (e) {
    console.error('SendGrid scheduleSingleSend error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

/**
 * Cancel a scheduled Single Send.
 *
 * @param {string} singleSendId
 * @returns {{ success: boolean, error?: string }}
 */
async function cancelSingleSend(singleSendId) {
  try {
    const data = await fetch(`${BASE_URL}/marketing/singlesends/${singleSendId}`, {
      method: 'delete',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    return { success: true };
  } catch (e) {
    console.error('SendGrid cancelSingleSend error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

/**
 * Get a Single Send by ID.
 *
 * @param {string} singleSendId
 * @returns {object|null}
 */
async function getSingleSend(singleSendId) {
  try {
    const data = await fetch(`${BASE_URL}/marketing/singlesends/${singleSendId}`, {
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    return data.id ? data : null;
  } catch (e) {
    console.error('SendGrid getSingleSend error:', redactTextForLog(e));
    return null;
  }
}

/**
 * List Single Sends with optional status filter.
 *
 * @param {object} [options]
 * @param {string} [options.status] - Filter by status: draft, scheduled, triggered
 * @returns {Array<object>}
 */
async function listSingleSends(options) {
  const { status } = options || {};

  try {
    const url = `${BASE_URL}/marketing/singlesends${status ? `?status=${status}` : ''}`;
    const data = await fetch(url, {
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    return data.result || [];
  } catch (e) {
    console.error('SendGrid listSingleSends error:', redactTextForLog(e));
    return [];
  }
}

/**
 * Add a contact to SendGrid — resolves list, upserts with optional custom fields.
 *
 * @param {object} options
 * @param {string} options.email
 * @param {string} [options.firstName]
 * @param {string} [options.lastName]
 * @param {object} [options.customFields] - Pre-built custom_fields object (keyed by SendGrid field IDs)
 * @param {object} [options.ctx] - The Context to log through (default the console)
 * @returns {{ success: boolean, jobId?: string, listId?: string, error?: string }}
 */
async function addContact({ email, firstName, lastName, company, customFields, ctx = console }) {
  const contact = {
    email: email.toLowerCase(),
    first_name: firstName || undefined,
    last_name: lastName || undefined,
    custom_fields: customFields || {},
  };

  // Add company to custom fields if provided (requires field provisioned via OMEGA)
  if (company) {
    const idMap = await resolveFieldIds({ ctx });
    const companyFieldId = idMap['user_personal_company'];
    if (companyFieldId) {
      contact.custom_fields[companyFieldId] = company;
    }
  }

  const listId = getListId({ ctx });

  ctx.log(`SendGrid addContact: list=${listId || '(none)'}, customFields=${Object.keys(contact.custom_fields).length}`);

  const result = await upsertContacts({
    contacts: [contact],
    listIds: listId ? [listId] : [],
    ctx,
  });

  if (result.success && listId) {
    result.listId = listId;
  }

  return result;
}

/**
 * Build SendGrid custom_fields object from a user doc.
 * Resolves all field values, maps to display names, then resolves SendGrid IDs.
 *
 * The catalog decides which fields SendGrid owns (fieldsForProvider): a field
 * on its row's nativeFields is never written here, so the only fields that can
 * come back unmapped are ones OMEGA has yet to provision, a real, actionable warn.
 *
 * @param {object} userDoc - User document from Firestore
 * @param {object} [options] - { ctx }: the Context to log through (default the console)
 * @returns {object} Custom fields keyed by SendGrid field ID (e.g., { e1_T: 'basic' })
 */
async function buildFields(userDoc, { ctx = console } = {}) {
  const values = resolveFieldValues(userDoc, instance().config);
  const owned = new Set(fieldsForProvider('sendgrid'));
  const idMap = await resolveFieldIds({ ctx });
  const fields = {};

  const unmapped = [];

  for (const [name, value] of Object.entries(values)) {
    if (!owned.has(name)) {
      continue;
    }

    const sgId = idMap[name];

    if (sgId) {
      fields[sgId] = value;
    } else {
      unmapped.push(name);
    }
  }

  if (unmapped.length) {
    ctx.warn(`SendGrid buildFields: ${unmapped.length} field(s) have no SendGrid ID (skipped):`, unmapped);
  }

  return fields;
}

/**
 * Get all contact emails in a segment (handles async export + download).
 *
 * @param {string} segmentId - SendGrid segment ID
 * @param {number} [maxWaitMs=60000] - Max time to wait for export
 * @returns {{ success: boolean, contacts?: Array<{email: string, id: string}>, error?: string }}
 */
async function getSegmentContacts(segmentId, maxWaitMs = 60000) {
  try {
    // Start export job
    const exportData = await fetch(`${BASE_URL}/marketing/contacts/exports`, {
      method: 'post',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
      body: { segment_ids: [segmentId] },
    });

    if (!exportData.id) {
      return { success: false, error: 'Failed to start export' };
    }

    console.log(`SendGrid getSegmentContacts: Export started (job: ${exportData.id})`);

    // Poll for completion
    const startTime = Date.now();
    let pollCount = 0;

    while (Date.now() - startTime < maxWaitMs) {
      await new Promise(r => setTimeout(r, 3000));
      pollCount++;

      const statusData = await fetch(`${BASE_URL}/marketing/contacts/exports/${exportData.id}`, {
        response: 'json',
        headers: headers(),
        timeout: SENDGRID_TIMEOUT_MS,
      });

      console.log(`SendGrid getSegmentContacts: Poll #${pollCount} — ${statusData.status} (${Date.now() - startTime}ms)`);

      if (statusData.status === 'ready' && statusData.urls?.length) {
        // Download CSV — disable cacheBreaker to preserve presigned S3 URL signature
        const csvText = await fetch(statusData.urls[0], {
          response: 'text',
          timeout: 60000,
          cacheBreaker: false,
        });

        // Parse CSV — first line is headers, find email and id columns
        const lines = csvText.trim().split('\n');

        if (lines.length < 2) {
          return { success: true, contacts: [] };
        }

        const headerCols = lines[0].split(',').map(h => h.replace(/"/g, '').trim().toLowerCase());
        const emailIdx = headerCols.indexOf('email');
        const idIdx = headerCols.indexOf('contact_id');

        const contacts = [];

        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split(',');
          const email = cols[emailIdx]?.replace(/"/g, '').trim();
          const id = cols[idIdx]?.replace(/"/g, '').trim();

          if (email) {
            contacts.push({ email, id });
          }
        }

        console.log(`SendGrid getSegmentContacts: Downloaded ${contacts.length} contacts (${Date.now() - startTime}ms)`);

        return { success: true, contacts };
      }

      if (statusData.status === 'failure') {
        console.error('SendGrid getSegmentContacts: Export failed');
        return { success: false, error: 'Export failed' };
      }
    }

    console.error(`SendGrid getSegmentContacts: Timed out after ${maxWaitMs}ms (${pollCount} polls)`);
    return { success: false, error: 'Export timed out' };
  } catch (e) {
    console.error('SendGrid getSegmentContacts error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

/**
 * Bulk delete contacts by ID.
 *
 * @param {Array<string>} contactIds - SendGrid contact IDs
 * @returns {{ success: boolean, jobId?: string, error?: string }}
 */
async function bulkDeleteContacts(contactIds) {
  if (!contactIds.length) {
    return { success: true, jobId: null };
  }

  try {
    // SendGrid accepts up to 100 IDs per request
    const ids = contactIds.slice(0, 100).join(',');
    const data = await fetch(`${BASE_URL}/marketing/contacts?ids=${ids}`, {
      method: 'delete',
      response: 'json',
      headers: headers(),
      timeout: SENDGRID_TIMEOUT_MS,
    });

    if (data.job_id) {
      return { success: true, jobId: data.job_id };
    }

    return { success: false, error: data.errors?.[0]?.message || 'Delete failed' };
  } catch (e) {
    console.error('SendGrid bulkDeleteContacts error:', redactTextForLog(e));
    return { success: false, error: e.message };
  }
}

module.exports = {
  // Resolution
  resolveFieldIds,
  resolveSegmentIds,
  resolveSenderIds,

  // Contacts
  addContact,
  upsertContacts,
  findContact,
  removeContact,
  getSegmentContacts,
  bulkDeleteContacts,
  buildFields,

  // Lists
  getListId,

  // Dynamic segments (the brand's temp segments)
  getSegmentQuery,
  createBrandScopedSegment,
  createAddressSegment,

  // Campaigns (Single Sends)
  createSingleSend,
  scheduleSingleSend,
  cancelSingleSend,
  getSingleSend,
  listSingleSends,
};
