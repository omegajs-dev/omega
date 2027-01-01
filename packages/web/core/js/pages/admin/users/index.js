/**
 * Admin Users Index Page JavaScript
 *
 * A real user directory: loads immediately (newest first) from
 * GET /admin/users, the backend route that joins Firebase Auth
 * records (providers, verification, disabled, last sign-in) the client
 * SDK can never read. Search = email prefix or exact UID; pagination
 * rides the route's uid cursor. A plan, a role or a sign-in is changed by
 * PUT /admin/users alone, and a plan that a payment service charges for is
 * ended by POST /payments/cancel.
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { formatTimeAgo, setStatValue, setStatSubValue } from '__main_assets__/js/libs/admin-helpers.js';
import { resolveSubscription } from '@omega.js/client/modules/subscription.js';
import { upperFirst } from '@omega.js/client/modules/text-case.js';
import omega from '@omega.js/web/runtime';
import { whatHappensTo } from '__main_assets__/js/libs/auth/delete-account.js';
import { providerName } from '__main_assets__/js/libs/auth/provider-name.js';
import { closeWhenEmptied } from '__main_assets__/js/libs/form-dialog.js';
import { newestOnly, newestOpening } from '__main_assets__/js/libs/newest-only.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';
import { requestCancel, requestChange, requestDelete } from './modules/requests.js';
import { signInAsUser } from './modules/sign-in-as.js';

// State
let formManager = null;
let editFormManager = null;
let editingUid = null;
// What the edit form was filled with, from that user's record
let filledWith = null;
let rows = [];
let nextCursor = null;
let currentSearch = '';
let loadingMore = false;

const PAGE_SIZE = 25;

// Each page of the list asked for: a new search, or a refresh, ends the ones before it
const beginPage = newestOnly();

// Two of the dialogs load their user's record once they are open
const beginDetail = newestOpening('user-detail-modal');
const beginEdit = newestOpening('user-edit-modal');

// Module
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();

    const { authenticated } = await omega.auth.getUser();

    if (authenticated) {
      initForm();
      initControls();
      loadStatCards();
      fetchPage();
    }

    return resolve();
  });
};

// Initialize FormManager for search
function initForm() {
  formManager = new FormManager(omega, '#user-search-form', {
    allowResubmit: true,
    submittingText: 'Searching...',
  });

  formManager.on('submit', async ({ data }) => {
    currentSearch = (data?.search?.query || '').trim();

    await fetchPage();
  });
}

// Wire refresh + load-more
function initControls() {
  const $refresh = document.getElementById('btn-refresh-users');
  if ($refresh) {
    $refresh.addEventListener('click', () => fetchPage());
  }

  const $loadMore = document.getElementById('btn-load-more');
  if ($loadMore) {
    $loadMore.addEventListener('click', () => fetchPage({ append: true }));
  }
}

// Load stat card counts
async function loadStatCards() {
  const { collection, query, where, getCountFromServer } = await import('firebase/firestore');
  const db = await omega.loadFirebaseFirestore();
  const now = Math.floor(Date.now() / 1000);
  const thirtyDaysAgo = now - (30 * 24 * 60 * 60);

  const [totalUsers, newUsers, activeSubs, activeUsers] = await Promise.allSettled([
    getCountFromServer(collection(db, 'users')),
    getCountFromServer(query(collection(db, 'users'), where('metadata.created.timestampUNIX', '>=', thirtyDaysAgo))),
    getCountFromServer(query(collection(db, 'users'), where('subscription.status', '==', 'active'), where('subscription.product.id', '!=', 'basic'))),
    getCountFromServer(query(collection(db, 'users'), where('metadata.updated.timestampUNIX', '>=', thirtyDaysAgo))),
  ]);

  setStatValue('stat-total-users', totalUsers);
  setStatSubValue('stat-new-users', newUsers, 'in 30d');
  setStatValue('stat-active-subs', activeSubs);
  setStatValue('stat-active-users', activeUsers);
}

// Fetch a directory page from the backend (auth-joined rows)
async function fetchPage(options) {
  const append = options?.append === true;

  if (append) {
    if (loadingMore || !nextCursor) {
      return;
    }
    loadingMore = true;
    setLoadMoreBusy(true);
  } else {
    showLoading();
  }

  const isNewest = beginPage();

  try {
    const url = new URL(`${omega.getApiUrl()}/omega/admin/users`);
    url.searchParams.set('limit', PAGE_SIZE);
    if (currentSearch) {
      url.searchParams.set('search', currentSearch);
    }
    if (append && nextCursor) {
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

    const users = Array.isArray(response?.users) ? response.users : [];

    rows = append ? rows.concat(users) : users;
    nextCursor = response?.nextCursor || null;

    if (rows.length === 0) {
      showEmpty(currentSearch ? 'No users match your search' : 'No users yet');
      return;
    }

    renderUsers();
  } catch (error) {
    console.error('Failed to load users:', error);

    if (isNewest()) {
      showEmpty(`Failed to load users: ${error.message || 'Unknown error'}`);
    }
  } finally {
    if (isNewest()) {
      loadingMore = false;
      setLoadMoreBusy(false);
    }
  }
}

// Render users table
function renderUsers() {
  const $loading = document.getElementById('users-loading');
  const $empty = document.getElementById('users-empty');
  const $table = document.getElementById('users-table');
  const $tbody = document.getElementById('users-tbody');
  const $footer = document.getElementById('users-footer');
  const $count = document.getElementById('users-count');
  const $loadMore = document.getElementById('btn-load-more');

  if ($loading) $loading.classList.add('d-none');
  if ($empty) $empty.classList.add('d-none');
  if ($table) $table.classList.remove('d-none');
  if ($footer) $footer.classList.remove('d-none');
  if ($tbody) $tbody.innerHTML = '';

  rows.forEach((row) => {
    $tbody.appendChild(renderRow(row));
  });

  if ($count) {
    $count.textContent = currentSearch
      ? `${rows.length} match${rows.length !== 1 ? 'es' : ''} for “${currentSearch}”`
      : `${rows.length} user${rows.length !== 1 ? 's' : ''} shown · newest first`;
  }

  if ($loadMore) {
    $loadMore.classList.toggle('d-none', !nextCursor);
  }
}

// Build one directory row
function renderRow(row) {
  const escape = omega.utilities.escapeHTML;
  const email = row.email || 'Unknown';
  const uid = row.uid;
  const plan = row.plan || 'basic';
  const isPaid = plan !== 'basic';
  const auth = row.auth;

  // Plan cell — accent chip for paid plans, quiet chip for basic
  const planChip = `<span class="omega-chip${isPaid ? ' omega-chip--accent' : ''}">${escape(upperFirst(plan))}</span>`;
  const subStatus = row.subscriptionStatus && isPaid
    ? `<div class="text-muted mt-1" style="font-size: 0.7rem;">${escape(row.subscriptionStatus)}</div>`
    : '';

  // Sign-in cell (providers + last sign-in)
  const providers = (auth?.providers || [])
    .map((id) => `<span class="omega-chip">${escape(providerName(id))}</span>`)
    .join(' ');
  const lastSignIn = auth?.lastSignIn
    ? `<div class="text-muted mt-1" style="font-size: 0.7rem;">${escape(formatTimeAgo(new Date(auth.lastSignIn).getTime()))}</div>`
    : '';
  const signInCell = auth
    ? `${providers || '<span class="text-muted small">—</span>'}${lastSignIn}`
    : '<span class="text-muted small">—</span>';

  // Status cell — dot + label (never color alone); disabled wins the eye
  let statusCell = '<span class="text-muted small">—</span>';
  if (auth) {
    statusCell = auth.emailVerified
      ? '<span class="omega-status"><span class="omega-dot omega-dot--ok"></span>Verified</span>'
      : '<span class="omega-status"><span class="omega-dot"></span>Unverified</span>';

    if (auth.disabled) {
      statusCell += ' <span class="omega-status ms-1"><span class="omega-dot omega-dot--danger"></span>Disabled</span>';
    }
  }

  // Created cell
  const createdText = row.created ? new Date(row.created).toLocaleDateString() : '—';

  const $row = document.createElement('tr');
  $row.innerHTML = `
    <td>
      <div class="d-flex align-items-center gap-2">
        <span class="omega-icon-chip omega-icon-chip--neutral"><i class="fa-solid fa-user fa-sm"></i></span>
        <div class="min-w-0">
          <div class="text-truncate fw-semibold" style="max-width: 220px;">${escape(email)}</div>
          <div class="font-monospace text-muted text-truncate" style="max-width: 220px; font-size: 0.7rem;">${escape(uid)}</div>
        </div>
      </div>
    </td>
    <td>
      ${planChip}
      ${subStatus}
    </td>
    <td>${signInCell}</td>
    <td>${statusCell}</td>
    <td class="text-muted small">${escape(createdText)}</td>
    <td>
      <div class="dropdown">
        <button class="omega-iconbtn" type="button" data-bs-toggle="dropdown" aria-label="User actions">
          <i class="fa-solid fa-ellipsis-vertical fa-sm"></i>
        </button>
        <ul class="dropdown-menu dropdown-menu-end">
          <li><a class="dropdown-item small btn-view-user" href="#">
            <i class="fa-solid fa-eye fa-sm me-2"></i>
            View details
          </a></li>
          <li><a class="dropdown-item small btn-edit-user" href="#">
            <i class="fa-solid fa-pen fa-sm me-2"></i>
            Edit user
          </a></li>
          <li><a class="dropdown-item small btn-copy-uid" href="#">
            <i class="fa-solid fa-copy fa-sm me-2"></i>
            Copy UID
          </a></li>
          <li><a class="dropdown-item small btn-view-firebase" href="#">
            <i class="fa-solid fa-fire fa-sm me-2"></i>
            View in Explorer
          </a></li>
          <li><a class="dropdown-item small btn-signin-as" href="#">
            <i class="fa-solid fa-right-to-bracket fa-sm me-2"></i>
            Sign in as user
          </a></li>
          <li><hr class="dropdown-divider"></li>
          ${row.charged
            ? `<li><a class="dropdown-item small btn-cancel-plan" href="#">
            <i class="fa-solid fa-xmark fa-sm me-2"></i>
            Cancel plan
          </a></li>`
            : ''}
          <li><a class="dropdown-item small btn-toggle-disabled" href="#">
            ${auth?.disabled
              ? `<i class="fa-solid fa-unlock fa-sm me-2"></i> Enable user`
              : `<i class="fa-solid fa-ban fa-sm me-2"></i> Disable user`}
          </a></li>
          <li><a class="dropdown-item small text-danger btn-delete-user" href="#">
            <i class="fa-solid fa-trash fa-sm me-2"></i>
            Delete user
          </a></li>
        </ul>
      </div>
    </td>
  `;

  // Wire up action buttons
  $row.querySelector('.btn-view-user').addEventListener('click', (e) => {
    e.preventDefault();
    viewUser(uid, email);
  });

  $row.querySelector('.btn-edit-user').addEventListener('click', (e) => {
    e.preventDefault();
    editUser(uid, email);
  });

  $row.querySelector('.btn-copy-uid').addEventListener('click', (e) => {
    e.preventDefault();
    navigator.clipboard.writeText(uid);
  });

  $row.querySelector('.btn-view-firebase').addEventListener('click', (e) => {
    e.preventDefault();
    window.location.href = siteUrl(`/admin/firebase?collection=users&doc=${uid}`);
  });

  $row.querySelector('.btn-signin-as').addEventListener('click', (e) => {
    e.preventDefault();
    signInAsUser(uid, email);
  });

  $row.querySelector('.btn-cancel-plan')?.addEventListener('click', (e) => {
    e.preventDefault();
    cancelPlan(row);
  });

  $row.querySelector('.btn-toggle-disabled').addEventListener('click', (e) => {
    e.preventDefault();
    toggleDisabled(row);
  });

  $row.querySelector('.btn-delete-user').addEventListener('click', (e) => {
    e.preventDefault();
    deleteUser(uid, email);
  });

  return $row;
}

// ============================================
// User Actions
// ============================================

// Fetch the full Firestore doc on demand (the directory rows are lean)
export async function fetchFullUser(uid) {
  const doc = await omega.firestore.doc(`users/${uid}`).get();

  return doc.exists() ? { ...doc.data(), id: uid } : null;
}

async function viewUser(uid, email) {
  const $label = document.getElementById('user-detail-modal-label');
  const $json = document.getElementById('user-detail-json');

  if ($label) {
    $label.textContent = email || uid;
  }

  if ($json) {
    $json.textContent = 'Loading...';
  }

  // Wire modal footer buttons
  const $copyBtn = document.getElementById('btn-copy-uid');
  if ($copyBtn) {
    $copyBtn.onclick = () => navigator.clipboard.writeText(uid);
  }

  const $firebaseBtn = document.getElementById('btn-view-in-firebase');
  if ($firebaseBtn) {
    $firebaseBtn.onclick = () => {
      window.location.href = siteUrl(`/admin/firebase?collection=users&doc=${uid}`);
    };
  }

  // Show modal, then fill with the full doc
  const isOpen = beginDetail();
  const modal = new bootstrap.Modal(document.getElementById('user-detail-modal'));
  modal.show();

  let text;

  try {
    const userData = await fetchFullUser(uid);
    text = userData ? JSON.stringify(userData, null, 2) : 'No Firestore document for this user';
  } catch (error) {
    text = `Failed to load user: ${error.message || 'Unknown error'}`;
  }

  if ($json && isOpen()) {
    $json.textContent = text;
  }
}

/**
 * End a person's plan at its payment service. The action goes at the press, so no second press
 * sends it again, and comes back when the backend refuses. The row says when the plan is over at
 * once, and a message when it runs to its last day.
 * @param {object} row - their row of the list, one with `charged`
 */
