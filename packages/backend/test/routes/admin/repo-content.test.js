/**
 * Test: POST /admin/repo/content
 * Tests the admin write repo content endpoint
 * Writes arbitrary content to a GitHub repository
 * Requires admin/blogger role, GitHub API key, and a resolvable source repo (repo.owner + brand.id -> <brand.id>-omega)
 *
 * IMPORTANT: These tests require GH_TOKEN and a resolvable github repo to be configured.
 * If GitHub is not configured, the tests will fail.
 *
 * This is a suite because we need to clean up created files and cancel workflows after tests.
 */
const { Octokit } = require('@octokit/rest');
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError, steps } = require('@omega.js/backend/test');

// Test file paths that will be created and need cleanup
const TEST_FILES = [
  '_test/backend-write-test.txt',
  '_test/type-test.txt',
];

describe('Admin write content to GitHub repo', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping GitHub write tests)' : false }, () => {
  const state = {};
  const step = steps();

  // Test 1: Missing path returns 400 error
  test('missing-path-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      content: 'Test content',
    });

    assertError(response, 400, 'Missing path should return 400');
  }));

  // Test 2: Missing content returns 400 error
  test('missing-content-rejected', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
    });

    assertError(response, 400, 'Missing content should return 400');
  }));

  // Test 3: Admin can write content
  test('admin-can-write-content', step(async () => {
    const http = (await emulator()).http.as('admin');
    const uniqueContent = `@omega.js/backend Test - ${new Date().toISOString()}`;
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-write-test.txt',
      content: uniqueContent,
    });

    assertSuccess(response, 'Admin should be able to write content');
    assert.notStrictEqual(response.data.path, undefined, 'Response should contain path');
    assert.strictEqual(response.data.path, '_test/backend-write-test.txt', 'Path should match');

    // Store for cleanup
    state.filesCreated = state.filesCreated || [];
    state.filesCreated.push('_test/backend-write-test.txt');
  }));

  // Test 4: Content type defaults to text
  test('content-type-default', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/type-test.txt',
      content: 'Test content with default type',
    });

    assertSuccess(response, 'Write with default type should succeed');
    assert.notStrictEqual(response.data.type, undefined, 'Response should contain type');
    assert.strictEqual(response.data.type, 'text', 'Default type should be text');

    // Store for cleanup
    state.filesCreated = state.filesCreated || [];
    state.filesCreated.push('_test/type-test.txt');
  }));

  // Test 5: Non-existent repo returns 404
  test('nonexistent-repo-returns-404', step(async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/custom-repo-test.txt',
      content: 'Test content',
    });

    assertError(response, 404, 'Non-existent repo should return 404');
  }));

  // --- Auth rejection tests (at end per convention) ---
  test('unauthenticated-rejected', step(async () => {
    const { http } = await emulator();
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
      content: 'Test content',
    });

    assertError(response, 401, 'Write repo content should fail without authentication');
  }));

  test('non-admin-rejected', step(async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/admin/repo/content', {
      path: '_test/backend-test-file.txt',
      content: 'Test content',
    });

    assertError(response, 403, 'Write repo content should fail for non-admin user');
  }));

  // Cleanup - delete test files and cancel workflows
  test('cleanup', step(async () => {
    const { config } = await emulator();
    const { sourceRepo } = require('../../helpers/_shared-config.js');
    const source = sourceRepo(config);
    if (!process.env.GH_TOKEN || !source) {
      return;
    }

    const octokit = new Octokit({ auth: process.env.GH_TOKEN });

    // Owner/repo from the shared brand-repo derivation (e.g., 'https://github.com/owner/repo')
    const repoMatch = [null, source.owner, source.name];
    if (!repoMatch) {
      return;
    }
    const owner = repoMatch[1];
    const repo = repoMatch[2];

    // Delete test files
    const filesToDelete = state.filesCreated || TEST_FILES;
    for (const filePath of filesToDelete) {
      try {
        const { data: fileData } = await octokit.rest.repos.getContent({
          owner,
          repo,
          path: filePath,
        });

        await octokit.rest.repos.deleteFile({
          owner,
          repo,
          path: filePath,
          message: `🧹 @omega.js/backend test cleanup: ${filePath}`,
          sha: fileData.sha,
        });
      } catch (e) {
        // File might not exist, ignore
      }
    }

    // Cancel running workflows triggered by our test commits
    try {
      const { data: runs } = await octokit.rest.actions.listWorkflowRunsForRepo({
        owner,
        repo,
        status: 'in_progress',
        per_page: 10,
      });

      for (const run of runs.workflow_runs) {
        if (run.head_commit?.message?.includes('admin:write-repo-content')
            || run.head_commit?.message?.includes('@omega.js/backend test cleanup')) {
          try {
            await octokit.rest.actions.cancelWorkflowRun({
              owner,
              repo,
              run_id: run.id,
            });
          } catch (e) {
            // May already be completed, ignore
          }
        }
      }
    } catch (e) {
      // Workflow cancellation failed, not critical
    }
  }));
});
