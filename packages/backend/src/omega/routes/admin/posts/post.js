/**
 * POST /admin/posts - Create blog post
 * Admin/blogger endpoint to write a post and its images into the website's files, together
 */
import moment from 'moment';
import powertools from 'node-powertools';
import path from 'path';
import lodash from 'lodash';
import { errorWithCode } from '@omega.js/client/modules/error-with-code.js';

import { cleanBody } from './clean-body.js';
import { renderPost } from './render-post.js';
import { storePictures } from './store-pictures.js';
import { cmsWriteContext, sitePath } from '../../../helpers/web-target.js';
import { wholeFolder, failureCode } from '../../../helpers/site-files/index.js';
import { claimAddress } from '../../../helpers/post-address.js';
import { POSTS_DIR, picturesFolder, picturesShownBy, postNameOf, readPostFile } from '../../../helpers/post-files.js';

const { get, set } = lodash;

export default async ({ ctx, omega, user, data, analytics }) => {
  // WHICH website of the brand, and its files: the one web target by default, the
  // named one when the brand runs several
  const { files, target } = cmsWriteContext(ctx, { user, data });

  const now = ctx.meta.startTime.timestamp;

  // Check for required values. One of blanks alone is none
  if (!data.title?.trim()) {
    return ctx.respond('Missing required parameter: title', { code: 400 });
  }
  if (!data.url) {
    return ctx.respond('Missing required parameter: url', { code: 400 });
  }
  if (!data.description?.trim()) {
    return ctx.respond('Missing required parameter: description', { code: 400 });
  }
  if (!data.headerImageURL) {
    return ctx.respond('Missing required parameter: headerImageURL', { code: 400 });
  }
  if (!data.body) {
    return ctx.respond('Missing required parameter: body', { code: 400 });
  }

  // Fix URL: drop a leading blog/, then slugify (which handles slashes and special characters)
  data.url = omega.utilities.slugify(data.url.replace(/^\/*blog\//i, ''));
  if (!data.url) {
    return ctx.respond('The address has nothing left in it: send a url with some of a to z or 0 to 9', { code: 400 });
  }

  // The post this is, for whoever has its address. Only an id that was sent says it is the same one
  const claim = { target, slug: data.url, id: data.id };

  // Fix body
  data.body = cleanBody(data.body, data.title);

  // Fix other values
  data.author = data.author || powertools.random(['alex-raeburn', 'rare-ivy', 'christina-hill']);
  data.source = data.source || null;
  data.date = moment.utc(data.date || now).subtract(1, 'days').format('YYYY-MM-DD');
  data.id = data.id || Math.round(new Date(now).getTime() / 1000);

  // Where the post lands. An empty postPath is no part of it: the year's folder holds the post itself
  const newFile = sitePath(target, [POSTS_DIR, moment.utc(now).format('YYYY'), data.postPath, `${data.date}-${data.url}.md`].filter(Boolean).join('/'));

  // Asked before a picture is downloaded. A post that was sent before is there, and stays that one
  const prepare = async () => {
    const sentBefore = await claimAddress(files, claim);

    ctx.log('main(): Creating post...', sentBefore || newFile);

    return sentBefore
      ? storedPost(files, { path: sentBefore, id: data.id, target })
      : newPost(ctx, { data, path: newFile, target });
  };
  const post = await prepare().catch(e => e);
  if (post instanceof Error) {
    return ctx.respond(post.message, { code: failureCode(post) });
  }

  // The answer says what the file holds, each list as JSON text
  Object.assign(data, post.holds);
  listsToText(data);

  // Asked of each branch again, for a post that came meanwhile. One that has this post stays as
  // it is, so an edit of it is not lost, and one that lacks it gets it
  const pick = async (place) => (await claimAddress(place, claim) ? null : []);

  // The post comes last, so its images are there before it is
  const written = await files.write(post.files, `📦 admin/posts:create ${data.path}`, { pick }).catch(e => e);
  if (written instanceof Error) {
    return ctx.respond(written.message, { code: failureCode(written) });
  }

  // Content-publish implies deploy (deploy: false opts out)
  Object.assign(data, written, await files.publish(data));

  // Track analytics
  analytics.event('admin/posts', { action: 'create' });

  // Never printed: it holds the whole post
  return ctx.respond(data, { log: false });
};

// Helper: What a file's place says of it
function placeOf(file) {
  return { path: file, directory: path.posix.dirname(file), date: postNameOf(file).date };
}

// Helper: The files of a new post, its pictures downloaded. The text shows its own from the
// post's folder. A header picture that cannot be had is the caller's to change, so a 400
async function newPost(ctx, { data, path: file, target }) {
  const pictures = await storePictures(ctx, {
    body: data.body,
    header: { src: data.headerImageURL, alt: data.url },
    folder: picturesFolder(target, data.id),
    isNew: true,
  }).catch((e) => {
    throw errorWithCode(e.message, 400);
  });

  return {
    holds: { ...placeOf(file), body: pictures.body },
    files: [...pictures.files, { path: file, bytes: Buffer.from(renderPost({ ...data, body: pictures.body })) }],
  };
}

// Helper: The files of a post that is there already, for a branch that lacks them. Nothing of the
// request is in them, so the answer holds the words that ARE stored, and says that they were
async function storedPost(files, { path: file, id, target }) {
  const { sha, bytes } = await files.read(file);
  const text = bytes.toString();
  const { parsed: { layout = null, post }, body } = readPostFile(text);
  const fields = ['title', 'description', 'author', 'id', 'tags', 'categories', 'source'].map((name) => [name, post[name] ?? null]);
  const folder = await wholeFolder(files, picturesFolder(target, id));
  const shown = picturesShownBy({ path: file, text, files: folder, target });

  return {
    holds: {
      ...placeOf(file),
      existed: true,
      layout,
      ...Object.fromEntries(fields),
      body,
      // Which address the picture came from is kept nowhere, so the answer names none
      headerImageURL: undefined,
    },
    files: [...folder.filter((picture) => shown.includes(picture.path)), { path: file, sha }],
  };
}

// Helper: Turn each list of the payload into its JSON text, in place
function listsToText(payload) {
  powertools.getKeys(payload).forEach((item) => {
    const value = get(payload, item);
    const isArray = Array.isArray(value);

    if (isArray) {
      set(payload, item, JSON.stringify(value));
    }
  });
}