async function cancelPlan(row) {
  const email = row.email || row.uid;

  if (!confirm(`Cancel the plan of ${email}?\n\nNo further payment is taken. A paid plan runs to its last day. A trial, or a plan whose payment failed, ends at once. They get the mail about it.`)) {
    return;
  }

  row.charged = false;
  renderUsers();

  try {
    const { ended } = await requestCancel(row.uid);

    if (ended) {
      row.subscriptionStatus = 'cancelled';
      renderUsers();
    } else {
      omega.utilities.showNotification(`The plan of ${email} is cancelled and runs to its last day.`, 'success');
    }
  } catch (error) {
    row.charged = true;
    renderUsers();

    console.error(`Failed to cancel the plan: uid=${row.uid}`, error);
    alert(`Failed to cancel the plan: ${error.message || 'Unknown error'}`);
  }
}

async function toggleDisabled(row) {
  const disabled = !(row.auth?.disabled);
  const email = row.email || row.uid;

  if (disabled && !confirm(`Disable ${email}?\n\nThis ends their sign-in, their open sessions and their API key at once. Enabling them again gives the sign-in and the key back.`)) {
    return;
  }

  try {
    const { user } = await requestChange(row.uid, { disabled });

    // Reflect the new state in the cached row
    row.auth = user.auth;

    renderUsers();
  } catch (error) {
    console.error(`Failed to update user: uid=${row.uid}`, error);
    alert(`Failed to ${disabled ? 'disable' : 'enable'} user: ${error.message || 'Unknown error'}`);
  }
}

