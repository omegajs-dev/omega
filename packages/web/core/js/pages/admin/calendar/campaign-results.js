/**
 * Campaign Results
 * The HTML of the read-only results window a sent or failed campaign opens:
 * its overview, the stored error, the content and the send results.
 */

import omega from '@omega.js/web/runtime';
import { formatDateUTC, formatTimeUTC } from './calendar-core.js';
import { formatLocalDateTime } from './campaign-form.js';

/**
 * The results window's body for one campaign, every stored value escaped.
 * @param {object} campaign - the campaign doc: `id`, `type`, `status`, `sendAt`, `settings`, `results`, `error`
 * @returns {string} HTML
 */
export function renderResultsBody(campaign) {
  const settings = campaign.settings || {};
  const results = campaign.results || {};
  const d = new Date(campaign.sendAt * 1000);

  let html = '';

  // Status badge
  const statusBadge = campaign.status === 'sent'
    ? `<span class="badge bg-success"><i class="fa-solid fa-circle-check fa-xs me-1"></i> Sent</span>`
    : `<span class="badge bg-danger"><i class="fa-solid fa-triangle-exclamation fa-xs me-1"></i> Failed</span>`;

  // Overview
  html += '<div class="mb-4">';
  html += `<div class="d-flex align-items-center gap-2 mb-2">`;
  html += statusBadge;
  html += `<span class="badge bg-${campaign.type === 'email' ? 'primary' : 'success'}">${campaign.type === 'email' ? 'Email' : 'Push'}</span>`;
  html += `</div>`;
  html += `<table class="table table-sm table-borderless mb-0">`;
  html += `<tr><td class="text-muted" style="width:120px">ID</td><td><code>${omega.utilities.escapeHTML(campaign.id)}</code></td></tr>`;
  html += `<tr><td class="text-muted">Name</td><td>${omega.utilities.escapeHTML(settings.name || '')}</td></tr>`;
  html += `<tr><td class="text-muted">Subject</td><td>${omega.utilities.escapeHTML(settings.subject || '')}</td></tr>`;
  html += `<tr><td class="text-muted">Test</td><td>${settings.test ? '<span class="badge bg-warning">Yes</span>' : 'No'}</td></tr>`;
  html += `<tr><td class="text-muted">Sent At</td><td>${formatDateUTC(d)} ${formatTimeUTC(d)} UTC <span class="text-muted">(${formatLocalDateTime(d)})</span></td></tr>`;

  if (campaign.type === 'email') {
    if (settings.preheader) {
      html += `<tr><td class="text-muted">Preheader</td><td>${omega.utilities.escapeHTML(settings.preheader)}</td></tr>`;
    }
    if (settings.sender) {
      html += `<tr><td class="text-muted">Sender</td><td>${omega.utilities.escapeHTML(settings.sender)}</td></tr>`;
    }
    if (settings.template) {
      html += `<tr><td class="text-muted">Template</td><td>${omega.utilities.escapeHTML(settings.template)}</td></tr>`;
    }
  }

  if (campaign.type === 'push') {
    if (settings.icon) {
      const iconUrl = /^https?:\/\//i.test(settings.icon) ? omega.utilities.escapeHTML(settings.icon) : '#';
      html += `<tr><td class="text-muted">Icon</td><td><a href="${iconUrl}" target="_blank" rel="noopener">${omega.utilities.escapeHTML(settings.icon)}</a></td></tr>`;
    }
    if (settings.clickAction) {
      const clickUrl = /^https?:\/\//i.test(settings.clickAction) ? omega.utilities.escapeHTML(settings.clickAction) : '#';
      html += `<tr><td class="text-muted">Click URL</td><td><a href="${clickUrl}" target="_blank" rel="noopener">${omega.utilities.escapeHTML(settings.clickAction)}</a></td></tr>`;
    }
  }

  if (campaign.recurringId) {
    html += `<tr><td class="text-muted">Recurring</td><td>${omega.utilities.escapeHTML(campaign.recurringId)}</td></tr>`;
  }

  html += `</table>`;
  html += '</div>';

  // Why it failed, as the backend stored it: the campaign whole, or part of a push that did go out
  const error = campaign.error || results.push?.error;
  if (error) {
    html += `<div class="alert alert-danger small mb-4" style="white-space:pre-wrap">${omega.utilities.escapeHTML(error)}</div>`;
  }

  // Content (email only)
  const resultContent = settings.data?.content?.message;
  if (campaign.type === 'email' && resultContent) {
    html += '<div class="mb-4">';
    html += '<h6>Content</h6>';
    html += `<pre class="bg-body-tertiary p-3 rounded small" style="white-space:pre-wrap;max-height:200px;overflow-y:auto">${omega.utilities.escapeHTML(resultContent)}</pre>`;
    html += '</div>';
  }

  // Results
  if (Object.keys(results).length > 0) {
    html += '<div class="mb-3">';
    html += '<h6>Results</h6>';
    html += `<pre class="bg-body-tertiary p-3 rounded small" style="white-space:pre-wrap;max-height:300px;overflow-y:auto">${omega.utilities.escapeHTML(JSON.stringify(results, null, 2))}</pre>`;
    html += '</div>';
  }

  return html;
}
