/**
 * PUT /admin/posts - Edit blog post
 * Admin/blogger endpoint to change what is sent of a website's blog post, its pictures included
 */
import fetch from 'wonderful-fetch';
import lodash from 'lodash';
import { postPictureFolder } from '@omega.js/devkit/post-picture';

import { cleanBody } from './clean-body.js';
import { unneededPictures } from './others-pictures.js';
import { editFrontMatter } from './render-post.js';
import { storePictures, picturesElsewhere } from './store-pictures.js';
import { sentFields } from '../../../helpers/schema.js';
import { cmsWriteContext } from '../../../helpers/web-target.js';
import { wholeFolder, failureCode } from '../../../helpers/site-files/index.js';
import { postsFolder, picturesFolder, folderIdOf, postNameOf, picturesShownBy } from '../../../helpers/post-files.js';

// What an edit can change, each only when it is sent
const EDITABLE = ['body', 'title', 'description', 'headerImageURL', 'author', 'tags', 'categories'];

export default async ({ ctx, user, data, analytics }) => {
  // The website's files. It names the website on `data.target`, and the read below
  // is scoped to it, so an edit lands in the same folder the create wrote to
  const { files, target } = cmsWriteContext(ctx, { user, data });

  const sent = changesIn(sentFields(data, ctx.request.data));

  // Check for required values
  if (!data.url) {
    return ctx.respond('Missing required parameter: url', { code: 400 });
  }
  if (!Object.keys(sent).length) {
    return ctx.respond(`Nothing to change: send ${EDITABLE.slice(0, -1).join(', ')} or ${EDITABLE.at(-1)}`, { code: 400 });
  }
  if (sent.title?.trim() === '') {
    return ctx.respond('A post needs a title', { code: 400 });
  }
  if (sent.description?.trim() === '') {
    return ctx.respond('A post needs a description', { code: 400 });
  }

  ctx.log('main(): Editing post...', data.url);

  // Fetch the stored post over the read route
  const post = await fetchPost(ctx, data.url, data.target).catch(e => e);
  if (post instanceof Error) {
    return ctx.respond(post.message, { code: post.status || 404 });
  }

  const { path, sha } = post;
  const id = folderIdOf(post.id);
  const headerImageURL = isPictureOf(post, sent.headerImageURL, data.url) ? null : sent.headerImageURL;
  const text = sent.body ? cleanBody(sent.body, sent.title) : '';

  // One that the old text shows from another site too is no new picture
  if (!id && (headerImageURL || picturesElsewhere(text).some(({ src }) => !post.body.includes(src)))) {
    return ctx.respond('This post has no post.id, so its pictures have no folder: add one to its front matter', { code: 400 });
  }

  // Download the new pictures. The text shows its own from the post's folder then
  const pictures = id
    ? await storePictures(ctx, {
      body: text,
      header: headerImageURL ? { src: headerImageURL, alt: postNameOf(path).slug } : null,
      folder: picturesFolder(target, id),
      isNew: false,
    }).catch(e => e)
    : { files: [], body: text, header: null };
  if (pictures instanceof Error) {
    return ctx.respond(pictures.message, { code: 400 });
  }

  const before = fileText(post.frontmatter, post.body);
  const after = fileText(editFrontMatter(post.frontmatter, {
    ...lodash.pick(sent, ['title', 'description', 'tags', 'categories']),
    ...('author' in sent && { author: sent.author || null }),
    ...(pictures.header && { image: `${postPictureFolder(id)}${pictures.header}` }),
  }), sent.body ? pictures.body : post.body);

  // The post comes last, so its pictures are there before it is
  const written = await files.write([
    ...pictures.files,
    { path, bytes: Buffer.from(after), sha },
  ], `📦 admin/posts:edit ${path}`, { pick: picturesGone(ctx, { path, id, target, before, after }) }).catch(e => e);
  if (written instanceof Error) {
    return ctx.respond(written.message, { code: failureCode(written) });
  }

  // Content-publish implies deploy (deploy: false opts out)
  const published = await files.publish(data);

  // Track analytics
  analytics.event('admin/posts', { action: 'edit' });

  // What was not sent is not in the answer, where an empty one would read as emptied. Never
  // printed: it holds the whole post
  return ctx.respond({
    ...lodash.omit(data, EDITABLE),
    ...sent,
    ...(sent.body && { body: pictures.body }),
    path,
    ...written,
    ...published,
  }, { log: false });
};

// Helper: What a request changes. An empty text or header picture is none to put in the old one's place
function changesIn(fields) {
  const isNothing = (value, name) => ['body', 'headerImageURL'].includes(name) && !value.trim();

  return lodash.omitBy(lodash.pick(fields, EDITABLE), isNothing);
}

// Helper: Whether an address is the post's own header picture, whole as the read answers it or from
// the website's root. It is a field with the value it has then, and no picture to download
function isPictureOf(post, address, url) {
  return Boolean(address && post.headerImageURL)
    && URL.canParse(address, url)
    && new URL(address, url).href === post.headerImageURL;
}

// Helper: A post's file
function fileText(frontmatter, body) {
  return `---\n${frontmatter}\n---\n\n${body}`;
}

// Helper: What goes from each branch, or from this computer: a picture the old text shows and the
// new one does not, unless another post needs it. A post with no id has no folder of its own
function picturesGone(ctx, { path, id, target, before, after }) {
  const claims = new Map();

  return async (place) => {
    const inFolder = id ? await wholeFolder(place, picturesFolder(target, id)) : [];
    const [old, shown] = [before, after].map((text) => picturesShownBy({ path, text, files: inFolder, target }));
    const pictures = lodash.difference(old, shown);

    // Only a picture that goes costs the read of the other posts
    const posts = pictures.length ? await wholeFolder(place, postsFolder(target)) : [];

    return unneededPictures(ctx, place, { path, id, target, posts, claims, pictures, byName: true });
  };
}

// Helper: Fetch existing post
async function fetchPost(ctx, url, target) {
  const omega = ctx.omega;

  const result = await fetch(`${omega.getApiUrl()}/omega/content/posts`, {
    method: 'get',
    response: 'json',
    timeout: 190000,
    tries: 1,
    query: {
      url: url,
      // The read route looks inside THIS target's folder
      target: target,
    },
  });

  return result;
}