async function deleteUser(uid, email) {
  // An admin's own account ends as anybody's own does
  const { user } = omega.auth;
  const question = uid === user.uid
    ? `Delete your own account ${email}?\n\n${whatHappensTo(user)}`
    : `Delete user ${email} (${uid})?\n\nThis will permanently delete their account and cannot be undone.`;

  if (!confirm(question)) {
    return;
  }

  try {
    const { waiting } = await requestDelete(uid);

    // It is there still, and so is its row
    if (waiting) {
      omega.utilities.showNotification('Your account waits to be deleted. You can keep it on your account page.', 'success');
      return;
    }

    const hasMore = !!nextCursor;

    // Remove from results and re-render
    rows = rows.filter((u) => u.uid !== uid);

    // The next page starts after a row that is there: the backend refuses a deleted one
    if (nextCursor === uid) {
      nextCursor = rows[rows.length - 1]?.uid || null;
    }

    if (rows.length === 0 && hasMore) {
      await fetchPage();
    } else if (rows.length === 0) {
      showEmpty(currentSearch ? 'No users match your search' : 'No users yet');
    } else {
      renderUsers();
    }
  } catch (error) {
    console.error(`Failed to delete user: uid=${uid}`, error);
    alert(`Failed to delete user: ${error.message || 'Unknown error'}`);
  }
}

