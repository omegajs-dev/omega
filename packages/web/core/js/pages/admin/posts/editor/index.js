/**
 * Admin Post Editor Page JavaScript
 *
 * One form, two modes. Create (default): POST /admin/posts. Edit (?post=<url>): the
 * same fields but the address, filled from the post, then PUT /admin/posts. Saving
 * dispatches a site build unless the deploy switch is off. A local backend saves on
 * this computer alone.
 *
 * Every CMS call names THIS website's target, since one backend serves every
 * website a brand runs.
 */

// Libraries
import { FormManager } from '@omega.js/client/modules/form-manager.js';
import { slugify } from '@omega.js/client/modules/slugify.js';
import omega from '@omega.js/web/runtime';
import { isStillHere } from '__main_assets__/js/libs/auth/somebody-else.js';
import { newestOnly } from '__main_assets__/js/libs/newest-only.js';
import { siteUrl } from '__main_assets__/js/libs/path-prefix.js';

// The parts of the page that take each other's place
const PARTS = ['editor-form-card', 'editor-loading', 'editor-load-error', 'editor-success'];

// State
let formManager = null;
let editUrl = null;
let slugTouched = false;

// The lists of the post an edit began with, by the field that shows each
let loadedLists = {};

// The id each address of a new post is sent with, so a save pressed again is the same post
const sentIds = new Map();

const beginLoad = newestOnly();

// Module
export default () => {
  return new Promise(async function (resolve) {
    await omega.dom.ready();

    const { authenticated } = await omega.auth.getUser();

    if (authenticated) {
      startEditor();
    }

    return resolve();
  });
};

// Open the editor on the post the address names, else on a new one
function startEditor() {
  editUrl = new URLSearchParams(window.location.search).get('post');

  initForm();

  if (editUrl) {
    enterEditMode();
  } else {
    initSlugFollow();
    formManager.$form.addEventListener('reset', () => sentIds.clear());
  }
}

// Show one of PARTS, in place of whichever is there
function showPart(part) {
  PARTS.forEach((id) => document.getElementById(id)?.classList.toggle('d-none', id !== part));
}

// ============================================
// Create mode
// ============================================

// Slug follows the title until it's edited by hand
function initSlugFollow() {
  const $title = document.getElementById('editor-title');
  const $slug = document.getElementById('editor-slug');
  if (!$title || !$slug) {
    return;
  }

  $title.addEventListener('input', () => {
    if (!slugTouched) {
      $slug.value = slugify($title.value);
    }
  });

  $slug.addEventListener('input', () => {
    slugTouched = $slug.value.trim() !== '';
  });

  // The slug typed by hand is gone with the rest of an emptied form
  formManager.$form.addEventListener('reset', () => { slugTouched = false; });
}

// The id of the new post at an address: the unix second it was first sent in, or the next one
// that no other address has, since a post's pictures lie in a folder of that name
function idFor(address) {
  if (!sentIds.has(address)) {
    sentIds.set(address, Math.max(Math.floor(Date.now() / 1000), ...[...sentIds.values()].map((id) => id + 1)));
  }

  return sentIds.get(address);
}

// ============================================
// Edit mode
// ============================================

function enterEditMode() {
  const $note = document.getElementById('editor-mode-note');
  const $submitText = document.getElementById('editor-submit-text');
  const $slug = document.getElementById('editor-slug');

  if ($note) $note.textContent = 'Editing a live post. Its address stays as it is.';
  if ($submitText) $submitText.textContent = 'Save changes';

  // A field nobody has to fill in must not stop the save either
  document.getElementById('editor-slug-group').classList.add('d-none');
  $slug.required = false;
  $slug.disabled = true;
  document.getElementById('editor-header-image').required = false;
  document.getElementById('editor-header-image-hint').textContent = 'Leave it empty to keep the picture';
  document.getElementById('editor-author').placeholder = 'Empty: the brand';

  // FormManager empties the form when another admin signs in, who gets the post loaded for them
  formManager.$form.addEventListener('reset', () => loadPost());

  loadPost();
}

// Load the live post into the form, for whoever is signed in now
async function loadPost() {
  const isNewest = beginLoad();

  showPart('editor-loading');

  // The form is emptied for a saved account too, while the page still holds the admin before,
  // and a call made then is refused
  await omega.auth.getUser();

  try {
    const url = new URL(`${omega.getApiUrl()}/omega/content/posts`);
    url.searchParams.set('url', editUrl);
    if (targetName()) {
      url.searchParams.set('target', targetName());
    }

    const post = await omega.request(url.toString(), {
      method: 'GET',
      timeout: 60000,
      tries: 1,
      log: true,
    });

    if (!isNewest()) {
      return;
    }

    fillForm(post);

    // Show the whole frontmatter for transparency
    const $details = document.getElementById('editor-frontmatter-details');
    const $frontmatter = document.getElementById('editor-frontmatter');
    if ($details && $frontmatter && post?.frontmatter) {
      $frontmatter.textContent = post.frontmatter;
      $details.classList.remove('d-none');
    }

    showPart('editor-form-card');
  } catch (error) {
    console.error('Failed to load post:', error);

    if (!isNewest()) {
      return;
    }

    const $message = document.getElementById('editor-load-error-message');
    if ($message) $message.textContent = error.message || 'Unknown error';
    showPart('editor-load-error');
  }
}

