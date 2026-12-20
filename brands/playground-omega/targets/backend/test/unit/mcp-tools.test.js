/**
 * Consumer MCP tools guard: src/mcp.js loads through the framework's own loader,
 * every route-delegating tool points at a route this target ships, and the
 * handler tool carries its code instead of a path. A tool whose `path` names no
 * route answers 404 on every call, and nothing else would notice.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const APP_DIR = path.join(__dirname, '..', '..');
const SRC = path.join(APP_DIR, 'src');
const { loadConsumerTools } = require(require.resolve('@omega.js/backend/lib/mcp-utils', { paths: [APP_DIR] }));

describe('Consumer MCP tools: they load, and every route tool names a shipped route', () => {
  test('src-mcp-js-loads-through-the-framework-loader', () => {
    const tools = loadConsumerTools(SRC);

    // The loader answers [] for a missing, non-array, or malformed file, so an
    // empty answer is the failure signal
    assert.ok(tools.length > 0, 'the loader rejected src/mcp.js (see its console.error for why)');
    assert.deepStrictEqual(tools.map((tool) => tool.name).sort(), ['count_notes', 'create_note', 'list_notes']);
  });

  test('every-route-tool-points-at-a-shipped-route-and-method', () => {
    // A tool's `path` is the HTTP path as served (`/notes`), so it maps to src/routes/<path>/
    for (const tool of loadConsumerTools(SRC).filter((t) => t.path)) {
      const route = tool.path.replace(/^\//, '');
      const file = path.join(SRC, 'routes', route, `${tool.method.toLowerCase()}.js`);

      assert.ok(fs.existsSync(file), `${tool.name} calls ${tool.method} ${tool.path}, but src/routes/${route}/${tool.method.toLowerCase()}.js does not exist`);
      assert.strictEqual(tool.role, 'user', `${tool.name} is a signed-in user's tool`);
    }
  });

  test('every-route-tool-offers-the-inputs-its-route-schema-declares', () => {
    const [list, create] = ['list_notes', 'create_note'].map((name) => loadConsumerTools(SRC).find((t) => t.name === name));

    assert.ok(list.inputSchema.properties.limit.description, 'list_notes offers a described limit');
    assert.strictEqual(list.inputSchema.properties.limit.default, 20, 'with the default its route takes');
    assert.deepStrictEqual(Object.keys(create.inputSchema.properties), ['text'], 'create_note offers the text alone, never the id its schema makes');
    assert.ok(create.inputSchema.properties.text.description, 'described');
    assert.deepStrictEqual(create.inputSchema.required, ['text']);
  });

  test('the-handler-tool-runs-its-own-code-and-names-no-path', () => {
    const tool = loadConsumerTools(SRC).find((t) => t.name === 'count_notes');

    assert.strictEqual(typeof tool.handler, 'function', 'count_notes carries a handler');
    assert.strictEqual(tool.path, undefined, 'and no path: it never goes over HTTP');
    assert.strictEqual(tool.role, 'user', 'a handler tool receives the signed-in caller, so it counts that user\'s own notes');
  });
});
