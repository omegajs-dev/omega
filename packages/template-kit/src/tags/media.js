/**
 * media.js — the media omega_ tags (logo, image, video).
 *
 * Ported from jekyll-uj-powertools lib/tags/{logo,image,video}.rb. Logo SVG
 * loading is directory-injectable via the adapter options (`options.logos.dir`)
 * — no hardcoded node_modules path like the Ruby had.
 *
 * ICONS are not a tag:
 * authoring is native Font Awesome markup (`<i class="fa-solid fa-rocket">`),
 * which @omega.js/web inlines at build and upgrades at runtime — one system,
 * nothing to learn, and it works for markup JS creates.
 */

// Libraries
const fs = require('fs');
const path = require('path');
const { escapeRegex } = require('@omega.js/devkit/escape-regex');
const { hasSizes } = require('@omega.js/devkit/post-picture');
const { resolveInput, parseArguments, parseOptions, stripQuotes } = require('../variable-resolver.js');

// Constants (verbatim from the Ruby port)
const DEFAULT_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640"><!--!Font Awesome Free v7.0.0 by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license/free Copyright 2025 Fonticons, Inc.--><path d="M320 64C334.7 64 348.2 72.1 355.2 85L571.2 485C577.9 497.4 577.6 512.4 570.4 524.5C563.2 536.6 550.1 544 536 544L104 544C89.9 544 76.9 536.6 69.6 524.5C62.3 512.4 62.1 497.4 68.8 485L284.8 85C291.8 72.1 305.3 64 320 64zM320 232C306.7 232 296 242.7 296 256L296 368C296 381.3 306.7 392 320 392C333.3 392 344 381.3 344 368L344 256C344 242.7 333.3 232 320 232zM346.7 448C347.3 438.1 342.4 428.7 333.9 423.5C325.4 418.4 314.7 418.4 306.2 423.5C297.7 428.7 292.8 438.1 293.4 448C292.8 457.9 297.7 467.3 306.2 472.5C314.7 477.6 325.4 477.6 333.9 472.5C342.4 467.3 347.3 457.9 346.7 448z"/></svg>';
const IMAGE_PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

// Caches (module-level like the Ruby class variables)
const logoCache = new Map();
const warnedLogos = new Set(); // names already warned about (warn-once)
let logoInstanceCounter = 0;

/**
 * Resolve a tag argument that may be a variable but should fall back to the
 * literal when it resolves to a non-string (Ruby's icon/logo/language pattern).
 */
function resolveNameArg(ctx, arg) {
  if (!arg) return null;
  const resolved = resolveInput(ctx.lookup, arg, true);
  return typeof resolved === 'string' ? stripQuotes(resolved) : stripQuotes(arg);
}

// Attribute-position escaping for caller-supplied strings — frontmatter can
// legitimately carry quotes (e.g. a post title used as the default alt), and
// an unescaped quote breaks out of the attribute.
function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * A caller's address as a page writes it: a list of sizes ends at a space, so
 * white space is written as `%20`. Nothing else is coded, since markdown has
 * coded its address already.
 * @param {string} address
 * @returns {string}
 */
function codeSpaces(address) {
  return String(address).trim().replace(/\s/g, '%20');
}

