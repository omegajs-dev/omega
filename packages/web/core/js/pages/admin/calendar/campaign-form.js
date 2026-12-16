/**
 * Campaign Form
 * Reads and writes the campaign editor's fields: loading a campaign into the
 * form, the type and recurrence controls, and the local-time hint.
 */

import { formatDateUTC, formatTimeUTC } from './calendar-core.js';

/**
 * A date in the viewer's own time zone, as the editor and results window show it.
 * @param {Date} date
 * @returns {string} e.g. `Tue, Dec 15, 2026, 9:00 AM EST`
 */
export function formatLocalDateTime(date) {
  return date.toLocaleString('en', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

/**
 * Show the rows and day range a recurrence pattern reads.
 * @param {string} pattern - weekly | monthly | monthly-weekday | quarterly | yearly
 */
export function applyRecurrencePattern(pattern) {
  const isWeekday = pattern === 'weekly' || pattern === 'monthly-weekday';
  const $dayInput = document.getElementById('campaign-recurrence-day');

  document.getElementById('recurrence-day-hint').textContent = isWeekday ? '(of week, 0=Sun)' : '(of month)';
  $dayInput.min = isWeekday ? 0 : 1;
  $dayInput.max = isWeekday ? 6 : 31;

  document.getElementById('recurrence-month-row').classList.toggle('d-none', pattern !== 'yearly');
  document.getElementById('recurrence-nth-row').classList.toggle('d-none', pattern !== 'monthly-weekday');
}

/** Put the recurrence controls back to a fresh, unticked monthly schedule. */
export function resetRecurrence() {
  document.getElementById('campaign-recurring').checked = false;
  document.getElementById('recurrence-fields').classList.add('d-none');
  document.getElementById('campaign-recurrence-pattern').value = 'monthly';
  document.getElementById('campaign-recurrence-hour').value = '14';
  document.getElementById('campaign-recurrence-minute').value = '0';
  document.getElementById('campaign-recurrence-day').value = '1';
  document.getElementById('campaign-recurrence-nth').value = '2';
  document.getElementById('campaign-recurrence-month').value = '1';
  applyRecurrencePattern('monthly');
}

/**
 * Tick the type radio and fire its change, so the email or push fields show.
 * @param {string} type - email | push
 */
export function setCampaignType(type) {
  const $radio = document.getElementById(`campaign-type-${type}`);
  if ($radio) {
    $radio.checked = true;
    $radio.dispatchEvent(new Event('change'));
  }
}

/**
 * Show the edited campaign's id in the modal title, or hide it.
 * @param {string|null} id
 */
export function showCampaignId(id) {
  const $el = document.getElementById('campaign-modal-id');
  if (id) {
    $el.textContent = id;
    $el.classList.remove('d-none');
  } else {
    $el.classList.add('d-none');
  }
}

/**
 * Show or hide the editor's delete button.
 * @param {boolean} show
 */
export function toggleDeleteButton(show) {
  document.getElementById('btn-delete-campaign').classList.toggle('d-none', !show);
}

/** Show the editor's UTC date and time in the viewer's own zone, or hide the row while either is empty. */
export function updateLocalTimeHint() {
  const $row = document.getElementById('campaign-local-time-row');
  const $hint = document.getElementById('campaign-time-local');
  const date = document.getElementById('campaign-date').value;
  const time = document.getElementById('campaign-time').value;

  if (!date || !time) {
    $row.style.display = 'none';
    return;
  }

  const [y, mo, d] = date.split('-').map(Number);
  const [h, m] = time.split(':').map(Number);
  const utc = new Date(Date.UTC(y, mo - 1, d, h, m));

  $hint.textContent = `Local: ${formatLocalDateTime(utc)}`;
  $row.style.display = '';
}

/**
 * Load a stored campaign into every editor field.
 * @param {object} campaign - the campaign doc: `type`, `sendAt` (unix seconds), `settings`, `recurrence`
 */
export function populateCampaignForm(campaign) {
  const settings = campaign.settings || {};
  const d = new Date(campaign.sendAt * 1000);

  // Type
  setCampaignType(campaign.type || 'email');

  // Shared fields
  document.getElementById('campaign-name').value = settings.name || '';
  document.getElementById('campaign-subject').value = settings.subject || '';
  document.getElementById('campaign-date').value = formatDateUTC(d);
  document.getElementById('campaign-time').value = formatTimeUTC(d);
  const contentData = settings.data?.content || {};
  document.getElementById('campaign-discount-code').value = contentData.discountCode || '';
  document.getElementById('campaign-test').checked = !!settings.test;

  // Targeting
  document.getElementById('campaign-all').checked = !!settings.all;
  document.getElementById('campaign-segments').value = (settings.segments || []).join(', ');
  document.getElementById('campaign-exclude-segments').value = (settings.excludeSegments || []).join(', ');

  // Email fields
  document.getElementById('campaign-preheader').value = settings.preheader || '';
  document.getElementById('campaign-content').value = contentData.message || '';
  document.getElementById('campaign-template').value = settings.template || 'card';
  document.getElementById('campaign-sender').value = settings.sender || 'marketing';

  // Push fields
  document.getElementById('campaign-icon').value = settings.icon || '';
  document.getElementById('campaign-click-action').value = settings.clickAction || '';
  document.getElementById('campaign-push-tags').value =
    (settings.filters && settings.filters.tags) ? settings.filters.tags.join(', ') : '';
  document.getElementById('campaign-push-owner').value =
    (settings.filters && settings.filters.owner) || '';

  // Lists
  document.getElementById('campaign-lists').value = (settings.lists || []).join(', ');

  // Providers (checkboxes, one per role word the send code matches)
  const providers = settings.providers || [];
  document.getElementById('campaign-provider-campaigns').checked = providers.includes('campaigns');
  document.getElementById('campaign-provider-newsletter').checked = providers.includes('newsletter');

  // Advanced
  document.getElementById('campaign-group').value = settings.group || '';
  document.getElementById('campaign-categories').value = (settings.categories || []).join(', ');

  // UTM
  const utm = settings.utm || {};
  const utmFields = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
  utmFields.forEach((key) => {
    const $input = document.querySelector(`input[name="campaign.utm.${key}"]`);
    if ($input) {
      $input.value = utm[key] || '';
    }
  });

  // Recurrence
  const recurrence = campaign.recurrence;
  const $recurringCheckbox = document.getElementById('campaign-recurring');
  const $recurrenceFields = document.getElementById('recurrence-fields');

  if (recurrence) {
    const pattern = recurrence.pattern || 'monthly';

    $recurringCheckbox.checked = true;
    $recurrenceFields.classList.remove('d-none');
    document.getElementById('campaign-recurrence-pattern').value = pattern;
    document.getElementById('campaign-recurrence-hour').value = recurrence.hour || 0;
    document.getElementById('campaign-recurrence-minute').value = recurrence.minute || 0;
    document.getElementById('campaign-recurrence-day').value = recurrence.day || 1;
    document.getElementById('campaign-recurrence-nth').value = recurrence.nth || 2;
    document.getElementById('campaign-recurrence-month').value = recurrence.month || 1;
    applyRecurrencePattern(pattern);
  } else {
    $recurringCheckbox.checked = false;
    $recurrenceFields.classList.add('d-none');
  }

  updateLocalTimeHint();
}
