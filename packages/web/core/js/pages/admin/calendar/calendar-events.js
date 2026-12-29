/**
 * Calendar Events (Campaign Editor)
 * Wires the editor and results modals, routes the editor's submit (save, test,
 * delete) to the @omega.js/backend campaign route, and reschedules a dragged
 * campaign. The form's fields, the payload and the results HTML live beside it.
 */

import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { closeWhenEmptied } from '__main_assets__/js/libs/form-dialog.js';
import { DISPLAY_TYPES, formatDateUTC, formatTimeUTC, todayUTC } from './calendar-core.js';
import { renderEmailPreview, renderPushPreview } from './campaign-preview.js';
import {
  applyRecurrencePattern,
  populateCampaignForm,
  renderUtmFields,
  resetRecurrence,
  setCampaignType,
  showCampaignId,
  toggleDeleteButton,
  updateLocalTimeHint,
} from './campaign-form.js';
import { buildCampaignPayload, recurrenceForDate } from './campaign-payload.js';
import { renderResultsBody } from './campaign-results.js';

/**
 * The one call to the campaign route.
 * @param {string} method - POST | PUT | DELETE
 * @param {object} body
 * @returns {Promise<object>} The route's answer
 */
function campaignRequest(method, body) {
  return omega.request(`${omega.getApiUrl()}/omega/marketing/campaigns`, {
    method,
    timeout: 60000,
    tries: 1,
    log: true,
    body,
  });
}

export default class CalendarEvents {
  constructor(core) {
    this.core = core;
    this.editingCampaignId = null;
    this.formManager = null;
    this.$editorModal = null;
    this.$resultsModal = null;

    this._init();
  }

  // ============================================
  // Initialization
  // ============================================
  _init() {
    this._initEditorModal();
    this._initResultsModal();
    this._initForm();
    this._initTypeToggle();
    this._initRecurrenceToggle();
    this._initSendNow();
    this._initCreateButton();
    this._initPreview();
  }

  _initEditorModal() {
    this.$editorModal = document.getElementById('campaign-editor-modal');

    this.$editorModal.addEventListener('hidden.bs.modal', () => {
      this.editingCampaignId = null;
      this.formManager.reset();
      toggleDeleteButton(false);
      setCampaignType('email');
      resetRecurrence();
      document.getElementById('campaign-modal-title-text').textContent = 'Create Campaign';
      showCampaignId(null);
      document.getElementById('campaign-local-time-row').style.display = 'none';
    });

    document.getElementById('campaign-date').addEventListener('input', () => updateLocalTimeHint());
    document.getElementById('campaign-time').addEventListener('input', () => updateLocalTimeHint());
  }

  _initResultsModal() {
    this.$resultsModal = document.getElementById('campaign-results-modal');

    document.getElementById('btn-retry-campaign').addEventListener('click', () => {
      const campaign = this._retrySource;
      if (!campaign) {
        return;
      }

      this._getResultsModal().hide();

      // Open editor with same settings but no ID (creates new)
      populateCampaignForm(campaign);
      document.getElementById('campaign-modal-title-text').textContent = 'Retry Campaign';
      this._getEditorModal().show();
    });
  }

  _getEditorModal() {
    return bootstrap.Modal.getOrCreateInstance(this.$editorModal);
  }

  _getResultsModal() {
    return bootstrap.Modal.getOrCreateInstance(this.$resultsModal);
  }

