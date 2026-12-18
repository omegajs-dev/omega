/**
 * Campaign Payload
 * Pure transforms between the campaign editor's form data and the campaign
 * route's body: no DOM, no requests.
 */

/**
 * Turn the editor's form data into the campaign route's payload.
 * @param {object} formData - FormManager data, the fields under `campaign`
 * @returns {object} The payload the route takes
 */
export function buildCampaignPayload(formData) {
  const c = formData.campaign || {};
  const type = c.type || 'email';

  // Convert date + time to sendAt
  const sendAt = dateTimeToISO(c.date, c.time);

  const payload = {
    type,
    name: (c.name || '').trim(),
    subject: (c.subject || '').trim(),
    sendAt,
  };

  // Config
  if (c.test) {
    payload.test = true;
  }

  // Providers (checkboxes → array)
  const providersCb = c.providers || {};
  const providers = Object.keys(providersCb).filter((p) => providersCb[p]);
  if (providers.length) {
    payload.providers = providers;
  }

  // Targeting: `all` is always named, since an edit keeps whatever it is not sent
  payload.all = Boolean(c.all);
  const lists = csvToArray(c.lists);
  if (lists.length) {
    payload.lists = lists;
  }
  const segments = csvToArray(c.segments);
  if (segments.length) {
    payload.segments = segments;
  }
  const excludeSegments = csvToArray(c.excludeSegments);
  if (excludeSegments.length) {
    payload.excludeSegments = excludeSegments;
  }

  // Email-specific
  if (type === 'email') {
    if (c.preheader) {
      payload.preheader = c.preheader.trim();
    }
    if (c.template && c.template !== 'card') {
      payload.template = c.template;
    }
    if (c.sender) {
      payload.sender = c.sender;
    }

    const content = {};
    if (c.content) {
      content.message = c.content;
    }
    if (c.discountCode) {
      content.discountCode = c.discountCode.trim();
    }
    if (Object.keys(content).length) {
      payload.data = { ...payload.data, content };
    }
  }

  // Push-specific
  if (type === 'push') {
    if (c.icon) {
      payload.icon = c.icon.trim();
    }
    if (c.clickAction) {
      payload.clickAction = c.clickAction.trim();
    }
    const filters = c.filters || {};
    const tags = csvToArray(filters.tags);
    if (tags.length || filters.owner) {
      payload.filters = {};
      if (tags.length) {
        payload.filters.tags = tags;
      }
      if (filters.owner) {
        payload.filters.owner = filters.owner.trim();
      }
    }
  }

  // Advanced
  if (c.group) {
    payload.group = c.group.trim();
  }
  const categories = csvToArray(c.categories);
  if (categories.length) {
    payload.categories = categories;
  }

  // UTM
  const utm = c.utm || {};
  const utmClean = {};
  let hasUtm = false;
  Object.entries(utm).forEach(([key, val]) => {
    if (val && val.trim()) {
      utmClean[key] = val.trim();
      hasUtm = true;
    }
  });
  if (hasUtm) {
    payload.utm = utmClean;
  }

  // Recurrence
  if (c.recurring) {
    const rec = c.recurrence || {};
    const pattern = rec.pattern || 'monthly';
    payload.recurrence = {
      pattern,
      hour: parseInt(rec.hour, 10) || 0,
      minute: parseInt(rec.minute, 10) || 0,
      day: parseInt(rec.day, 10) || 1,
    };
    if (pattern === 'monthly-weekday') {
      payload.recurrence.nth = parseInt(rec.nth, 10) || 1;
    }
    if (pattern === 'yearly') {
      payload.recurrence.month = parseInt(rec.month, 10) || 1;
    }
  }

  return payload;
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
