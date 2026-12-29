/**
 * Test: the seven handler loaders read an ES module's default export, and
 * refuse a `module.exports` handler by name
 *
 * Routes, schemas, events, cron jobs, auth hooks, payment transitions and the
 * consumer `mcp.js` each load a file through the one loader. Per site, an ES
 * module handler runs with the payload that site hands it, and a CommonJS one
 * is refused naming its file; so too the admin hook route. It and the admin cron
 * route run a file inside their own folders alone. Every handler is a real file,
 * in scratch or the framework's own, run by the real loader at its call site.
 */
const fs = require('node:fs');
const path = require('node:path');
const pipeline = require('../../../dist/omega/pipeline.js');
const events = require('../../../dist/omega/events.js');
const { loadAndExecuteJobs } = require('../../../dist/omega/cron.js');
const Context = require('../../../dist/omega/context.js');
const { runAuthHook } = require('../../../dist/omega/events/auth/utils.js');
const transitions = require('../../../dist/omega/events/firestore/payments-webhooks/transitions/index.js');
const { loadConsumerTools } = require('../../../dist/mcp/utils.js');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { failLookups } = require('../../lib/_firestore-faults.js');
const { settle, serveOnce } = require('../../lib/_handler-cases.js');
const { recordingResponse } = require('../../lib/_route-harness.js');
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT, writeTree, escapeRegex, captureWrites } = require('@omega.js/backend/test');

const TRANSITIONS_DIR = path.dirname(require.resolve('../../../dist/omega/events/firestore/payments-webhooks/transitions/index.js'));
const CRON_ROUTE = require.resolve('../../../dist/omega/routes/admin/cron/run/post.js');
const HOOK_ROUTE = require.resolve('../../../dist/omega/routes/admin/hooks/run/post.js');

// The folder the admin cron route reads `<id>.js` under
const CRON_DIR = path.resolve(path.dirname(CRON_ROUTE), '../../../../events/cron');

// One of the framework's jobs there
const SWEEP_JOB = 'frequent/sweep-jobs';

// The one refusal every loader answers a CommonJS handler with
const refusal = (file) => `${file} must be an ES module with one default export (export default async (...) => {})`;

// A scratch tree of real handler files
const scratch = (files) => writeTree(files, 'omega-backend-handlers-');

// A fresh instance whose report() captures land in `reported`
function makeOmega(cwd) {
  const omega = bootOmega();

  omega.cwd = cwd || '/nonexistent-cwd';
  omega.handlers = {};
  omega.reported = [];
  omega.sentry = { captureException: (e) => omega.reported.push(e) };

  return omega;
}

// The handler that runs the pipeline's `thing` route, signed out
const thingRoute = (omega, options) => (req, res) => pipeline.run(omega, 'thing', req, res, { authenticate: false, ...options });

// An error's message and every cause under it, as one text
function errorText(error) {
  const lines = [];

  for (let e = error; e; e = e.cause) {
    lines.push(e.message);
  }

  return lines.join('\n');
}

// An admin route's payload, called directly on a real ctx; what it put on the wire lands in `sent`
function adminCall(omega, data) {
  const res = recordingResponse();
  const ctx = new Context(omega, { req: { method: 'POST', headers: {}, query: {}, body: {} }, res });

  return {
    sent: res.sent,
    payload: { ctx, omega, user: { authenticated: true, roles: { admin: true } }, data, analytics: ctx.analytics },
  };
}

// The route that answers with the payload the pipeline handed it
const ECHO_ROUTE = `export default async ({ ctx, omega, user, data, usage, analytics }) => ctx.respond({
  data,
  signedOut: !user.auth.uid,
  hasOmega: omega === ctx.omega,
  hasUsage: !!usage,
  hasAnalytics: !!analytics,
});
`;

