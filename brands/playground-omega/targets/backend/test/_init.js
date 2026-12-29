/**
 * Test lifecycle hook for this project. Runs before any test (not a test itself).
 * See @omega.js/manager/docs/backend/test-framework.md → "test/_init.js".
 */

export default ({ config }) => ({
  // Extra test accounts (one per lifecycle this project exercises):
  // { id, uid, email, properties }. email may use the {domain} placeholder.
  // The notes suites write notes, so they own their accounts rather than
  // borrowing the shared personas.
  accounts: [
    { id: 'notes-owner', uid: '_test-notes-owner', email: '_test.notes-owner@{domain}', properties: {} },
    { id: 'notes-other', uid: '_test-notes-other', email: '_test.notes-other@{domain}', properties: {} },
    { id: 'export-owner', uid: '_test-export-owner', email: '_test.export-owner@{domain}', properties: {} },
    { id: 'rules-owner', uid: '_test-rules-owner', email: '_test.rules-owner@{domain}', properties: {} },
    { id: 'rules-other', uid: '_test-rules-other', email: '_test.rules-other@{domain}', properties: {} },
    { id: 'mcp-owner', uid: '_test-mcp-owner', email: '_test.mcp-owner@{domain}', properties: {} },
    { id: 'mcp-other', uid: '_test-mcp-other', email: '_test.mcp-other@{domain}', properties: {} },
  ],

  // Seed fixtures into the freshly-flushed emulator, after accounts are created.
  async setup({ admin, accounts }) {
  },
});
