/**
 * Admin Firebase Explorer Page JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { newestOnly } from '__main_assets__/js/libs/newest-only.js';
import { getDisplayColumns, getNestedValue, renderCellValue } from './modules/cells.js';

// State
let currentCollection = '';
let currentDocPath = null;
let documents = [];
let lastDoc = null;
let isQueryActive = false;
let collectionFormManager = null;
let queryFormManager = null;

const PAGE_SIZE = 20;

// Each time the list turns to other documents. A slow answer for an earlier one would stand under
// the path of the collection that is open now, and "Save" would store it there
const beginList = newestOnly();

// Each save, and each time the editor closes: an answer is for the opening its save was sent from
const beginSave = newestOnly();

// Module
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();

    const { authenticated } = await omega.auth.getUser();

    if (authenticated) {
      initExplorer();
    }

    return resolve();
  });
};

// ============================================
// Initialize
// ============================================
function initExplorer() {
  initCollectionLinks();
  initCustomCollectionInput();
  initQueryBuilder();
  initDocumentDetail();
  initLoadMore();
  initRefresh();
  loadCollectionCounts();
}

function initCollectionLinks() {
  const $links = document.querySelectorAll('#collection-links [data-collection]');
  $links.forEach(($link) => {
    $link.addEventListener('click', (e) => {
      e.preventDefault();
      browseCollection($link.dataset.collection);
    });
  });
}

function initCustomCollectionInput() {
  collectionFormManager = new FormManager(omega, '#collection-form', {
    allowResubmit: true,
    submittingText: '...',
  });

  collectionFormManager.on('submit', async ({ data }) => {
    const path = data?.collection?.path?.trim();
    if (path) {
      await browseCollection(path);
    }
  });
}

function initQueryBuilder() {
  queryFormManager = new FormManager(omega, '#query-form', {
    allowResubmit: true,
    submittingText: 'Querying...',
  });

  queryFormManager.on('submit', async ({ data }) => {
    await runQuery(data);
  });

  const $clearQuery = document.getElementById('btn-clear-query');
  if ($clearQuery) {
    $clearQuery.addEventListener('click', () => {
      isQueryActive = false;
      $clearQuery.classList.add('d-none');
      if (currentCollection) {
        browseCollection(currentCollection);
      }
    });
  }
}

function initDocumentDetail() {
  const $backBtn = document.getElementById('btn-back-to-list');
  const $editBtn = document.getElementById('btn-edit-doc');
  const $saveBtn = document.getElementById('btn-save-doc');
  const $cancelBtn = document.getElementById('btn-cancel-edit');

  if ($backBtn) {
    $backBtn.addEventListener('click', backToList);
  }

  if ($editBtn) {
    $editBtn.addEventListener('click', startEditing);
  }

  if ($saveBtn) {
    $saveBtn.addEventListener('click', saveDocument);
  }

  if ($cancelBtn) {
    $cancelBtn.addEventListener('click', cancelEditing);
  }

  // What one admin left half typed is not the next one's to save
  omega.auth.listen({}, ({ user }, last) => {
    if (last?.user.uid !== user.uid) {
      cancelEditing();
    }
  });
}

function initLoadMore() {
  document.getElementById('btn-load-more-docs')?.addEventListener('click', loadMoreDocuments);
}

function initRefresh() {
  const $refresh = document.getElementById('btn-refresh-explorer');
  if ($refresh) {
    $refresh.addEventListener('click', () => {
      loadCollectionCounts();
      if (currentCollection) {
        browseCollection(currentCollection);
      }
    });
  }
}

// ============================================
// Collection Counts
// ============================================
async function loadCollectionCounts() {
  const { collection, getCountFromServer } = await import('firebase/firestore');
  const db = await omega.loadFirebaseFirestore();

  const $links = document.querySelectorAll('#collection-links [data-collection]');
  const promises = [];

  $links.forEach(($link) => {
    const colName = $link.dataset.collection;
    const $badge = $link.querySelector('.collection-count');

    const promise = getCountFromServer(collection(db, colName))
      .then((snap) => {
        if ($badge) {
          $badge.textContent = snap.data().count.toLocaleString();
        }
      })
      .catch(() => {
        if ($badge) {
          $badge.textContent = '—';
        }
      });

    promises.push(promise);
  });

  await Promise.allSettled(promises);
}

// ============================================
// Browse Collection
// ============================================
async function browseCollection(collectionName) {
  const isNewest = beginList();
  currentCollection = collectionName;
  currentDocPath = null;
  documents = [];
  lastDoc = null;
  isQueryActive = false;

  // Update sidebar active state
  document.querySelectorAll('#collection-links .nav-link').forEach(($link) => {
    $link.classList.toggle('active', $link.dataset.collection === collectionName);
  });

  // Update collection form input
  if (collectionFormManager) {
    collectionFormManager.setData({ collection: { path: collectionName } });
  }

  // Update breadcrumb
  updateBreadcrumb([collectionName]);

  // Show documents view
  showDocumentsView();
  showDocsLoading();

  // Clear query UI
  const $clearQuery = document.getElementById('btn-clear-query');
  if ($clearQuery) $clearQuery.classList.add('d-none');

  // Load documents
  try {
    await loadDocuments(isNewest);
  } catch (error) {
    console.error('Failed to load documents:', error);
    if (isNewest()) showDocsEmpty(`Error loading collection: ${error.message}`);
  }
}

// ============================================
// Load Documents
// ============================================
async function loadDocuments(isNewest) {
  // By id, which is Firestore's own order, so the last id says where the next page begins
  const ref = omega.firestore.collection(currentCollection).orderBy('__name__').limit(PAGE_SIZE);

  if (lastDoc) {
    ref.startAfter(lastDoc.id);
  }

  const snapshot = await ref.get();

  if (!isNewest()) return;

  if (snapshot.empty && documents.length === 0) {
    showDocsEmpty('No documents in this collection');
    return;
  }

  addDocuments(snapshot);
  renderDocuments();
}

// Put the documents a read brought under the ones that are there
function addDocuments({ docs }) {
  lastDoc = docs[docs.length - 1] || lastDoc;
  documents.push(...docs.map((doc) => ({ id: doc.id, data: doc.data() })));
}

async function loadMoreDocuments() {
  // Not drawn for a query, whose answer is one page
  if (!lastDoc || isQueryActive) {
    return;
  }

  const isNewest = beginList();

  setLoadMoreBusy(true);

  try {
    await loadDocuments(isNewest);
  } catch (error) {
    console.error('Failed to load more:', error);

    // Whatever list is drawn gives the button back by itself
    if (isNewest()) setLoadMoreBusy(false);
  }
}

function setLoadMoreBusy(busy) {
  const $btn = document.getElementById('btn-load-more-docs');

  if ($btn) {
    $btn.disabled = busy;
    $btn.textContent = busy ? 'Loading...' : 'Load more';
  }
}

// ============================================
// Render Documents Table
// ============================================
function renderDocuments() {
  const $table = document.getElementById('docs-table');
  const $thead = document.getElementById('docs-thead-row');
  const $tbody = document.getElementById('docs-tbody');
  const $footer = document.getElementById('docs-footer');
  const $count = document.getElementById('docs-count');
  const $loadMore = document.getElementById('btn-load-more-docs');
  const $loading = document.getElementById('docs-loading');
  const $empty = document.getElementById('docs-empty');

  if ($loading) $loading.classList.add('d-none');
  if ($empty) $empty.classList.add('d-none');

  if (documents.length === 0) {
    showDocsEmpty('No documents found');
    return;
  }

  // Determine columns from first document
  const firstDoc = documents[0].data;
  const columns = getDisplayColumns(firstDoc);

  // Build header
  if ($thead) {
    $thead.innerHTML = '<th>Document ID</th>';
    columns.forEach((col) => {
      $thead.innerHTML += `<th>${omega.utilities.escapeHTML(col)}</th>`;
    });
    $thead.innerHTML += '<th style="width: 40px;"></th>';
  }

  // Build rows
  if ($tbody) {
    $tbody.innerHTML = '';
    documents.forEach((doc) => {
      const $row = document.createElement('tr');
      $row.style.cursor = 'pointer';

      let cells = `<td class="font-monospace small text-truncate" style="max-width: 200px;" title="${omega.utilities.escapeHTML(doc.id)}">${omega.utilities.escapeHTML(doc.id)}</td>`;

      columns.forEach((col) => {
        const value = getNestedValue(doc.data, col);
        cells += `<td class="small text-truncate" style="max-width: 180px;" title="${omega.utilities.escapeHTML(value ?? '')}">${renderCellValue(value)}</td>`;
      });

      cells += `<td>
        <button class="btn btn-sm btn-link p-0 btn-view-doc" data-doc-id="${omega.utilities.escapeHTML(doc.id)}">
          <i class="fa-solid fa-file fa-sm"></i>
        </button>
      </td>`;

      $row.innerHTML = cells;

      // Click anywhere on row to view doc
      $row.addEventListener('click', (e) => {
        if (e.target.closest('.btn-view-doc')) {
          return;
        }
        viewDocument(doc.id, doc.data);
      });

      // View button click
      const $viewBtn = $row.querySelector('.btn-view-doc');
      if ($viewBtn) {
        $viewBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          viewDocument(doc.id, doc.data);
        });
      }

      $tbody.appendChild($row);
    });
  }

  if ($table) $table.classList.remove('d-none');
  if ($footer) $footer.classList.remove('d-none');

  if ($count) {
    $count.textContent = `${documents.length} document${documents.length !== 1 ? 's' : ''} loaded`;
  }

  // Show/hide load more
  if ($loadMore) {
    $loadMore.classList.toggle('d-none', !lastDoc || isQueryActive);
  }

  setLoadMoreBusy(false);
}

// ============================================
// View Document
// ============================================
function viewDocument(docId, data) {
  currentDocPath = `${currentCollection}/${docId}`;

  // Update breadcrumb
  updateBreadcrumb([currentCollection, docId]);

  // Show detail view
  const $docsView = document.getElementById('view-documents');
  const $docView = document.getElementById('view-document');
  if ($docsView) $docsView.classList.add('d-none');
  if ($docView) $docView.classList.remove('d-none');

  // Set path
  const $path = document.getElementById('doc-detail-path');
  if ($path) $path.textContent = currentDocPath;

  // Render JSON
  const $jsonContent = document.getElementById('doc-json-content');
  if ($jsonContent) {
    $jsonContent.textContent = JSON.stringify(data, null, 2);
  }

  // Ensure viewer is shown, editor is hidden
  showViewer();
}

function backToList() {
  currentDocPath = null;
  showDocumentsView();
  updateBreadcrumb(currentCollection ? [currentCollection] : []);
}

// ============================================
// Edit Document
// ============================================
function startEditing() {
  const $jsonContent = document.getElementById('doc-json-content');
  const $editor = document.getElementById('doc-json-editor');

  if ($jsonContent && $editor) {
    $editor.value = $jsonContent.textContent;
  }

  showEditor();
}

function cancelEditing() {
  const $editor = document.getElementById('doc-json-editor');
  if ($editor) $editor.value = '';

  showViewer();
}

// The editor has closed. The next opening starts with a "Save" to press
function endSave() {
  beginSave();
  setSaveBusy(false);
}

function setSaveBusy(busy) {
  const $btn = document.getElementById('btn-save-doc');

  if ($btn && $btn.disabled !== busy) {
    $btn.disabled = busy;
    $btn.innerHTML = busy ? 'Saving...' : '<i class="fa-solid fa-floppy-disk fa-sm me-1"></i> Save';
  }
}

async function saveDocument() {
  const $editor = document.getElementById('doc-json-editor');
  const $error = document.getElementById('doc-editor-error');

  if (!$editor || !currentDocPath) {
    return;
  }

  // Parse JSON
  let parsedData;
  try {
    parsedData = JSON.parse($editor.value);
  } catch (e) {
    if ($error) {
      $error.textContent = `Invalid JSON: ${e.message}`;
      $error.classList.remove('d-none');
    }
    return;
  }

  if ($error) $error.classList.add('d-none');

  const isStillOpen = beginSave();
  setSaveBusy(true);

  // Another document, or another collection, can be open once this one is saved
  const docPath = currentDocPath;
  const doc = documents.find((d) => d.id === docPath.split('/').pop());

  try {
    await omega.firestore.doc(docPath).set(parsedData, { merge: true });

    // Update the local document cache
    if (doc) doc.data = parsedData;

    // Update JSON viewer and switch back
    if (currentDocPath === docPath) {
      const $jsonContent = document.getElementById('doc-json-content');
      if ($jsonContent) $jsonContent.textContent = JSON.stringify(parsedData, null, 2);
    }
    if (isStillOpen()) showViewer();
  } catch (error) {
    console.error('Failed to save document:', error);
    if ($error && isStillOpen()) {
      $error.textContent = `Save failed: ${error.message}`;
      $error.classList.remove('d-none');
      setSaveBusy(false);
    } else {
      omega.utilities.showNotification(`Failed to save ${docPath}: ${error.message}`, { type: 'danger' });
    }
  }
}

// ============================================
// Query Builder
// ============================================
async function runQuery(data) {
  if (!currentCollection) {
    return;
  }

  const field = data?.query?.field?.trim();
  const operator = data?.query?.operator;
  let value = data?.query?.value?.trim();

  if (!field || !value) {
    return;
  }

  const $clearQuery = document.getElementById('btn-clear-query');

  // Auto-detect value type
  value = parseQueryValue(value);

  // Reset state
  const isNewest = beginList();
  documents = [];
  lastDoc = null;
  isQueryActive = true;

  showDocsLoading();

  if ($clearQuery) $clearQuery.classList.remove('d-none');

  try {
    const snapshot = await omega.firestore.collection(currentCollection)
      .where(field, operator, value)
      .limit(PAGE_SIZE)
      .get();

    if (!isNewest()) return;

    addDocuments(snapshot);
    renderDocuments();

    if (documents.length === 0) {
      showDocsEmpty('No documents match your query');
    }
  } catch (error) {
    console.error('Query failed:', error);
    if (isNewest()) showDocsEmpty(`Query error: ${error.message}`);
  }
}

function parseQueryValue(value) {
  // Boolean
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value === 'null') return null;

  // Number
  const num = Number(value);
  if (!isNaN(num) && value !== '') return num;

  // String
  return value;
}

// ============================================
// UI Helpers
// ============================================
function updateBreadcrumb(segments) {
  const $breadcrumb = document.querySelector('#explorer-breadcrumb .breadcrumb');
  if (!$breadcrumb) {
    return;
  }

  $breadcrumb.innerHTML = `
    <li class="breadcrumb-item">
      <a href="#" id="breadcrumb-root"><i class="fa-solid fa-folder fa-xs"></i></a>
    </li>
  `;

  // Re-bind root click
  const $root = $breadcrumb.querySelector('#breadcrumb-root');
  if ($root) {
    $root.addEventListener('click', (e) => {
      e.preventDefault();
      beginList();
      currentCollection = '';
      currentDocPath = null;
      documents = [];
      lastDoc = null;
      showDocumentsView();
      showDocsEmpty('Select a collection to browse documents');
      updateBreadcrumb([]);

      // Clear active states
      document.querySelectorAll('#collection-links .nav-link').forEach(($link) => {
        $link.classList.remove('active');
      });
    });
  }

  segments.forEach((segment, i) => {
    const $li = document.createElement('li');
    $li.className = 'breadcrumb-item';

    if (i === segments.length - 1) {
      // Last segment — active
      $li.classList.add('active');
      $li.textContent = segment;
    } else {
      // Clickable segment
      const $a = document.createElement('a');
      $a.href = '#';
      $a.textContent = segment;
      $a.addEventListener('click', (e) => {
        e.preventDefault();
        if (i === 0) {
          browseCollection(segment);
        }
      });
      $li.appendChild($a);
    }

    $breadcrumb.appendChild($li);
  });
}

function showDocumentsView() {
  const $docsView = document.getElementById('view-documents');
  const $docView = document.getElementById('view-document');
  if ($docsView) $docsView.classList.remove('d-none');
  if ($docView) $docView.classList.add('d-none');

  endSave();
}

function showDocsLoading() {
  const $loading = document.getElementById('docs-loading');
  const $empty = document.getElementById('docs-empty');
  const $table = document.getElementById('docs-table');
  const $footer = document.getElementById('docs-footer');

  if ($loading) $loading.classList.remove('d-none');
  if ($empty) $empty.classList.add('d-none');
  if ($table) $table.classList.add('d-none');
  if ($footer) $footer.classList.add('d-none');
}

function showDocsEmpty(message) {
  const $loading = document.getElementById('docs-loading');
  const $empty = document.getElementById('docs-empty');
  const $table = document.getElementById('docs-table');
  const $footer = document.getElementById('docs-footer');

  if ($loading) $loading.classList.add('d-none');
  if ($table) $table.classList.add('d-none');
  if ($footer) $footer.classList.add('d-none');

  if ($empty) {
    $empty.classList.remove('d-none');
    $empty.textContent = message || 'No documents found';
  }
}

function showViewer() {
  const $viewer = document.getElementById('doc-json-viewer');
  const $editorWrapper = document.getElementById('doc-editor-wrapper');
  const $editBtn = document.getElementById('btn-edit-doc');
  const $error = document.getElementById('doc-editor-error');

  if ($viewer) $viewer.classList.remove('d-none');
  if ($editorWrapper) $editorWrapper.classList.add('d-none');
  if ($editBtn) $editBtn.classList.remove('d-none');
  if ($error) $error.classList.add('d-none');

  endSave();
}

function showEditor() {
  const $viewer = document.getElementById('doc-json-viewer');
  const $editorWrapper = document.getElementById('doc-editor-wrapper');
  const $editBtn = document.getElementById('btn-edit-doc');

  if ($viewer) $viewer.classList.add('d-none');
  if ($editorWrapper) $editorWrapper.classList.remove('d-none');
  if ($editBtn) $editBtn.classList.add('d-none');
}
