/**
 * Custom-server mode (projectType `custom`): the framework's and the
 * consumer's routes on one express app listening on PORT, for a container host.
 * Every route runs the same request pipeline the deployed `omega_api` does.
 */
const path = require('path');
const { globSync } = require('glob');
const express = require('express');
const bodyParser = require('body-parser');
const Context = require('./context.js');
const pipeline = require('./pipeline.js');
const { instanceEnv } = require('./libraries/env.js');
const { FRAMEWORK_ROUTES_DIR, FRAMEWORK_SCHEMAS_DIR, isRouteFile, companyRouteOf, isBrandRoute } = require('./framework-dirs.js');

/**
 * Build the app, register every route, and listen.
 * @param {object} omega - the Omega instance (sets `omega.server` once listening, emits 'online').
 * @param {object} options - the initialize() options (routes, schemas, express.bodyParser).
 */
function start(omega, options) {
  // Setup express
  const app = express({
    logger: true,
  });

  // Setup body parser with configurable limits
  app.use(bodyParser.json(options.express.bodyParser.json));
  app.use(bodyParser.urlencoded(options.express.bodyParser.urlencoded));

  // Handle errors with custom error handler
  app.use((err, req, res, next) => {
    // A new ctx, because the pipeline has not run yet
    const ctx = new Context(omega, { req, res });

    // Handle PayloadTooLargeError from body-parser
    if (err.type === 'entity.too.large') {
      return ctx.respond('Request payload too large.', { code: 413 });
    }

    // Catch-all for other body-parser and middleware errors
    if (err) {
      // @TODO: REMOVE THIS LOG ONCE WE'RE CONFIDENT IT'S WORKING AS INTENDED
      console.log('@TODO: Custom Error Handler:', err);

      return ctx.respond(err.message || 'Bad request', { code: err.status || err.code || err.statusCode || 400 });
    }

    // If no error, continue
    next(err);
  });

  // The consumer's own trees, the pipeline's defaults (`<cwd>/routes`, `<cwd>/schemas`)
  const customRoutesPath = path.normalize(`${omega.cwd}/routes`);
  const customSchemasPath = path.normalize(`${omega.cwd}/schemas`);

  // The route table, in the URL shape Firebase mode serves: the framework's routes mount
  // under `/omega/`, the company's under `/omega/company/` and a brand's own at their own
  // path, so no route ever shadows one of another tree.
  const routes = [];

  // Where one route file answers. The company's files stand in the brand's own tree, so one
  // folder there can be the company's route, the brand's, or both.
  function _mountPaths(routeName, isFramework) {
    // The framework's root route is `/omega`; a consumer's is `/`
    if (isFramework) {
      return [`/omega${routeName ? `/${routeName}` : ''}`];
    }

    const companyRoute = companyRouteOf(`company/${routeName}`, omega.cwd);

    return [
      ...(!companyRoute || isBrandRoute(companyRoute, omega.cwd) ? [`/${routeName}`] : []),
      ...(companyRoute ? [`/omega/company/${companyRoute}`] : []),
    ];
  }

  function _push(dir, isFramework) {
    // Get all files (index.js and method-specific files like get.js, post.js)
    globSync('**/*.js', { cwd: dir })
    .forEach((file) => {
      // A helper of the route answers nothing
      if (!isRouteFile(path.basename(file))) {
        return;
      }

      const fileName = path.basename(file, '.js');
      const dirName = path.dirname(file);

      // routes/test/index.js -> test, every method; routes/restart/post.js -> restart, POST only
      const method = fileName === 'index' ? 'all' : fileName;
      // routes/index.js -> '' (the root path)
      const routeName = dirName === '.' ? '' : dirName;

      _mountPaths(routeName, isFramework).forEach((mountPath) => {
        routes.push({
          name: routeName,
          method: method,
          mountPath: mountPath,
          path: path.resolve(dir, file),
          isFramework: isFramework,
        });
      });
    });
  }

  _push(path.normalize(FRAMEWORK_ROUTES_DIR), true);
  _push(customRoutesPath, false);

  routes.forEach((file) => {
    omega.logger.log(`Initializing route: ${file.method.toUpperCase()} ${file.mountPath} @ ${file.path}`);

    // Register the route with the appropriate HTTP method
    app[file.method](file.mountPath, async (req, res) => {
      return pipeline.cors(req, res, async () => {
        const runOptions = {
          routesDir: file.isFramework ? path.normalize(FRAMEWORK_ROUTES_DIR) : customRoutesPath,
          schemasDir: file.isFramework ? path.normalize(FRAMEWORK_SCHEMAS_DIR) : customSchemasPath,
        };

        // The root route (empty name) has no schema
        if (file.name) {
          runOptions.schema = file.name;
        } else {
          runOptions.validate = false;
        }

        pipeline.run(omega, file.name, req, res, runOptions);
      });
    });
  });

  // Run the server!
  const server = app.listen({ port: instanceEnv(omega).PORT || 3000, host: '0.0.0.0' }, (error) => {
    if (error) {
      omega.logger.error(error);
      process.exit(1);
    }

    omega.server = { app, server };

    omega.emit('online', new Event('online'), server, app);
  });
}

module.exports = { start };
