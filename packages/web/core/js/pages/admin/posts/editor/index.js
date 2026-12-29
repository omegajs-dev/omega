/**
 * Admin Post Editor Page JavaScript
 *
 * One editor, two modes. Create (default): the full frontmatter form, then
 * POST /admin/posts. Edit (?post=<url>): title and body only, then PUT
 * /admin/posts, which keeps the frontmatter. Saving dispatches a site build
 * unless the deploy switch is off. A local backend saves on this computer alone.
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

// ============================================
// Edit mode
// ============================================

function enterEditMode() {
  const $note = document.getElementById('editor-mode-note');
  const $submitText = document.getElementById('editor-submit-text');

  if ($note) $note.textContent = 'Editing a live post. Title and body are editable, frontmatter is preserved';
  if ($submitText) $submitText.textContent = 'Save changes';

  // Create-only fields don't apply on edit — hide them and drop their
  // required flags so HTML5 validation doesn't block the submit
  document.querySelectorAll('.create-only').forEach(($wrapper) => {
    $wrapper.classList.add('d-none');
    $wrapper.querySelectorAll('input, textarea').forEach(($field) => {
      $field.required = false;
      $field.disabled = true;
    });
  });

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

    const $title = document.getElementById('editor-title');
    const $body = document.getElementById('editor-body');
    if ($title) $title.value = post?.title || '';
    if ($body) $body.value = post?.body || '';

    // Show the preserved frontmatter for transparency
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
    const deploy = post.deploy === true;

    const payload = editUrl
      ? {
          url: editUrl,
          title: (post.title || '').trim(),
          body: post.body || '',
          deploy: deploy,
        }
      : {
          title: (post.title || '').trim(),
          url: slugify(post.url || post.title || ''),
          description: (post.description || '').trim(),
          headerImageURL: (post.headerImageURL || '').trim(),
          body: post.body || '',
          categories: splitList(post.categories),
          tags: splitList(post.tags),
          deploy: deploy,
        };

    // Author defaults to the brand server-side — only send a real one
    if (!editUrl && post.author?.trim()) {
      payload.author = post.author.trim();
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

  if ($title) {
    $title.textContent = isLocal ? 'Saved on this computer' : editUrl ? 'Changes committed' : 'Post committed';
  }

  if ($detail) {
    if (isLocal) {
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

  showPart('editor-success');
}