describe('The handler loaders: an ES module runs, a module.exports handler is refused', () => {
  // --- Routes ---

  test('routes-an-es-module-route-runs-with-the-request-payload', async () => {
    const routesDir = scratch({ 'thing/get.js': ECHO_ROUTE });

    const answer = await serveOnce(thingRoute(makeOmega(), { routesDir, validate: false }), '/thing?n=7');

    assert.strictEqual(answer.status, 200, answer.text);
    assert.deepStrictEqual(JSON.parse(answer.text), { data: { n: '7' }, signedOut: true, hasOmega: true, hasUsage: true, hasAnalytics: true });
  });

  test('routes-a-module-exports-route-is-refused-by-name', async () => {
    const routesDir = scratch({ 'thing/get.js': "module.exports = async ({ ctx }) => ctx.respond({ ran: true });\n" });

    const answer = await serveOnce(thingRoute(makeOmega(), { routesDir, validate: false }), '/thing');

    assert.notStrictEqual(answer.status, 200, 'the route never answered');
    assert.ok(answer.text.includes(refusal(path.join(routesDir, 'thing', 'get.js'))), answer.text);
  });

  // --- Schemas ---

  test('schemas-an-es-module-schema-runs-with-the-request-parts', async () => {
    const routesDir = scratch({ 'thing/get.js': ECHO_ROUTE });
    const schemasDir = scratch({
      'thing/get.js': `export default (context) => ({
        n: { type: 'number', default: 0 },
        parts: { type: 'string', default: Object.keys(context).sort().join(',') },
      });
      `,
    });

    const answer = await serveOnce(thingRoute(makeOmega(), { routesDir, schemasDir }), '/thing?n=7');

    assert.strictEqual(answer.status, 200, answer.text);
    assert.deepStrictEqual(JSON.parse(answer.text).data, { n: 7, parts: 'body,geolocation,headers,method,path,query,user' });
  });

  test('schemas-a-module-exports-schema-is-refused-by-name', async () => {
    const routesDir = scratch({ 'thing/get.js': ECHO_ROUTE });
    const schemasDir = scratch({ 'thing/get.js': "module.exports = () => ({ n: { type: 'number', default: 0 } });\n" });

    const answer = await serveOnce(thingRoute(makeOmega(), { routesDir, schemasDir }), '/thing?n=7');

    assert.notStrictEqual(answer.status, 200, 'the route never answered');
    assert.ok(answer.text.includes(refusal(path.join(schemasDir, 'thing', 'get.js'))), answer.text);
  });

  // --- Events ---

  test('events-an-es-module-handler-runs-with-the-trigger-payload', async () => {
    const dir = scratch({
      'handler.js': `export default async ({ ctx, omega, user, context, change, snapshot }) => ({
        hasCtx: typeof ctx.log === 'function',
        hasOmega: omega === ctx.omega,
        user,
        eventId: context.eventId,
        change,
        snapshot,
      });
      `,
    });
    const payload = { user: { uid: 'uid_1' }, context: { eventId: 'evt_1' }, change: { before: 'a', after: 'b' }, snapshot: { id: 'doc_1' } };

    const outcome = await settle(events.run(makeOmega(), path.join(dir, 'handler.js'), payload));

    assert.deepStrictEqual(outcome.resolved, { hasCtx: true, hasOmega: true, user: { uid: 'uid_1' }, eventId: 'evt_1', change: { before: 'a', after: 'b' }, snapshot: { id: 'doc_1' } });
  });

  test('events-a-module-exports-handler-is-refused-by-name', async () => {
    const dir = scratch({ 'handler.js': "module.exports = async () => 'ran';\n" });
    const file = path.join(dir, 'handler.js');

    const outcome = await settle(events.run(makeOmega(), file, {}));

    assert.strictEqual(outcome.rejected instanceof Error, true, 'the trigger rejects');
    assert.ok(errorText(outcome.rejected).includes(refusal(file)), errorText(outcome.rejected));
  });

  // --- Cron jobs ---

  test('cron-an-es-module-job-runs-with-its-payload', async () => {
    const jobsDir = scratch({
      'job.js': `export default async ({ ctx, omega, context }) => {
        context.ran = { hasCtx: typeof ctx.log === 'function', hasOmega: omega === ctx.omega };
      };
      `,
    });
    const omega = makeOmega();
    const context = {};

    await loadAndExecuteJobs('daily', jobsDir, omega, context);

    assert.deepStrictEqual(context.ran, { hasCtx: true, hasOmega: true });
    assert.strictEqual(omega.reported.length, 0, 'the job raised nothing');
  });

  test('cron-a-module-exports-job-is-refused-by-name', async () => {
    const jobsDir = scratch({ 'job.js': 'module.exports = async ({ context }) => { context.ran = true; };\n' });
    const omega = makeOmega();
    const context = {};

    await loadAndExecuteJobs('daily', jobsDir, omega, context);

    const reported = omega.reported.map(errorText).join('\n');

    assert.strictEqual(context.ran, undefined, 'the job never ran');
    assert.ok(reported.includes(refusal(`${jobsDir}/job.js`)), reported);
  });

  // --- The admin cron and hook routes ---

  // The job puts a failed webhook back to pending, so the stored status tells that it ran.
  // It returns nothing, so the route's own answer comes back, as the hook route's does.
  test('admin-cron-route-runs-the-frameworks-job-by-its-id-with-or-without-the-extension', async () => {
    for (const id of [SWEEP_JOB, `${SWEEP_JOB}.js`]) {
      const { admin, read } = await ownFirestore({ docs: { 'payments-webhooks/evt_1': { status: 'failed', retryCount: 1 } } });
      const omega = makeOmega();
      omega.firebase.admin = admin;
      const call = adminCall(omega, { id });

      await loadHandler(CRON_ROUTE)(call.payload);

      assert.deepStrictEqual([call.sent.code, call.sent.body], [200, { success: true }], id);
      assert.deepStrictEqual(await read('payments-webhooks/evt_1'), { status: 'pending', retryCount: 1 }, id);
    }
  });

  test('admin-cron-route-answers-400-for-an-id-that-climbs-or-is-absolute-and-runs-nothing', async () => {
    const job = path.join(scratch({ 'job.js': 'export default async ({ omega }) => { omega.ranOutside = true; };\n' }), 'job');
    // An id that climbs from another folder points at no file, so it would run nothing anyway
    assert.ok(fs.existsSync(path.join(CRON_DIR, `${SWEEP_JOB}.js`)), `the route's jobs are under ${CRON_DIR}`);

    for (const id of [path.relative(CRON_DIR, job), job]) {
      const omega = makeOmega();
      const call = adminCall(omega, { id });

      await loadHandler(CRON_ROUTE)(call.payload);

      assert.strictEqual(omega.ranOutside, undefined, 'the file it points at never ran');
      assert.strictEqual(call.sent.code, 400);
      assert.ok(call.sent.body.startsWith(`Level path ${id}.js must be relative and stay inside its level`), call.sent.body);
      assert.deepStrictEqual(omega.reported, [], 'a typo is no fault of the server');
    }
  });

  test('admin-cron-route-answers-404-naming-an-id-no-job-has', async () => {
    const call = adminCall(makeOmega(), { id: 'daily/ghost' });

    await loadHandler(CRON_ROUTE)(call.payload);

    assert.strictEqual(call.sent.code, 404);
    assert.match(JSON.stringify(call.sent.body), /Cron job not found: daily\/ghost/);
  });

  // No emulator fails a query on demand: the job's one lookup, of the failed webhooks, throws
  test('admin-cron-route-answers-500-with-the-message-of-a-job-that-throws', async () => {
    const { admin } = await ownFirestore();
    failLookups(admin, ['failed']);
    const omega = makeOmega();
    omega.firebase.admin = admin;
    const call = adminCall(omega, { id: SWEEP_JOB });

    await loadHandler(CRON_ROUTE)(call.payload);

    assert.strictEqual(call.sent.code, 500);
    assert.match(JSON.stringify(call.sent.body), /firestore unavailable/);
  });

  test('admin-hook-route-fails-loudly-on-a-module-exports-hook-naming-the-file', async () => {
    const cwd = scratch({ 'old-hook.js': 'module.exports = async () => ({ ran: true });\n' });
    const call = adminCall(makeOmega(cwd), { path: 'old-hook' });

    const outcome = await settle(loadHandler(HOOK_ROUTE)(call.payload));

    assert.strictEqual(call.sent.code, null, 'the route never answers "Hook not found"');
    assert.ok(errorText(outcome.rejected).includes(refusal(path.join(cwd, 'old-hook.js'))), errorText(outcome.rejected));
  });

  // The path is one the framework holds a job at, so each level's answer is told from the other's
  test('admin-hook-route-runs-the-brands-hook-over-the-frameworks-at-one-path', async () => {
    const cwd = scratch({ 'hooks/cron/daily/blog-auto-publisher.js': "export default async () => ({ ran: 'brand' });\n" });
    const call = adminCall(makeOmega(cwd), { path: 'cron/daily/blog-auto-publisher' });

    await loadHandler(HOOK_ROUTE)(call.payload);

    assert.deepStrictEqual([call.sent.code, call.sent.body], [200, { ran: 'brand' }]);
  });

  // The job stops at its own gate in this lane and returns nothing, so the route's own answer comes back
  test('admin-hook-route-runs-the-frameworks-job-when-the-brand-has-none', async () => {
    const call = adminCall(makeOmega(scratch({ 'hooks/other.js': 'export default async () => {};\n' })), { path: 'cron/daily/blog-auto-publisher' });

    await loadHandler(HOOK_ROUTE)(call.payload);

    assert.deepStrictEqual([call.sent.code, call.sent.body], [200, { success: true }]);
  });

  test('admin-hook-route-answers-404-for-a-path-neither-level-holds', async () => {
    const call = adminCall(makeOmega(scratch({ 'hooks/other.js': 'export default async () => {};\n' })), { path: 'cron/daily/ghost' });

    await loadHandler(HOOK_ROUTE)(call.payload);

    assert.strictEqual(call.sent.code, 404);
    assert.match(JSON.stringify(call.sent.body), /Hook not found: cron\/daily\/ghost/);
  });

  test('admin-hook-route-answers-400-for-a-path-that-climbs-or-is-absolute-and-runs-nothing', async () => {
    const root = scratch({ 'outside.js': "export default async () => ({ ran: 'outside' });\n", 'app/hooks/other.js': 'export default async () => {};\n' });

    for (const hookPath of ['../outside', path.join(root, 'outside')]) {
      const omega = makeOmega(path.join(root, 'app'));
      const call = adminCall(omega, { path: hookPath });

      await loadHandler(HOOK_ROUTE)(call.payload);

      assert.strictEqual(call.sent.code, 400);
      assert.ok(call.sent.body.startsWith(`Level path ${hookPath}.js must be relative and stay inside its level`), call.sent.body);
      assert.deepStrictEqual(omega.reported, [], 'a typo is no fault of the server');
    }
  });

  // --- Auth hooks ---

  test('auth-hooks-an-es-module-hook-runs-with-the-trigger-args', async () => {
    const cwd = scratch({
      'hooks/auth/on-create.js': `export default async (args) => {
        args.context.seen = { uid: args.user.uid, keys: Object.keys(args).sort() };
      };
      `,
    });
    const omega = makeOmega(cwd);
    const context = {};

    await runAuthHook('on-create', { omega, ctx: new Context(omega), user: { uid: 'uid_1' }, context });

    assert.deepStrictEqual(context.seen, { uid: 'uid_1', keys: ['context', 'ctx', 'omega', 'user'] });
  });

  test('auth-hooks-a-module-exports-hook-is-refused-by-name', async () => {
    const cwd = scratch({ 'hooks/auth/on-create.js': 'module.exports = async ({ context }) => { context.seen = true; };\n' });
    const omega = makeOmega(cwd);
    const context = {};

    const outcome = await settle(runAuthHook('on-create', { omega, ctx: new Context(omega), user: { uid: 'uid_1' }, context }));

    assert.strictEqual(context.seen, undefined, 'the hook never ran');
    assert.ok(errorText(outcome.rejected).includes(refusal(`${cwd}/hooks/auth/on-create.js`)), errorText(outcome.rejected));
  });

  // --- Payment transitions ---

  // dispatch() reads <transitions>/<category>/<name>.js, so the category
  // is the climb from the framework's transitions folder to the scratch one
  test('transitions-an-es-module-handler-runs-with-the-transition-context', async (t) => {
    const dir = scratch({ 'scratch-transition.js': 'export default async (context) => { context.ran = typeof context.ctx.log; };\n' });
    const omega = makeOmega();
    const context = { ctx: new Context(omega), omega };

    transitions.dispatch('scratch-transition', path.relative(TRANSITIONS_DIR, dir), context);

    await t.waitFor(() => assert.ok(context.ran), { timeout: SPAWN_TIMEOUT });
    assert.strictEqual(context.ran, 'function');
  });

  test('transitions-a-module-exports-handler-is-refused-by-name', async (t) => {
    const dir = scratch({ 'scratch-transition.js': 'module.exports = async (context) => { context.ran = true; };\n' });
    const omega = makeOmega();
    const context = { ctx: new Context(omega), omega };

    const writes = captureWrites(t);
    await transitions.dispatch('scratch-transition', path.relative(TRANSITIONS_DIR, dir), context);
    writes.stop();
    const reported = omega.reported.map(errorText).join('\n');

    assert.strictEqual(context.ran, undefined, 'the handler never ran');
    assert.ok([...writes.stdout, ...writes.stderr].join('').includes('failed to load'), 'the log says the file failed to load, not that it is missing');
    assert.ok(reported.includes(refusal(path.join(dir, 'scratch-transition.js'))), `the load failure is reported: ${reported}`);
  });

  // --- The consumer mcp.js ---

  test('mcp-an-es-module-tool-list-loads', async () => {
    const cwd = scratch({
      'mcp.js': "export default [{ name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes' }];\n",
      'schemas/notes/get.js': 'export default () => ({});\n',
    });

    assert.deepStrictEqual(loadConsumerTools(cwd), [
      { name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes', role: 'admin', _consumer: true, inputSchema: { type: 'object', properties: {} } },
    ]);
  });

  // A CommonJS tool list throws by name rather than answering no tools
  test('mcp-a-module-exports-tool-list-is-refused-by-name', async () => {
    const cwd = scratch({
      'mcp.js': "module.exports = [{ name: 'list_notes', description: 'List notes', method: 'GET', path: '/notes' }];\n",
    });

    // The one handler whose default export is an array, so its refusal names that form
    const refused = `${path.join(cwd, 'mcp.js')} must be an ES module with one default export (export default [ ... ])`;

    assert.throws(() => loadConsumerTools(cwd), { message: new RegExp(escapeRegex(refused)) });
  });
});
