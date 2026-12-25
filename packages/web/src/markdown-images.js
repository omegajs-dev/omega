/**
 * markdown-images.js: `![alt](src)` in a markdown body renders through the SAME
 * builder the omega_image tag uses (template-kit's buildImageHtml), never a
 * parallel hand-built <img>. One renderer rule on markdown-it's image TOKEN also
 * covers the linked form `[![alt](src)](href)`.
 *
 * `@post/<file>` resolves against the rendering post's image directory
 * (/assets/images/blog/post-<post.id>/<file>). OFF a post it FAILS the build,
 * because a warning would ship a literal `@post/…` src to production.
 */
const markdownIt = require('markdown-it');
const { buildImageHtml } = require('@omega.js/template-kit/tags/media');
const { postPictureFolder } = require('@omega.js/devkit/post-picture');

const POST_PREFIX = '@post/';

/**
 * A site's two markdown-it instances, made alike: Eleventy's own for `.md`
 * templates, and the one answered here for template-kit's `markdown` filter. BOTH
 * get the image renderer and the typographer, so markdown is the same markup
 * wherever it renders. The typographer is a hard default, no consumer knob
 * (docs/web/index.md).
 * @param {object} eleventyConfig
 * @param {object} options - as `applyMarkdownImages` takes them
 * @returns {object} the filter's markdown-it instance
 */
function registerMarkdown(eleventyConfig, options) {
  const md = markdownIt({ html: true, typographer: true });
  applyMarkdownImages(md, options);
  eleventyConfig.amendLibrary('md', (mdLib) => {
    mdLib.set({ typographer: true });
    applyMarkdownImages(mdLib, options);
  });

  return md;
}

/**
 * Install the optimized-image renderer on a markdown-it instance. Idempotent:
 * the rule is REPLACED, never wrapped (Eleventy re-runs library amendments
 * whenever it re-initializes an engine).
 * @param {object} md - a markdown-it instance
 * @param {object} [options] - `hasSizes`, the site's answer on sizes, as the tags get it
 */
function applyMarkdownImages(md, { hasSizes } = {}) {
  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = resolveSource(token.attrGet('src') || '', env);
    if (!src) return '';

    const imageOptions = {
      // Alt is the token's inline children (markdown-it's own default rule
      // renders them the same way), title the optional ![](src "title") arg.
      alt: self.renderInlineAsText(token.children || [], options, env),
      title: token.attrGet('title') || '',
    };

    return buildImageHtml(src, imageOptions, hasSizes);
  };
}

/**
 * Expand the `@post/` shorthand against the rendering document.
 * @param {string} src - the authored markdown src
 * @param {object} env - markdown-it env (Eleventy passes the page's data)
 * @returns {string} the resolved src
 */
function resolveSource(src, env) {
  if (!src.startsWith(POST_PREFIX)) return src;

  const postId = env && env.post && env.post.id;
  if (!postId) {
    throw new Error(
      `[@omega.js/web:markdown-images] ${inputPathOf(env)}: "${src}" uses the @post/ shorthand, `
      + 'but this document is not a post (no post.id in its frontmatter). '
      + '@post/ only resolves inside a _posts entry — write an absolute /assets/... path here.',
    );
  }

  return `${postPictureFolder(postId)}${src.slice(POST_PREFIX.length)}`;
}

function inputPathOf(env) {
  return (env && env.page && env.page.inputPath) || 'unknown markdown file';
}

module.exports = { registerMarkdown, applyMarkdownImages };
