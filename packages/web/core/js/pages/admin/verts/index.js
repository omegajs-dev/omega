/**
 * Admin Verts Index Page JavaScript
 *
 * House vert inventory management (docs/web/ads-system.md): lists the
 * verts collection through the admin CRUD routes (GET/POST/PUT/DELETE
 * /omega/verts — the serve route's inventory), with a single editor modal
 * for create + edit, an enable/disable toggle, and delete. Images ride
 * the posts-editor convention: a plain URL the backend serves as-is.
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { closeWhenEmptied } from '__main_assets__/js/libs/form-dialog.js';
import { newestOnly } from '__main_assets__/js/libs/newest-only.js';

// State
let editorFormManager = null;
let editingId = null;
let rows = [];

// The most the backend answers at once
const PAGE_SIZE = 100;

// Each load of the inventory: a refresh, or a save, ends the one before it
const beginLoad = newestOnly();

// Module
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();

    const { authenticated } = await omega.auth.getUser();

    if (authenticated) {
      initControls();
      fetchVerts();
    }

    return resolve();
  });
};

// Wire refresh + new-vert
function initControls() {
  const $refresh = document.getElementById('btn-refresh-verts');
  if ($refresh) {
    $refresh.addEventListener('click', () => fetchVerts());
  }

  const $new = document.getElementById('btn-new-vert');
  if ($new) {
    $new.addEventListener('click', () => openEditor(null));
  }
}

// Fetch the full inventory from the admin CRUD route, page by page to its end
async function fetchVerts() {
  const isNewest = beginLoad();
  const verts = [];
  let nextCursor = null;

  showLoading();

  try {
    do {
      const url = new URL(`${omega.getApiUrl()}/omega/verts`);
      url.searchParams.set('limit', PAGE_SIZE);
      if (nextCursor) {
        url.searchParams.set('startAfter', nextCursor);
      }

      const response = await omega.request(url.toString(), {
        method: 'GET',
        timeout: 30000,
        tries: 1,
        log: true,
      });

      if (!isNewest()) {
        return;
      }

      verts.push(...(Array.isArray(response?.verts) ? response.verts : []));
      nextCursor = response?.nextCursor || null;
    } while (nextCursor);

    rows = verts;

    updateStats();

    if (rows.length === 0) {
      showEmpty('No verts yet');
      return;
    }

    renderVerts();
  } catch (error) {
    console.error('Failed to load verts:', error);

    if (isNewest()) {
      showEmpty(`Failed to load verts: ${error.message || 'Unknown error'}`);
    }
  }
}

// Stat cells are computed from the fetched inventory (the verts collection is
// route-only by rules — no client Firestore counts)
function updateStats() {
  const enabled = rows.filter((vert) => vert.enabled !== false).length;

  setStat('stat-total-verts', rows.length);
  setStat('stat-enabled-verts', enabled);
  setStat('stat-disabled-verts', rows.length - enabled);
}

function setStat(id, value) {
  const $el = document.getElementById(id);
  if ($el) {
    $el.textContent = String(value);
  }
}

// Render verts table
function renderVerts() {
  const $loading = document.getElementById('verts-loading');
  const $empty = document.getElementById('verts-empty');
  const $table = document.getElementById('verts-table');
  const $tbody = document.getElementById('verts-tbody');
  const $footer = document.getElementById('verts-footer');
  const $count = document.getElementById('verts-count');

  if ($loading) $loading.classList.add('d-none');
  if ($empty) $empty.classList.add('d-none');
  if ($table) $table.classList.remove('d-none');
  if ($footer) $footer.classList.remove('d-none');
  if ($tbody) $tbody.innerHTML = '';

  rows.forEach((vert) => {
    $tbody.appendChild(renderRow(vert));
  });

  if ($count) {
    $count.textContent = `${rows.length} vert${rows.length !== 1 ? 's' : ''} in inventory`;
  }
}

// Build one inventory row
function renderRow(vert) {
  const escape = omega.utilities.escapeHTML;
  const enabled = vert.enabled !== false;

  // Link cell — the destination host
  let linkHost = '—';
  try {
    linkHost = new URL(vert.link).host;
  } catch (e) {
    linkHost = vert.link || '—';
  }

  // Targeting cell — flattened tag chips (first 3 + overflow count)
  const tags = []
    .concat(vert.targeting?.sites || [], vert.targeting?.categories || [], vert.targeting?.keywords || [])
    .filter(Boolean);
  const chips = tags.slice(0, 3)
    .map((tag) => `<span class="omega-chip">${escape(String(tag))}</span>`)
    .join(' ');
  const overflow = tags.length > 3
    ? ` <span class="text-muted small">+${tags.length - 3}</span>`
    : '';
  const lists = (vert.whitelist?.length || vert.blacklist?.length)
    ? `<div class="text-muted mt-1" style="font-size: 0.7rem;">WL ${vert.whitelist?.length || 0} · BL ${vert.blacklist?.length || 0}</div>`
    : '';
  const targetingCell = tags.length
    ? `${chips}${overflow}${lists}`
    : `<span class="text-muted small">—</span>${lists}`;

  // Status cell — dot + label (never color alone)
  const statusCell = enabled
    ? '<span class="omega-status"><span class="omega-dot omega-dot--ok"></span>Enabled</span>'
    : '<span class="omega-status"><span class="omega-dot"></span>Disabled</span>';

  const $row = document.createElement('tr');
  $row.innerHTML = `
    <td>
      <div class="d-flex align-items-center gap-2">
        <span class="omega-icon-chip omega-icon-chip--neutral"><i class="fa-solid fa-rectangle-list fa-sm"></i></span>
        <div class="min-w-0">
          <div class="text-truncate fw-semibold" style="max-width: 220px;">${escape(vert.title || 'Untitled')}</div>
          <div class="font-monospace text-muted text-truncate" style="max-width: 220px; font-size: 0.7rem;">${escape(vert.id || '')}</div>
        </div>
      </div>
    </td>
    <td class="text-muted small">${escape(linkHost)}</td>
    <td>${targetingCell}</td>
    <td class="text-muted small">${escape(String(vert.weight || 1))}</td>
    <td>${statusCell}</td>
    <td>
      <div class="dropdown">
        <button class="omega-iconbtn" type="button" data-bs-toggle="dropdown" aria-label="Vert actions">
          <i class="fa-solid fa-ellipsis-vertical fa-sm"></i>
        </button>
        <ul class="dropdown-menu dropdown-menu-end">
          <li><a class="dropdown-item small btn-edit-vert" href="#">
            <i class="fa-solid fa-pen fa-sm me-2"></i>
            Edit vert
          </a></li>
          <li><a class="dropdown-item small btn-toggle-vert" href="#">
            ${enabled
              ? `<i class="fa-solid fa-toggle-off fa-sm me-2"></i> Disable vert`
              : `<i class="fa-solid fa-toggle-on fa-sm me-2"></i> Enable vert`}
          </a></li>
          <li><hr class="dropdown-divider"></li>
          <li><a class="dropdown-item small text-danger btn-delete-vert" href="#">
            <i class="fa-solid fa-trash fa-sm me-2"></i>
            Delete vert
          </a></li>
        </ul>
      </div>
    </td>
  `;

  // Wire up action buttons
  $row.querySelector('.btn-edit-vert').addEventListener('click', (e) => {
    e.preventDefault();
    openEditor(vert);
  });

  $row.querySelector('.btn-toggle-vert').addEventListener('click', (e) => {
    e.preventDefault();
    toggleAd(vert);
  });

  $row.querySelector('.btn-delete-vert').addEventListener('click', (e) => {
    e.preventDefault();
    deleteAd(vert);
  });

  return $row;
}

// ============================================
// Vert Actions
// ============================================

// Open the editor modal for create (vert = null) or edit
function openEditor(vert) {
  const $label = document.getElementById('vert-editor-modal-label');
  if ($label) {
    $label.textContent = vert ? 'Edit vert' : 'New vert';
  }

  // Init FormManager on first use
  if (!editorFormManager) {
    initEditorForm();
  } else {
    editorFormManager.reset();
  }

  // The reset lets the last vert go, so this one comes after it
  editingId = vert?.id || null;

  // Populate from the fetched row (the list carries full docs)
  setField('vert-enabled', vert ? vert.enabled !== false : true);
  setField('vert-title', vert?.title || '');
  setField('vert-description', vert?.description || '');
  setField('vert-button', vert?.button || '');
  setField('vert-weight', vert?.weight || 1);
  setField('vert-link', vert?.link || '');
  setField('vert-image', vert?.image || '');
  setField('vert-footer', vert?.footer || '');
  setField('vert-targeting-sites', (vert?.targeting?.sites || []).join(', '));
  setField('vert-targeting-categories', (vert?.targeting?.categories || []).join(', '));
  setField('vert-targeting-keywords', (vert?.targeting?.keywords || []).join(', '));
  setField('vert-whitelist', (vert?.whitelist || []).join(', '));
  setField('vert-blacklist', (vert?.blacklist || []).join(', '));

  const modal = new bootstrap.Modal(document.getElementById('vert-editor-modal'));
  modal.show();
}

function setField(id, value) {
  const $el = document.getElementById(id);
  if (!$el) {
    return;
  }

  if ($el.type === 'checkbox') {
    $el.checked = value === true;
  } else {
    $el.value = value;
  }
}

function initEditorForm() {
  editorFormManager = new FormManager(omega, '#vert-editor-form', {
    allowResubmit: true,
    submittingText: 'Saving...',
  });

  // The vert goes at once, before the dialog has faded: an emptied form is no edit of it
  const beginSave = closeWhenEmptied(editorFormManager, 'vert-editor-modal');
  editorFormManager.$form.addEventListener('reset', () => { editingId = null; });

  editorFormManager.on('submit', async ({ data }) => {
    const vert = data?.vert || {};

    // The form can be emptied, or the next vert opened, while this is saved
    const id = editingId;
    const closeDialog = beginSave();

    const payload = {
      enabled: !!vert.enabled,
      title: (vert.title || '').trim(),
      description: (vert.description || '').trim(),
      button: (vert.button || '').trim(),
      link: (vert.link || '').trim(),
      image: (vert.image || '').trim(),
      footer: (vert.footer || '').trim(),
      weight: parseInt(vert.weight, 10) || 1,
      targeting: {
        sites: parseList(vert.targeting?.sites),
        categories: parseList(vert.targeting?.categories),
        keywords: parseList(vert.targeting?.keywords),
      },
      whitelist: parseList(vert.whitelist),
      blacklist: parseList(vert.blacklist),
    };

    if (id) {
      payload.id = id;
    }

    // A refusal goes to FormManager: it says so, and the vert stays in the form, not yet saved
    await omega.request(`/omega/verts`, {
      method: id ? 'PUT' : 'POST',
      timeout: 30000,
      tries: 1,
      log: true,
      body: payload,
    });

    // Close modal and reload the inventory. The vert is saved by now, and fetchVerts() itself
    // says in the table's place that the list cannot be read
    closeDialog();
    editorFormManager.showSuccess(id ? 'Vert updated' : 'Vert created');

    await fetchVerts();
  });
}

// Comma-separated input → trimmed array
function parseList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

async function toggleAd(vert) {
  const enabled = !(vert.enabled !== false);

  try {
    await omega.request(`/omega/verts`, {
      method: 'PUT',
      timeout: 30000,
      tries: 1,
      log: true,
      body: { id: vert.id, enabled: enabled },
    });

    // Reflect the new state in the cached row
    vert.enabled = enabled;

    updateStats();
    renderVerts();
  } catch (error) {
    console.error('Failed to update vert:', error);
    alert(`Failed to ${enabled ? 'enable' : 'disable'} vert: ${error.message || 'Unknown error'}`);
  }
}

async function deleteAd(vert) {
  if (!confirm(`Delete vert "${vert.title || vert.id}"?\n\nIt will stop serving immediately and cannot be recovered.`)) {
    return;
  }

  try {
    await omega.request(`/omega/verts`, {
      method: 'DELETE',
      timeout: 30000,
      tries: 1,
      log: true,
      body: { id: vert.id },
    });

    // Remove from results and re-render
    rows = rows.filter((item) => item.id !== vert.id);

    updateStats();

    if (rows.length === 0) {
      showEmpty('No verts yet');
    } else {
      renderVerts();
    }
  } catch (error) {
    console.error('Failed to delete vert:', error);
    alert(`Failed to delete vert: ${error.message || 'Unknown error'}`);
  }
}

// UI state helpers
function showLoading() {
  hideAll();
  const $loading = document.getElementById('verts-loading');
  if ($loading) $loading.classList.remove('d-none');
}

function showEmpty(message) {
  hideAll();
  const $empty = document.getElementById('verts-empty');
  if ($empty) {
    $empty.classList.remove('d-none');
    $empty.textContent = message || 'No verts yet';
  }
}

function hideAll() {
  ['verts-loading', 'verts-empty'].forEach((id) => {
    const $el = document.getElementById(id);
    if ($el) $el.classList.add('d-none');
  });
  const $table = document.getElementById('verts-table');
  const $footer = document.getElementById('verts-footer');
  if ($table) $table.classList.add('d-none');
  if ($footer) $footer.classList.add('d-none');
}