async function editUser(uid, email) {
  // Init FormManager on first use
  if (!editFormManager) {
    initEditForm();
  }

  // Empty, and held until the full doc is in: a "Save" before it would store an empty form over the
  // user. The reset lets the last one go, so this one comes after it
  editFormManager.reset();
  editFormManager._setState('initializing');
  editFormManager.addGate('user').ready();
  editingUid = uid;

  // Populate read-only fields
  const $uid = document.getElementById('edit-uid');
  const $email = document.getElementById('edit-email');
  if ($uid) $uid.value = uid;
  if ($email) $email.value = email || '';

  const $admin = document.getElementById('edit-role-admin');
  const $plan = document.getElementById('edit-plan');
  const $expires = document.getElementById('edit-expires');

  const isOpen = beginEdit();
  const modal = new bootstrap.Modal(document.getElementById('user-edit-modal'));
  modal.show();

  // Fill from the full Firestore doc
  try {
    const userData = await fetchFullUser(uid);

    if (!isOpen()) {
      return;
    }

    const expiresUNIX = userData?.subscription?.expires?.timestampUNIX;

    // The plan that counts: a cancelled one reads "basic", so typing it again is a change
    filledWith = {
      admin: !!userData?.roles?.admin,
      plan: resolveSubscription(userData).plan,
      expires: expiresUNIX ? new Date(expiresUNIX * 1000).toISOString().split('T')[0] : '',
    };

    if ($admin) $admin.checked = filledWith.admin;
    if ($plan) $plan.value = filledWith.plan;
    if ($expires) $expires.value = filledWith.expires;

    editFormManager.resolveGate('user');
  } catch (error) {
    console.error(`Failed to load user for editing: uid=${uid}`, error);

    if (isOpen()) {
      editFormManager.showError(`Failed to load user: ${error.message || 'Unknown error'}`);
    }
  }
}