  _initForm() {
    renderUtmFields();
    this.formManager = new FormManager(omega, '#campaign-editor-form', {
      autoReady: true,
      allowResubmit: true,
    });

    // The campaign goes at once, before the dialog has faded: an emptied form is no edit of it
    const beginSave = closeWhenEmptied(this.formManager, this.$editorModal.id);
    this.formManager.$form.addEventListener('reset', () => { this.editingCampaignId = null; });

    this.formManager.on('validation', ({ $submitButton }) => {
      const action = $submitButton?.value || 'save';
      if (action === 'delete' || action === 'test') {
        this.formManager.clearFieldErrors();
      }
    });

    this.formManager.on('submit', async ({ data, $submitButton }) => {
      const action = $submitButton?.value || 'save';
      const closeDialog = beginSave();

      if (action === 'delete') {
        // `false`: what is typed is not saved
        if (!this.editingCampaignId || !confirm('Delete this campaign? This cannot be undone.')) {
          return false;
        }
        await campaignRequest('DELETE', { id: this.editingCampaignId });
        closeDialog();
        return;
      }

      if (action === 'test') {
        const payload = buildCampaignPayload(data);
        payload.test = true;
        payload.sendAt = 'now';
        delete payload.recurrence;

        if (this.editingCampaignId) {
          payload.recurringId = this.editingCampaignId;
        }

        await campaignRequest('POST', payload);
        this.formManager.showSuccess('Test sent');
        return false;
      }

      // Default: save
      const payload = buildCampaignPayload(data);
      if (this.editingCampaignId) {
        payload.id = this.editingCampaignId;
        await campaignRequest('PUT', payload);
        this.formManager.showSuccess('Campaign updated');
      } else {
        await campaignRequest('POST', payload);
        this.formManager.showSuccess('Campaign created');
      }
      closeDialog();
    });
  }

  _initTypeToggle() {
    const $emailFields = document.getElementById('email-fields');
    const $pushFields = document.getElementById('push-fields');
    const $subjectHint = document.getElementById('campaign-subject-hint');

    document.querySelectorAll('input[name="campaign.type"]').forEach(($radio) => {
      $radio.addEventListener('change', () => {
        const isEmail = $radio.value === 'email';
        $emailFields.classList.toggle('d-none', !isEmail);
        $pushFields.classList.toggle('d-none', isEmail);
        $subjectHint.textContent = isEmail ? '(email subject line)' : '(notification body; campaign name is used as title)';
      });
    });
  }

  _initCreateButton() {
    const $btn = document.getElementById('btn-create-campaign');
    if (!$btn) {
      return;
    }
    $btn.addEventListener('click', () => {
      this.openCreateModal(todayUTC(), '09:00');
    });
  }

