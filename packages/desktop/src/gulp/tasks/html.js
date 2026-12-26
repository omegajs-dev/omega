// html: each src/views/<name>/index.html is the BODY of the page template,
// rendered to dist/views/<name>/index.html. The body is templated FIRST, then
// injected into the template's `{{ content }}` slot.
//
// The page template is FRAMEWORK-INTERNAL, never the consumer's: the titlebar and
// the css/js wiring must be the same in every view. page.name is the view's
// folder, the name the `bundle` task gives that view's js and css.

const build = require('../../build.js');
const logger = build.logger('html');
const path = require('path');
const jetpack = require('fs-jetpack');

const projectRoot = build.getRootPath('project');
const packageRoot = build.getRootPath('main');
const outputRoot  = require('../../utils/dist-root.js')(projectRoot);

// We require the templating lib directly (rather than going through the omega instance)
// because gulp tasks run pre-Electron, with only the build module available.
const templating = require('../../lib/templating.js');
const { unresolvedTokens, unresolvedTokensError } = require('@omega.js/devkit/tokens');
const { shownFile } = require('@omega.js/devkit/typed-path');

module.exports = function htmlTask(done) {
  const viewsDir = path.join(projectRoot, 'src', 'views');

  if (!jetpack.exists(viewsDir)) {
    logger.warn(`No views dir at ${viewsDir} — skipping.`);
    return done();
  }

  const files = jetpack.find(viewsDir, { matching: '**/*.html', recursive: true });
  if (files.length === 0) {
    logger.warn('No HTML files found.');
    return done();
  }

  // framework-internal page template — single source of truth. Lives at
  // <em>/dist/config/page-template.html (copied from src/config/page-template.html
  // by prepare-package). Consumers do not override it.
  const templatePath = path.join(packageRoot, 'dist', 'config', 'page-template.html');

  if (!jetpack.exists(templatePath)) {
    logger.warn(`No @omega.js/desktop page template at ${templatePath}. Falling back to raw view copy.`);
    files.forEach((src) => {
      const rel = path.relative(viewsDir, src);
      const dest = path.join(outputRoot, 'views', rel);
      jetpack.copy(src, dest, { overwrite: true });
      logger.log(`emitted ${shownFile(dest)} (raw)`);
    });
    return done();
  }

  const pageTemplateContent = jetpack.read(templatePath);
  const cacheBust = String(Date.now());

  // Two-pass render: first the body (so it can use {{ brand.name }} etc.), then the outer page.
  const renderPage = (pageName, body) => {
    const innerVars = templating.buildPageVars(pageName, { cacheBust }, build);
    const renderedBody = templating.render(body, innerVars);
    const outerVars = templating.buildPageVars(pageName, { cacheBust, content: renderedBody }, build);
    return templating.render(pageTemplateContent, outerVars);
  };

  const emit = (rel, pageName, page) => {
    const dest = path.join(outputRoot, 'views', rel);
    jetpack.write(dest, page);
    logger.log(`emitted ${shownFile(dest)} (page=${pageName})`);
  };

  for (const src of files) {
    const rel = path.relative(viewsDir, src);
    // Page name = directory under views/, OR the file basename if at views/ root.
    // src/views/main/index.html       -> 'main'
    // src/views/main.html             -> 'main'
    // src/views/blog/post.html        -> 'blog/post'
    let pageName;
    const dir = path.dirname(rel);
    const base = path.basename(src, '.html');
    if (dir === '.' || dir === '') {
      pageName = base;
    } else if (base === 'index') {
      pageName = dir.replace(/\\/g, '/');
    } else {
      pageName = `${dir.replace(/\\/g, '/')}/${base}`;
    }

    const final = renderPage(pageName, jetpack.read(src));

    // A token nothing resolves would ship literally in the page
    const leftover = unresolvedTokens(final);
    if (leftover.length > 0) {
      return done(unresolvedTokensError(shownFile(src).replace(/\\/g, '/'), leftover));
    }

    emit(rel, pageName, final);
  }

  // The DEV panel's page, in a development build alone. Its body is empty: the bundle of
  // that name draws all of it.
  if (build.isDevelopment()) {
    emit(path.join('dev-palette', 'index.html'), 'dev-palette', renderPage('dev-palette', ''));
  }

  done();
};