function readFileIfExists(filePath) {
  if (!filePath) return null;
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

// {% omega_logo name %} / {% omega_logo name, type, color %} — inline SVG with
// instance-unique ID prefixing so repeated logos don't collide
const omegaLogo = {
  block: false,
  render(ctx, markup) {
    const parts = parseArguments(markup);
    const logoName = resolveNameArg(ctx, parts[0]);
    if (!logoName) return '';

    const type = resolveNameArg(ctx, parts[1]) || 'brandmarks';
    const color = resolveNameArg(ctx, parts[2]) || 'original';

    const rawSvg = loadLogo(ctx, logoName, type, color);
    if (!rawSvg) return '';

    logoInstanceCounter++;
    return prefixSvgIds(rawSvg, `${logoName}-${logoInstanceCounter}`);
  },
};

function loadLogo(ctx, logoName, type, color) {
  const logos = (ctx.options && ctx.options.logos) || {};
  const cacheKey = `${logos.dir || ''}|${type}/${color}/${logoName}`;

  if (logoCache.has(cacheKey)) return logoCache.get(cacheKey);

  let svg = logos.dir && readFileIfExists(path.join(logos.dir, type, color, `${logoName}.svg`));
  if (!svg) {
    if (!warnedLogos.has(logoName)) {
      warnedLogos.add(logoName);
      console.warn(`[@omega.js/template-kit:media] omega_logo: no SVG found for "${type}/${color}/${logoName}" — rendering the default icon`);
    }
    svg = tagMissing(DEFAULT_ICON, `logo:${logoName}`);
  }

  logoCache.set(cacheKey, svg);
  return svg;
}

/**
 * Stamp the failed slug onto the fallback SVG so the browser can see it: the
 * dev-only icon audit (web core/js/core/dev-icon-audit.js) scans
 * [data-omega-icon-missing] and console.errors every miss.
 * @param {string} svg
 * @param {string} name
 * @returns {string}
 */
function tagMissing(svg, name) {
  const safe = String(name || 'unknown').replace(/["<>&]/g, '');
  return svg.replace('<svg ', `<svg data-omega-icon-missing="${safe}" `);
}

/**
 * Prefix all IDs in an SVG (and their url()/href references) to prevent
 * conflicts when multiple SVGs are inlined on the same page.
 */
function prefixSvgIds(svgContent, prefix) {
  const ids = [...new Set([...svgContent.matchAll(/\bid=["']([^"']+)["']/g)].map((m) => m[1]))];
  if (!ids.length) return svgContent;

  let result = svgContent;
  for (const id of ids) {
    const newId = `${prefix}-${id}`;
    const escaped = escapeRegex(id);

    result = result
      .replace(new RegExp(`\\bid=(["'])${escaped}\\1`, 'g'), `id="${newId}"`)
      .replace(new RegExp(`url\\(\\s*#${escaped}\\s*\\)`, 'g'), `url(#${newId})`)
      .replace(new RegExp(`url\\(\\s*["']#${escaped}["']\\s*\\)`, 'g'), `url(#${newId})`)
      .replace(new RegExp(`xlink:href=["']#${escaped}["']`, 'g'), `xlink:href="#${newId}"`)
      .replace(new RegExp(`x:href=["']#${escaped}["']`, 'g'), `href="#${newId}"`)
      .replace(new RegExp(`\\bhref=["']#${escaped}["']`, 'g'), `href="#${newId}"`);
  }
  return result;
}

// A picture's address in two parts: up to its ending, and the ending with what follows it
const PICTURE_ADDRESS = /^([^?#]*)(\.[^./?#]+(?:[?#].*)?)$/;

/**
 * Build the image HTML for a source + options: the one image markup, shared by
 * omega_image, the member/post image-tag properties and @omega.js/web's markdown
 * image renderer. A picture the build makes sizes of names each of them, and any
 * other the one address it has.
 * @param {string} src
 * @param {object} options - alt/title/class/style/width/height/max_width/webp/loading
 * @param {function(string): boolean} [sized] - does this site's build make sizes of the picture at this address?
 * @returns {string}
 */
function buildImageHtml(src, options = {}, sized = hasSizes) {
  const address = codeSpaces(src);
  if (!sized(address)) return buildPlainImage(address, options);

  // The source is caller-supplied like the options: escaped once here, and every
  // interpolation below is attribute-position
  const [, name, ending] = PICTURE_ADDRESS.exec(address);
  const srcPath = escapeAttr(name);
  const extension = escapeAttr(ending);
  src = `${srcPath}${extension}`;
  const maxWidthRaw = options.max_width || false;
  const maxWidth = maxWidthRaw ? String(maxWidthRaw) : false;

  let html = '<picture>\n';
  if (options.webp !== 'false' && options.webp !== false) {
    html += buildWebpSources(srcPath, maxWidth);
  }
  html += buildOriginalSources(srcPath, extension, maxWidth, src);

  const alt = escapeAttr(options.alt || '');
  const title = escapeAttr(options.title || '');
  const cssClass = escapeAttr(options.class || '');
  const style = escapeAttr(options.style || '');
  const width = escapeAttr(options.width || '');
  const height = escapeAttr(options.height || '');

  html += '<img\n';
  html += `src="${IMAGE_PLACEHOLDER}"\n`;
  html += `data-lazy="@src ${src}"\n`;
  if (cssClass) html += `class="${cssClass}"\n`;
  html += `alt="${alt}"\n`;
  if (title) html += `title="${title}"\n`;
  if (style) html += `style="${style}"\n`;
  if (width) html += `width="${width}"\n`;
  if (height) html += `height="${height}"\n`;
  html += '>\n';
  html += '</picture>';

  return html;
}

function buildWebpSources(srcPath, maxWidth) {
  switch (maxWidth) {
    case '320':
      return `<source data-lazy="@srcset ${srcPath}-320px.webp" type="image/webp">\n`;
    case '640':
      return `<source data-lazy="@srcset ${srcPath}-320px.webp" media="(max-width: 320px)" type="image/webp">\n`
        + `<source data-lazy="@srcset ${srcPath}-640px.webp" type="image/webp">\n`;
    case '1024':
      return `<source data-lazy="@srcset ${srcPath}-320px.webp" media="(max-width: 320px)" type="image/webp">\n`
        + `<source data-lazy="@srcset ${srcPath}-640px.webp" media="(max-width: 640px)" type="image/webp">\n`
        + `<source data-lazy="@srcset ${srcPath}-1024px.webp" type="image/webp">\n`;
    default:
      return `<source data-lazy="@srcset ${srcPath}-320px.webp" media="(max-width: 320px)" type="image/webp">\n`
        + `<source data-lazy="@srcset ${srcPath}-640px.webp" media="(max-width: 640px)" type="image/webp">\n`
        + `<source data-lazy="@srcset ${srcPath}-1024px.webp" media="(max-width: 1024px)" type="image/webp">\n`
        + `<source data-lazy="@srcset ${srcPath}.webp" type="image/webp">\n`;
  }
}

function buildOriginalSources(srcPath, extension, maxWidth, src) {
  switch (maxWidth) {
    case '320':
      return `<source data-lazy="@srcset ${srcPath}-320px${extension}">\n`;
    case '640':
      return `<source data-lazy="@srcset ${srcPath}-320px${extension}" media="(max-width: 320px)">\n`
        + `<source data-lazy="@srcset ${srcPath}-640px${extension}">\n`;
    case '1024':
      return `<source data-lazy="@srcset ${srcPath}-320px${extension}" media="(max-width: 320px)">\n`
        + `<source data-lazy="@srcset ${srcPath}-640px${extension}" media="(max-width: 640px)">\n`
        + `<source data-lazy="@srcset ${srcPath}-1024px${extension}">\n`;
    default:
      return `<source data-lazy="@srcset ${srcPath}-320px${extension}" media="(max-width: 320px)">\n`
        + `<source data-lazy="@srcset ${srcPath}-640px${extension}" media="(max-width: 640px)">\n`
        + `<source data-lazy="@srcset ${srcPath}-1024px${extension}" media="(max-width: 1024px)">\n`
        + `<source data-lazy="@srcset ${src}" media="(min-width: 1025px)">\n`;
  }
}

// The late picture with one address: one on another site, or one the build makes no sizes of
function buildPlainImage(src, options) {
  src = escapeAttr(src);
  const alt = escapeAttr(options.alt || '');
  const title = escapeAttr(options.title || '');
  const cssClass = escapeAttr(options.class || '');
  const style = escapeAttr(options.style || '');
  const width = escapeAttr(options.width || '');
  const height = escapeAttr(options.height || '');
  const loading = escapeAttr(options.loading || 'lazy');

  let html = '<img';
  html += ` src="${IMAGE_PLACEHOLDER}"`;
  html += ` data-lazy="@src ${src}"`;
  if (cssClass) html += ` class="${cssClass}"`;
  html += ` alt="${alt}"`;
  if (title) html += ` title="${title}"`;
  html += ` loading="${loading}"`;
  if (style) html += ` style="${style}"`;
  if (width) html += ` width="${width}"`;
  if (height) html += ` height="${height}"`;
  html += '>';

  return html;
}

// {% omega_image "/path.png", alt="...", max_width="640" %}
const omegaImage = {
  block: false,
  render(ctx, markup) {
    const args = parseArguments(markup);
    const src = resolveInput(ctx.lookup, args[0], true);
    if (!src) return '';

    const options = parseOptions(args.slice(1), ctx.lookup);
    return buildImageHtml(src, options, ctx.site.hasSizes);
  },
};

// {% omega_video "/path.mp4", autoplay="true", ... %}
const omegaVideo = {
  block: false,
  render(ctx, markup) {
    const args = parseArguments(markup);
    const src = resolveInput(ctx.lookup, args[0], true);
    if (!src) return '';

    const options = parseOptions(args.slice(1), ctx.lookup);
    return buildVideoHtml(src, options);
  },
};

/**
 * Build the video HTML for a source + options. The build makes no sizes of a
 * video, so it has its one address, on this site as on another.
 * @param {string} src
 * @param {object} options - class/style/width/height/autoplay/loop/muted/controls/playsinline/preload/poster
 * @returns {string}
 */
function buildVideoHtml(src, options) {
  const address = codeSpaces(src);
  const mime = getVideoMimeType(path.extname(address));

  return '<div class="lazy-loading" data-lazy-load-container>'
    + `<video${videoAttributes(options)}>`
    + `<source data-lazy="@src ${escapeAttr(address)}" type="video/${mime}">`
    + 'Your browser does not support the video tag.'
    + '</video>'
    + '</div>';
}

function videoAttributes(options) {
  const attr = (text) => ` ${text}`;
  const flagOn = (value) => value && value !== '' && value !== 'false';

  let html = '';
  if (options.class) html += attr(`class="${escapeAttr(options.class)}"`);
  if (options.style) html += attr(`style="${escapeAttr(options.style)}"`);
  if (options.width) html += attr(`width="${escapeAttr(options.width)}"`);
  if (options.height) html += attr(`height="${escapeAttr(options.height)}"`);
  if (flagOn(options.autoplay)) html += attr('autoplay');
  if (flagOn(options.loop)) html += attr('loop');
  if (flagOn(options.muted)) html += attr('muted');
  // controls defaults ON; bare `controls=false` now resolves to boolean false
  if (options.controls !== 'false' && options.controls !== false) html += attr('controls');
  if (flagOn(options.playsinline)) html += attr('playsinline');
  html += attr(`preload="${escapeAttr(options.preload || 'metadata')}"`);
  if (options.poster) html += attr(`poster="${escapeAttr(codeSpaces(options.poster))}"`);

  return html;
}

function getVideoMimeType(extension) {
  switch (String(extension).toLowerCase()) {
    case '.mp4': return 'mp4';
    case '.webm': return 'webm';
    case '.ogg':
    case '.ogv': return 'ogg';
    case '.mov': return 'quicktime';
    case '.avi': return 'x-msvideo';
    default: return 'mp4';
  }
}

module.exports = {
  omegaLogo,
  omegaImage,
  omegaVideo,
  buildImageHtml,
  codeSpaces,
  DEFAULT_ICON,
  IMAGE_PLACEHOLDER,
};
