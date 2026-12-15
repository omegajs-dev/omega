/**
 * Deduplicate alt-text across DIFFERENT image URLs.
 *
 * The admin/post route names an image file after its alt-text, so two different
 * images sharing one alt would overwrite each other on upload. The later one gets a
 * ` (N)` suffix; repeated embeds of the same URL are no collision and keep one file.
 *
 * @param {Array<{src: string, alt: string, header?: boolean}>} images - MUTATED in place: `alt` is rewritten on a collision
 * @param {string} body - The markdown body
 * @returns {{images: Array, body: string}} The same images, and the body with each rewritten alt
 */
module.exports = function deduplicateImageAlts(images, body) {
  const seenAltByUrl = new Map();
  const altCountByAlt = new Map();
  let rewrittenBody = body;

  for (const image of images) {
    if (image.header) {
      continue;
    }

    const existingForUrl = seenAltByUrl.get(image.src);
    if (existingForUrl) {
      // Same URL appeared earlier — reuse its (possibly already-suffixed) alt.
      // Repeated embeds of the same image should resolve to the same upload.
      image.alt = existingForUrl;
      continue;
    }

    const count = (altCountByAlt.get(image.alt) || 0) + 1;
    altCountByAlt.set(image.alt, count);

    if (count > 1) {
      const newAlt = `${image.alt} (${count})`;
      rewrittenBody = rewrittenBody.split(`![${image.alt}](${image.src})`).join(`![${newAlt}](${image.src})`);
      image.alt = newAlt;
    }

    seenAltByUrl.set(image.src, image.alt);
  }

  return { images, body: rewrittenBody };
};