  _initPreview() {
    const $previewTab = document.getElementById('tab-preview');
    const $previewContainer = document.getElementById('campaign-preview-container');

    // Capture form data BEFORE tab switch (Edit pane still visible), render AFTER
    let pendingData = null;
    $previewTab.addEventListener('show.bs.tab', () => {
      pendingData = this.formManager.getData();
    });
    $previewTab.addEventListener('shown.bs.tab', () => {
      this._renderPreview($previewContainer, pendingData);
      pendingData = null;
    });

    // Handle click-to-test on push notification preview
    $previewContainer.addEventListener('click', (e) => {
      const $notification = e.target.closest('[data-click-action]');
      if (!$notification) {
        return;
      }
      const url = $notification.dataset.clickAction;
      if (url && /^https?:\/\//i.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });
  }

  async _renderPreview($container, data) {
    data = data || this.formManager.getData();
    const type = (data.campaign && data.campaign.type) || 'email';

    try {
      if (type === 'email') {
        $container.innerHTML = await renderEmailPreview(data);
      } else {
        $container.innerHTML = renderPushPreview(data);
      }
    } catch (error) {
      $container.innerHTML = `<div class="text-danger small">Preview failed: ${omega.utilities.escapeHTML(error.message)}</div>`;
    }
  }

  _initRecurrenceToggle() {
    const $checkbox = document.getElementById('campaign-recurring');
    const $fields = document.getElementById('recurrence-fields');
    const $patternSelect = document.getElementById('campaign-recurrence-pattern');

    $checkbox.addEventListener('change', () => {
      $fields.classList.toggle('d-none', !$checkbox.checked);
    });

    $patternSelect.addEventListener('change', () => applyRecurrencePattern($patternSelect.value));
  }

  _initSendNow() {
    document.getElementById('btn-send-now').addEventListener('click', () => {
      const now = new Date();
      document.getElementById('campaign-date').value = formatDateUTC(now);
      document.getElementById('campaign-time').value = formatTimeUTC(now);
      updateLocalTimeHint();
    });
  }


  // ============================================
  // Modal Operations
  // ============================================
  openCreateModal(date, time) {
    this.editingCampaignId = null;
    this.formManager.reset();
    toggleDeleteButton(false);
    showCampaignId(null);
    setCampaignType('email');
    document.getElementById('campaign-modal-title-text').textContent = 'Create Campaign';

    // Pre-fill date and time
    document.getElementById('campaign-date').value = date || '';
    document.getElementById('campaign-time').value = time || '09:00';
    updateLocalTimeHint();

    this._getEditorModal().show();
  }

  openEditModal(campaignId) {
    const campaign = this.core.getCampaign(campaignId);
    if (!campaign) {
      return;
    }

    const displayType = this.core.getCampaignDisplayType(campaign);

    // Virtual recurring occurrences: open the recurring template editor
    if (campaign._virtual) {
      const template = this.core.getCampaign(campaign._recurringSourceId);
      if (!template) {
        return;
      }
      this._openEditor(template, 'Edit Recurring Campaign');
      return;
    }

    // History records and sent/failed: read-only results modal
    if (displayType === DISPLAY_TYPES.RECURRING_HISTORY
      || campaign.status === 'sent'
      || campaign.status === 'failed') {
      this._openResultsModal(campaign);
      return;
    }

    // Recurring template: still pending here, since sent/failed opened the results above
    if (displayType === DISPLAY_TYPES.RECURRING_TEMPLATE) {
      this._openEditor(campaign, 'Edit Recurring Campaign');
      return;
    }

    // One-off pending: fully editable
    this._openEditor(campaign, 'Edit Campaign');
  }

  _openEditor(campaign, title) {
    this.editingCampaignId = campaign.id;
    toggleDeleteButton(true);
    showCampaignId(campaign.id);
    document.getElementById('campaign-modal-title-text').textContent = title;
    populateCampaignForm(campaign);
    this._getEditorModal().show();
  }

  _openResultsModal(campaign) {
    this._retrySource = campaign;
    const settings = campaign.settings || {};

    document.getElementById('campaign-results-title-text').textContent =
      `${settings.name || 'Campaign'} (${campaign.status === 'sent' ? 'Sent' : 'Failed'})`;

    // Show retry button for failed campaigns
    document.getElementById('btn-retry-campaign').classList.toggle('d-none', campaign.status !== 'failed');

    document.getElementById('campaign-results-body').innerHTML = renderResultsBody(campaign);

    this._getResultsModal().show();
  }

  // ============================================
  // Rescheduling (drag-and-drop)
  // ============================================

  /**
   * Reschedule a one-off campaign (drag-and-drop)
   */
  async rescheduleCampaign(id, newSendAt) {
    return campaignRequest('PUT', { id, sendAt: newSendAt });
  }

  /**
   * Reschedule a recurring campaign by updating its sendAt (seed time).
   * All virtual occurrences recalculate from the new seed.
   * Also updates recurrence metadata (day/hour) for the backend cron.
   * @param {string} templateId - The recurring template doc ID
   * @param {object} virtualEvent - The virtual event that was dragged
   * @param {number} newSendAtUNIX - New sendAt as unix timestamp
   */
  async rescheduleRecurring(templateId, virtualEvent, newSendAtUNIX) {
    const template = this.core.getCampaign(templateId);
    if (!template || !template.recurrence) {
      return;
    }

    const d = new Date(newSendAtUNIX * 1000);
    const recurrence = recurrenceForDate(template.recurrence, d);

    // Optimistic update: move the seed sendAt, re-render immediately
    const rollback = this.core.optimisticUpdateSendAt(templateId, newSendAtUNIX);

    return campaignRequest('PUT', {
      id: templateId,
      sendAt: d.toISOString(),
      recurrence,
    }).catch((err) => {
      console.error('Failed to reschedule recurring campaign:', err);
      if (rollback) {
        rollback();
      }
    });
  }
}