function initEditForm() {
  editFormManager = new FormManager(omega, '#user-edit-form', {
    allowResubmit: true,
    submittingText: 'Saving...',
  });

  // The user goes at once, before the dialog has faded: an emptied form is no edit of them
  const beginSave = closeWhenEmptied(editFormManager, 'user-edit-modal');
  editFormManager.$form.addEventListener('reset', () => { editingUid = null; });

  editFormManager.on('submit', async ({ data }) => {
    // The form can be emptied, or the next user opened, while this is saved
    const uid = editingUid;

    if (!uid) {
      return;
    }

    const closeDialog = beginSave();
    const changes = changesOf(data);

    if (!Object.keys(changes).length) {
      closeDialog();
      return;
    }

    // A refusal goes to FormManager: it says so, and the dialog stays open
    const { user } = await requestChange(uid, changes);

    // Update the cached directory row
    const row = rows.find((u) => u.uid === uid);
    if (row) {
      row.plan = user.plan;
      row.subscriptionStatus = user.subscriptionStatus;
      row.roles = user.roles;
      row.charged = user.charged;
    }

    // Close modal and re-render
    closeDialog();
    renderUsers();

    editFormManager.showSuccess('User updated');
  });
}

/**
 * What the admin changed, and nothing else: a plan that is sent counts at once, so the "basic" of
 * a cancelled plan, sent along with a changed role, would take that plan off the record.
 * @param {object} data - the edit form's data
 * @returns {{ plan: string|undefined, expires: string|undefined, roles: object|undefined }} each only when it differs from the record
 */
function changesOf(data) {
  const admin = !!data?.roles?.admin;
  const plan = data?.subscription?.product?.id?.trim() || 'basic';
  const expires = data?.subscription?.expires?.date;

  return {
    ...(plan !== filledWith.plan && { plan }),
    // The end of that day in UTC, wherever the admin is. An emptied date changes nothing
    ...(expires && expires !== filledWith.expires && { expires: `${expires}T23:59:59Z` }),
    ...(admin !== filledWith.admin && { roles: { admin } }),
  };
}

// UI state helpers
function showLoading() {
  hideAll();
  const $loading = document.getElementById('users-loading');
  if ($loading) $loading.classList.remove('d-none');
}

function showEmpty(message) {
  hideAll();
  const $empty = document.getElementById('users-empty');
  if ($empty) {
    $empty.classList.remove('d-none');
    $empty.textContent = message || 'No users found';
  }
}

function setLoadMoreBusy(busy) {
  const $loadMore = document.getElementById('btn-load-more');
  if (!$loadMore) {
    return;
  }

  $loadMore.disabled = busy;
  const $text = $loadMore.querySelector('.button-text');
  if ($text) {
    $text.textContent = busy ? 'Loading...' : 'Load more';
  }
}

function hideAll() {
  ['users-loading', 'users-empty'].forEach((id) => {
    const $el = document.getElementById(id);
    if ($el) $el.classList.add('d-none');
  });
  const $table = document.getElementById('users-table');
  const $footer = document.getElementById('users-footer');
  if ($table) $table.classList.add('d-none');
  if ($footer) $footer.classList.add('d-none');
}
