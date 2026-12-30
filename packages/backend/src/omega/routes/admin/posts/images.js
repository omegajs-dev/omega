/**
 * What POST and PUT /admin/posts do around a picture's download: the address that asks a
 * known CDN for the size omega keeps, and the readable error of one that failed.
 */
const { MAX_SIDE, QUALITY } = require('@omega.js/devkit/shrink-photo');

// Apply CDN-side resize params so the server delivers a pre-scaled image.
// Unsplash (images.unsplash.com) supports Imgix-style params: w, q, fm.
// Other CDNs can be added here as needed.
function applyImageCDNParams(src) {
  try {
    const url = new URL(src);

    if (url.hostname === 'images.unsplash.com') {
      if (!url.searchParams.has('w')) {
        url.searchParams.set('w', String(MAX_SIDE));
      }
      if (!url.searchParams.has('q')) {
        url.searchParams.set('q', String(QUALITY));
      }
    }

    if (url.hostname === 'images.pexels.com') {
      if (!url.searchParams.has('w')) {
        url.searchParams.set('w', String(MAX_SIDE));
      }
      if (!url.searchParams.has('auto')) {
        url.searchParams.set('auto', 'compress');
      }
    }

    return url.toString();
  } catch (e) {
    return src;
  }
}

// Helper: Build a readable message for a failed image download. Fetch errors
// can carry raw HTML bodies as the message (CDN 404 pages): strip tags and
// truncate so callers surface "Could not download image (<url>): 404" instead
// of markup that downstream HTML rendering swallows.
function formatImageDownloadError(src, e) {
  const reason = (e && typeof e.message === 'string' ? e.message : `${e}`)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const truncated = reason.length > 200 ? `${reason.slice(0, 197)}...` : reason;

  return `Could not download image (${src}): ${truncated || 'unknown error'}`;
}

module.exports = { applyImageCDNParams, formatImageDownloadError };
