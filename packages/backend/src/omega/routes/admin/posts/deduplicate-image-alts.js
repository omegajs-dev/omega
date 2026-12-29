const { slugify } = require('@omega.js/client/modules/slugify.js');

/**
 * Give each picture of a new post words that make a file name of its own.
 *
 * The admin/posts route names an image file after its alt-text, so two different images whose
 * words make one name ("A cat", "a cat!") would overwrite each other on upload. The later one
 * gets a ` (N)` suffix, and the header picture keeps its name. Repeated embeds of the same URL
 * are no collision and keep one file. Words that make no name at all are left alone.
 *
 * @param {Array<{src: string, alt: string, header?: boolean}>} images - MUTATED in place: `alt` is rewritten on a collision
 * @param {string} body - The markdown body
 * @returns {{images: Array, body: string}} The same images, and the body with each rewritten alt
 */
module.exports = function deduplicateImageAlts(images, body) {
  const seenAltByUrl = new Map();
  const taken = new Set(images.filter((image) => image.header).map((image) => slugify(image.alt)));
  let rewrittenBody = body;

  for (const image of images.filter((entry) => !entry.header)) {
    if (seenAltByUrl.has(image.src)) {
      // Same URL appeared earlier: reuse its (possibly already-suffixed) alt.
      // Repeated embeds of the same image should resolve to the same upload.
      image.alt = seenAltByUrl.get(image.src);
      continue;
    }

    const { alt } = image;

    for (let count = 2; taken.has(slugify(image.alt)); count += 1) {
      image.alt = `${alt} (${count})`;
    }

    if (image.alt !== alt) {
      rewrittenBody = rewrittenBody.split(`![${alt}](${image.src})`).join(`![${image.alt}](${image.src})`);
    }

    if (slugify(image.alt)) {
      taken.add(slugify(image.alt));
    }

    seenAltByUrl.set(image.src, image.alt);
  }

  return { images, body: rewrittenBody };
};
