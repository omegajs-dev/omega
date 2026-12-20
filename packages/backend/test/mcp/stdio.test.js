/**
 * Test: the stdio MCP server lists a consumer's route tool with the inputs of its route
 *
 * A real server process on a folder of the case's own, asked over its own stdio by the
 * SDK's client. That process never boots the backend, and the schema it reads makes its
 * id with `omega.utilities`.
 */
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, writeLinkedTree } = require('@omega.js/backend/test');

const PACKAGE_ROOT = path.join(__dirname, '..', '..');
const SERVER = path.join(PACKAGE_ROOT, 'dist', 'mcp', 'index.js');

describe('MCP stdio server: the consumer mcp.js', () => {
  test('a-create-tool-is-listed-from-a-schema-that-mints-its-id', async () => {
    const cwd = writeLinkedTree({
      'mcp.js': "export default [{ name: 'create_note', description: 'Create a note', role: 'user', method: 'POST', path: '/notes' }];\n",
      'schemas/notes/post.js': `import omega from '@omega.js/backend';

export default () => ({
  id: { type: 'string', value: omega.utilities.randomId() },
  text: { type: 'string', required: true, description: 'The note' },
});
`,
    }, 'omega-backend-mcp-', { '@omega.js/backend': PACKAGE_ROOT });
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });

    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: ['-e', `require(${JSON.stringify(SERVER)}).startServer({ cwd: ${JSON.stringify(cwd)}, userToken: 'a-user-key' })`],
        env: ownEnv(['OMEGA_ADMIN_KEY']),
      }));

      const { tools } = await client.listTools();
      const tool = tools.find(({ name }) => name === 'create_note');

      assert.deepStrictEqual(tool?.inputSchema, {
        type: 'object',
        properties: { text: { type: 'string', description: 'The note' } },
        required: ['text'],
      });
    } finally {
      await client.close();
    }
  });
});