// Fill the form from the post. The header picture's field stays empty: one typed there is a new one
function fillForm(post) {
  loadedLists = {
    'post.categories': [].concat(post?.categories || []),
    'post.tags': [].concat(post?.tags || []),
  };

  const values = {
    'editor-title': post?.title,
    'editor-author': post?.author,
    'editor-description': post?.description,
    'editor-categories': showList('post.categories'),
    'editor-tags': showList('post.tags'),
    'editor-body': post?.body,
  };

  for (const [id, value] of Object.entries(values)) {
    document.getElementById(id).value = value || '';
  }

  // A post that came with no description may stay without one
  const $description = document.getElementById('editor-description');
  $description.required = $description.value.trim() !== '';
}

// A list of the post as its field shows it
function showList(field) {
  return (loadedLists[field] || []).join(', ');
}

// ============================================
// Submit
// ============================================

function initForm() {
  formManager = new FormManager(omega, '#post-editor-form', {
    allowResubmit: true,
    submittingText: 'Saving...',
  });

  formManager.on('submit', async ({ data }) => {
    const post = data?.post || {};
    const author = (post.author || '').trim();
    const description = (post.description || '').trim();
    const headerImageURL = (post.headerImageURL || '').trim();

    const payload = {
      title: (post.title || '').trim(),
      url: editUrl || slugify(post.url || post.title || ''),
      body: post.body || '',
      categories: listIn('post.categories', post.categories),
      tags: listIn('post.tags', post.tags),
      deploy: post.deploy === true,
    };

    // The backend refuses an empty one, so a post that never had any says nothing of it
    if (description || document.getElementById('editor-description').required) {
      payload.description = description;
    }

    // A new post with no author gets one server-side. In an edit an empty one takes the author out
    if (editUrl || author) {
      payload.author = author;
    }

    // An edit keeps the picture unless another one was typed
    if (headerImageURL) {
      payload.headerImageURL = headerImageURL;
    }

    if (!editUrl) {
      payload.id = idFor(payload.url);
    }

    if (targetName()) {
      payload.target = targetName();
    }

    const { uid } = omega.auth.user;

    // A refusal goes to FormManager: it says so, and the post stays in the form, not yet saved
    const response = await omega.request(`/omega/admin/posts`, {
      method: editUrl ? 'PUT' : 'POST',
      timeout: 190000,
      tries: 1,
      log: true,
      body: payload,
    }).catch((error) => {
      // Another post has the address, which the person can change right there
      if (!editUrl && error.code === 409) {
        formManager.throwFieldErrors({ 'post.url': error.message });
      }

      throw error;
    });

    // Somebody else can have signed in meanwhile: the post in the form is theirs to edit
    if (await isStillHere(uid)) {
      showSuccess(response, payload);
    }
  });
}

// WHICH website this page belongs to: the build's own target name, from
// the client config the page was baked with. Absent (a build that resolved no
// name) means "do not say", which is what the backend's single-web-target
// default expects.
function targetName() {
  return omega.config.target || null;
}

// The list a field holds. One left as it was filled is sent as the post has it, since a category
// may hold a comma itself
function listIn(field, value) {
  return loadedLists[field] && value === showList(field) ? loadedLists[field] : splitList(value);
}

function splitList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

// Swap the form for the success panel
function showSuccess(response, payload) {
  const $title = document.getElementById('editor-success-title');
  const $detail = document.getElementById('editor-success-detail');
  const $view = document.getElementById('btn-view-post');

  // A local backend keeps the post on this computer: no commit, and no build
  const isLocal = response?.local === true;

  // A save before this one went through, though its answer never came: this one changed nothing
  const isOld = response?.existed === true;

  if ($title) {
    $title.textContent = isOld ? 'The post was saved the first time' : isLocal ? 'Saved on this computer' : editUrl ? 'Changes committed' : 'Post committed';
  }

  if ($detail) {
    if (isOld) {
      $detail.textContent = 'It has the words you sent then. What you changed since is not in it: edit the post to change it.';
    } else if (isLocal) {
      $detail.textContent = 'Only your local website shows it. Nothing was sent to GitHub.';
    } else if (response?.deployDispatched === true) {
      $detail.textContent = 'A site build was dispatched. It goes live when the build finishes.';
    } else if (payload.deploy === false) {
      $detail.textContent = 'Deploy skipped. The commit rides the next site build.';
    } else {
      $detail.textContent = 'The commit landed, but the build dispatch could not be confirmed. Check the repo\'s Actions.';
    }
  }

  if ($view) {
    $view.href = editUrl || siteUrl(`/blog/${payload.url}`);
  }

  if (isOld) {
    const $edit = document.getElementById('btn-edit-post');
    const address = new URL(siteUrl(`/blog/${payload.url}`), window.location.origin).href;

    $edit.href = siteUrl(`/admin/posts/editor?post=${encodeURIComponent(address)}`);
    $edit.classList.remove('d-none');
  }

  showPart('editor-success');
}
