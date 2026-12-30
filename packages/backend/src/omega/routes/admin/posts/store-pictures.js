/**
 * The pictures POST and PUT /admin/posts store: each one on another site is downloaded, made a
 * JPEG no larger than the website needs, and named for the post's own folder. Nothing is
 * written here: the files go with the post, in one commit.
 */
const path = require('node:path');
const { createHash } = require('node:crypto');
const jetpack = require('fs-jetpack');
const lodash = require('lodash');
const fetch = require('wonderful-fetch');

const { shrinkPhoto } = require('@omega.js/devkit/shrink-photo');
const deduplicateImageAlts = require('./deduplicate-image-alts.js');
const { applyImageCDNParams, formatImageDownloadError } = require('./images.js');

const IMAGE_REGEX = /!\[(.*?)\]\((.*?)\)/g;

// Non-JPG raster sources are converted to JPEG at ingest rather than rejected:
// stock CDNs beyond Unsplash (Pexels, Pixabay) commonly serve png/webp.
// Anything not in this list (and not already .jpg) is still rejected.
const CONVERTIBLE_IMAGE_EXTS = ['.png', '.webp'];

/**
 * The pictures of a text that lie on another site. One the website has itself, such as
 * `@post/cat.jpg`, is none of them.
 *
 * @param {string} body - The markdown.
 * @returns {Array<{ src: string, alt: string }>} Each address once.
 */
function picturesElsewhere(body) {
  const pictures = [...body.matchAll(IMAGE_REGEX)]
    .map(([, alt, src]) => ({ src, alt }))
    .filter(({ src }) => /^https?:\/\//i.test(src));

  return lodash.uniqBy(pictures, 'src');
}

/**
 * Download the pictures of a post. One in the text that cannot be had stays at its address.
 *
 * @param {object} ctx - The request's context.
 * @param {object} post - `body`, the text, and `isNew`, whether the post is a new one.
 * @param {{ src: string, alt: string }|null} post.header - The header picture, `alt` the words its file is named by. Null for none, which a new post never has.
 * @param {string} post.folder - The post's picture folder, from the root of the repo.
 * @returns {Promise<{ files: Array<{ path: string, filename: string, bytes: Buffer }>, body: string, header: string|null }>} The files, the text with its new addresses, and the header's file name.
 * @throws {Error} When the header picture cannot be had.
 */
async function storePictures(ctx, { body, header, folder, isNew }) {
  const files = [];
  const inText = picturesElsewhere(body);
  let text = isNew ? deduplicateImageAlts([{ ...header, header: true }, ...inText], body).body : body;

  ctx.log('storePictures(): pictures', { header, inText });

  const store = async ({ src, alt }) => {
    const words = ctx.omega.utilities.slugify(alt);
    const { bytes, ext } = await downloadImage(ctx, src, words || 'picture');
    const filename = `${nameOf(words, bytes, { isNew })}${ext}`;
    const file = { path: `${folder}/${filename}`, filename, bytes };

    // One picture at two addresses is one file
    if (!files.some((entry) => entry.path === file.path)) files.push(file);

    return filename;
  };

  const headerName = header ? await store(header) : null;

  for (const picture of inText) {
    const filename = await store(picture).catch(e => e);

    if (filename instanceof Error) {
      ctx.warn('storePictures(): Skipping NON-HEADER image download due to error', filename);
      continue;
    }

    // A link to the same address goes on leading there: only a picture has the short form
    text = text.replace(IMAGE_REGEX, (whole, alt, src) => (src === picture.src ? `![${alt}](@post/${filename})` : whole));
  }

  return { files, body: text, header: headerName };
}

// Nobody has seen a new post's folder, so its words alone name a file: `a-cat`. A browser keeps a
// picture for a year under its name, so one of an edit ends in 8 signs of its own: `a-cat-3f2a9c1b`.
// Words with none of a to z and 0 to 9 leave the signs alone
function nameOf(words, bytes, { isNew }) {
  const signs = createHash('sha256').update(bytes).digest('hex').slice(0, 8);

  if (!words) return signs;

  return isNew ? words : `${words}-${signs}`;
}

// Helper: Download image, made light. Answers { bytes, ext }, always a .jpg
async function downloadImage(ctx, src, name) {
  // Request a server-side resize from supported CDNs so we never download
  // a massive original (e.g. 5184×3456 → ~71MB decoded). This keeps peak
  // memory well within the function's 512 MB, which other requests share.
  const url = applyImageCDNParams(src);

  ctx.log(`downloadImage(): src=${src}, url=${url}, name=${name}`);

  const download = await fetch(url, {
    method: 'get',
    download: `${ctx.tmpdir}/${name}`,
  }).catch(e => {
    throw new Error(formatImageDownloadError(src, e));
  });

  ctx.log('downloadImage(): Result', download.path);

  const ext = path.extname(download.path);
  const toJpeg = CONVERTIBLE_IMAGE_EXTS.includes(ext);

  if (ext !== '.jpg' && !toJpeg) {
    throw new Error(`Images must be .jpg, .png, or .webp (got ${ext}): ${src}`);
  }

  const { bytes, width, height, isShrunk } = await shrinkPhoto(jetpack.read(download.path, 'buffer'), { toJpeg });

  ctx.log(`downloadImage(): ${isShrunk ? 'Saved anew' : 'Kept as it is'} (${width}x${height}, ${bytes.length} bytes)`);

  return { bytes, ext: '.jpg' };
}

module.exports = { storePictures, picturesElsewhere };
