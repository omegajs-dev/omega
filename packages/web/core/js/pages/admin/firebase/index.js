/**
 * Admin Firebase Explorer Page JavaScript
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import omega from '@omega.js/web/runtime';
import { newestOnly } from '__main_assets__/js/libs/newest-only.js';
import { getDisplayColumns, getNestedValue, renderCellValue } from './modules/cells.js';
import { showDocsEmpty, showDocsLoading } from './modules/list-notice.js';

// State
let currentCollection = '';
let currentDocPath = null;
let documents = [];
let lastDoc = null;
let isQueryActive = false;
let collectionFormManager = null;
let queryFormManager = null;
let documentFormManager = null;

// The document as the editor was opened with it. A save sends it along, and the backend writes over no newer one
let openedDocument = null;

const PAGE_SIZE = 20;

// What the page says of a save that the backend refused, since the stored document is another one by now
const CHANGED = 'Somebody changed this document after you opened it, so nothing was saved. "Load it again" shows the newer one in place of your text.';
const GONE = 'This document is gone: somebody deleted it.';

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
  const $cancelBtn = document.getElementById('btn-cancel-edit');

  documentFormManager = new FormManager(omega, '#doc-edit-form', {
    submittingText: 'Saving...',
  });

  documentFormManager.on('validation', ({ data, setError }) => {
    let typed;

    try {
      typed = JSON.parse(data.document);
    } catch (e) {
      setError('document', `Invalid JSON: ${e.message}`);
      return;
    }

    // The route would store a list's items under the names 0, 1, 2
    if (!typed || typeof typed !== 'object' || Array.isArray(typed)) {
      setError('document', 'A document is an object: { ... }');
    }
  });

  documentFormManager.on('submit', async ({ data }) => {
    // The form holds all its buttons while it sends, and a save on its way can be left all the same
    $cancelBtn.disabled = false;

    await saveDocument(JSON.parse(data.document));
  });

  if ($backBtn) {
    $backBtn.addEventListener('click', backToList);
  }

  if ($editBtn) {
    $editBtn.addEventListener('click', startEditing);
  }

  if ($cancelBtn) {
    $cancelBtn.addEventListener('click', showViewer);
  }

  document.getElementById('btn-reload-doc').addEventListener('click', reloadDocument);

  // What one admin left half typed is not the next one's to save
  omega.auth.listen({}, ({ user }, last) => {
    if (last?.user.uid !== user.uid) {
      showViewer();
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
  showJson(data);

  // Ensure viewer is shown, editor is hidden
  showViewer();
}

function showJson(data) {
  document.getElementById('doc-json-content').textContent = JSON.stringify(data, null, 2);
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
  const { textContent } = document.getElementById('doc-json-content');

  document.getElementById('doc-json-editor').value = textContent;
  openedDocument = JSON.parse(textContent);

  showEditor();
}

// The editor has closed, with nothing left in it to save. The next opening starts with a "Save" to press
function endSave() {
  beginSave();
  documentFormManager.reset();
  showChanged('');
}

const listedDocument = (docPath) => documents.find((d) => d.id === docPath.split('/').pop());

async function saveDocument(parsedData) {
  const isStillOpen = beginSave();

  // Another document, or another collection, can be open once this one is saved
  const docPath = currentDocPath;
  const doc = listedDocument(docPath);
  let metadata;

  showChanged('');

  try {
    // Never from the browser: the backend logs who saved what, and the database rules refuse a
    // field omega keeps in a person's record
    ({ metadata } = await omega.request('/omega/admin/firestore', {
      method: 'POST',
      timeout: 30000,
      body: { path: docPath, document: parsedData, before: openedDocument, merge: false, metadataTag: 'admin/firebase' },
    }));
  } catch (error) {
    console.error('Failed to save document:', error);

    if (error.code === 409 && isStillOpen()) {
      showChanged(CHANGED);
      throw new Error(CHANGED);
    }

    throw new Error(`${isStillOpen() ? 'Save failed' : `Failed to save ${docPath}`}: ${error.message}`);
  }

  // As it is stored now, with the date of this save: the next one starts from it
  const stored = { ...parsedData, metadata };

  // Update the local document cache
  if (doc) doc.data = stored;

  // Update JSON viewer and switch back
  if (currentDocPath === docPath) showJson(stored);
  if (isStillOpen()) {
    showViewer();
    documentFormManager.moveFocus(document.getElementById('btn-edit-doc'));
  }
}

// "Load it again": what is stored now takes the place of the typed text
async function reloadDocument() {
  const isStillOpen = beginSave();
  const docPath = currentDocPath;
  let stored;

  try {
    stored = await omega.firestore.doc(docPath).get();
  } catch (error) {
    console.error('Failed to load document:', error);
    if (isStillOpen()) documentFormManager.showError(`Failed to load ${docPath}: ${error.message}`);
    return;
  }

  if (!isStillOpen()) return;

  if (!stored.exists()) {
    showChanged(GONE);
    documentFormManager.showError(GONE);
    return;
  }

  const doc = listedDocument(docPath);

  if (doc) {
    doc.data = stored.data();
    renderDocuments();
  }

  // The editor closes and opens anew, with nothing of the refused save left in it
  showJson(stored.data());
  showViewer();
  startEditing();
  document.getElementById('doc-json-editor').focus();
}

// Why a save was refused, beside the typed text, and the button that loads the document again.
// Both go with no words
function showChanged(words) {
  const $words = document.getElementById('doc-changed');

  $words.textContent = words;
  $words.style.display = words ? 'block' : 'none';
  document.getElementById('btn-reload-doc').classList.toggle('d-none', !words);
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

function showViewer() {
  const $viewer = document.getElementById('doc-json-viewer');
  const $editorWrapper = document.getElementById('doc-editor-wrapper');
  const $editBtn = document.getElementById('btn-edit-doc');

  if ($viewer) $viewer.classList.remove('d-none');
  if ($editorWrapper) $editorWrapper.classList.add('d-none');
  if ($editBtn) $editBtn.classList.remove('d-none');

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
