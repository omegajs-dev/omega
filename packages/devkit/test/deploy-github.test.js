// Unit tests for the GitHub half of src/deploy-snapshot.js: the default-branch
// heal and the two waits that follow a snapshot push. Only the network is
// injected (fetchFn), so every call is pinned by URL and method.

const { describe, test, expect } = require('@omega.js/devkit/test');
const assert = require('node:assert');
const { healDefaultBranch, waitForWorkflow, waitForRef } = require('../src/deploy-snapshot.js');

const TOKEN = 'ghp_fixture_token';

describe('deploy-github', () => {
  test('waitForWorkflow polls until GitHub answers for the workflow', async () => {
    const seen = [];
    const answers = [404, 404, 200];

    await waitForWorkflow({
      owner: 'acme',
      repo: 'acme-omega',
      workflow: 'desktop-build.yml',
      ref: 'main',
      token: TOKEN,
      attempts: 5,
      delayMs: 0,
      fetchFn: async (url, options) => {
        seen.push({ url, authorization: options.headers.Authorization });
        return { status: answers[seen.length - 1] };
      },
    });

    expect(seen.length, 'it stopped at the first 200').toBe(3);
    expect(seen[0].url).toBe('https://api.github.com/repos/acme/acme-omega/actions/workflows/desktop-build.yml');
    expect(seen[0].authorization).toBe(`Bearer ${TOKEN}`);
  });

  test('healDefaultBranch: a gh-pages DEFAULT branch moves back to main (#922)', async () => {
    // GitHub registers a workflow from the DEFAULT branch, so a repo whose first
    // web deploy created gh-pages points every listing and every dispatch at the
    // published site, where the next web deploy's force-push wipes whatever the
    // compose step wrote. The heal runs on the name the lane already read.
    const calls = [];
    const lines = [];

    const branch = await healDefaultBranch({
      owner: 'acme',
      repo: 'acme-omega',
      current: 'gh-pages',
      token: TOKEN,
      logger: { log: (line) => lines.push(line) },
      fetchFn: async (url, options) => {
        calls.push(`${options.method || 'GET'} ${url}`);

        if (url === 'https://api.github.com/repos/acme/acme-omega/git/ref/heads/main') {
          return { status: 200, json: async () => ({ object: { sha: 'aaaa1111' } }) };
        }

        return { status: 200 };
      },
    });

    expect(calls, 'main is already there, so nothing is created').toStrictEqual([
      'GET https://api.github.com/repos/acme/acme-omega/git/ref/heads/main',
      'PATCH https://api.github.com/repos/acme/acme-omega',
    ]);
    expect(branch, 'the lane composes onto main from here on').toBe('main');
    expect(lines.filter((line) => line.includes('default branch')).length, 'one line says so').toBe(1);
  });

  test('healDefaultBranch: no main at all, so it is created from gh-pages first (#922)', async () => {
    // The live shape: an empty repo whose FIRST web deploy created gh-pages, so
    // the branch the default moves to does not exist yet.
    const calls = [];
    let created = null;

    const branch = await healDefaultBranch({
      owner: 'acme',
      repo: 'acme-omega',
      current: 'gh-pages',
      token: TOKEN,
      fetchFn: async (url, options) => {
        calls.push(`${options.method || 'GET'} ${url}`);

        if (url === 'https://api.github.com/repos/acme/acme-omega/git/ref/heads/main') {
          return { status: 404 };
        }
        if (url === 'https://api.github.com/repos/acme/acme-omega/git/ref/heads/gh-pages') {
          return { status: 200, json: async () => ({ object: { sha: 'bbbb2222' } }) };
        }
        if (url === 'https://api.github.com/repos/acme/acme-omega/git/refs') {
          created = JSON.parse(options.body);
          return { status: 201 };
        }

        return { status: 200 };
      },
    });

    expect(calls).toStrictEqual([
      'GET https://api.github.com/repos/acme/acme-omega/git/ref/heads/main',
      'GET https://api.github.com/repos/acme/acme-omega/git/ref/heads/gh-pages',
      'POST https://api.github.com/repos/acme/acme-omega/git/refs',
      'PATCH https://api.github.com/repos/acme/acme-omega',
    ]);
    expect(created, 'main starts at the head gh-pages carries').toStrictEqual({ ref: 'refs/heads/main', sha: 'bbbb2222' });
    expect(branch).toBe('main');
  });

  test('healDefaultBranch: an ordinary default branch is not touched at all (#922)', async () => {
    const calls = [];

    const branch = await healDefaultBranch({
      owner: 'acme',
      repo: 'acme-omega',
      current: 'main',
      token: TOKEN,
      fetchFn: async (url) => {
        calls.push(url);
        return { status: 200 };
      },
    });

    expect(calls, 'the heal is once per repo: a healthy default costs no call').toStrictEqual([]);
    expect(branch, 'and the lane keeps the branch it read').toBe('main');
  });

  test('healDefaultBranch: a flip that FAILS refuses instead of composing onto gh-pages (#922)', async () => {
    await expect((() => healDefaultBranch({
        owner: 'acme',
        repo: 'acme-omega',
        current: 'gh-pages',
        token: TOKEN,
        fetchFn: async (url) => (url.endsWith('/git/ref/heads/main')
          ? { status: 200, json: async () => ({ object: { sha: 'aaaa1111' } }) }
          : { status: 403, ok: false, text: async () => '', json: async () => ({}) }),
      }))()).rejects.toThrow(/set the default branch by hand and re-run the deploy/i);
  });

  test('healDefaultBranch: a refused flip carries the GitHub response body', async () => {
    // A token without admin scope is the usual 403; the body is what says so.
    const body = JSON.stringify({ message: 'Resource not accessible by personal access token', status: '403' });

    await expect((() => healDefaultBranch({
        owner: 'acme',
        repo: 'acme-omega',
        current: 'gh-pages',
        token: TOKEN,
        fetchFn: async (url) => (url.endsWith('/git/ref/heads/main')
          ? { status: 200, json: async () => ({ object: { sha: 'aaaa1111' } }) }
          : { status: 403, ok: false, text: async () => body, json: async () => JSON.parse(body) }),
      }))()).rejects.toThrow(/Resource not accessible by personal access token/);
  });

  test('waitForWorkflow: the wait heals nothing, and never reads the repo (#922)', async () => {
    const calls = [];

    await expect((() => waitForWorkflow({
        owner: 'acme',
        repo: 'acme-omega',
        workflow: 'website-build.yml',
        ref: 'omega-deploy',
        token: TOKEN,
        attempts: 2,
        delayMs: 0,
        fetchFn: async (url) => {
          calls.push(url);
          return { status: 404 };
        },
      }))()).rejects.toThrow(/website-build\.yml/);

    expect(calls.every((url) => url.includes('/actions/workflows/')), 'only the workflow listing was ever read').toBe(true);
  });

  test('waitForWorkflow gives up loudly, naming the workflow and the ref', async () => {
    let attempts = 0;

    await expect((() => waitForWorkflow({
        owner: 'acme',
        repo: 'acme-omega',
        workflow: 'desktop-build.yml',
        ref: 'omega-deploy',
        token: TOKEN,
        attempts: 3,
        delayMs: 0,
        fetchFn: async () => {
          attempts++;
          return { status: 404 };
        },
      }))()).rejects.toThrow(/desktop-build\.yml[\s\S]*omega-deploy/);
    expect(attempts, 'the whole budget was spent').toBe(3);
  });

  test('waitForRef polls until the ref RESOLVES to the pushed sha (#902)', async () => {
    // The live shape: the force-push is accepted, GitHub keeps answering the
    // PREVIOUS snapshot for a moment, and a dispatch sent in that moment starts a
    // run on the wrong tree.
    const seen = [];
    const answers = ['cf6718cdaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'cf6718cdaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'd09a5882bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'];
    const lines = [];

    await waitForRef({
      owner: 'Omega-JS-Stack',
      repo: 'playground-omega',
      ref: 'main',
      sha: 'd09a5882bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      token: TOKEN,
      attempts: 5,
      delayMs: 0,
      logger: { log: (line) => lines.push(line) },
      fetchFn: async (url, options) => {
        seen.push({ url, authorization: options.headers.Authorization });
        return { status: 200, json: async () => ({ object: { sha: answers[seen.length - 1] } }) };
      },
    });

    expect(seen.length, 'it stopped at the poll that carried this deploy\'s sha').toBe(3);
    expect(seen[0].url).toBe('https://api.github.com/repos/Omega-JS-Stack/playground-omega/git/ref/heads/main');
    expect(seen[0].authorization).toBe(`Bearer ${TOKEN}`);
    expect(lines.length, 'one line per stale answer').toBe(2);
    expect(lines[0]).toMatch(/Omega-JS-Stack\/playground-omega#main still resolves to cf6718c, waiting for d09a588/);
  });

  test('waitForRef gives up loudly, naming the ref, the pushed sha and what GitHub reported (#902)', async () => {
    let attempts = 0;

    await assert.rejects((() => waitForRef({
        owner: 'acme',
        repo: 'acme-omega',
        ref: 'main',
        sha: 'd09a5882bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        token: TOKEN,
        attempts: 2,
        delayMs: 0,
        fetchFn: async () => {
          attempts++;
          return { status: 200, json: async () => ({ object: { sha: 'cf6718cdaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }) };
        },
      }))(), (error) => {
        expect(error.message, 'the ref it waited on').toMatch(/acme\/acme-omega#main/);
        expect(error.message, 'the sha this deploy pushed').toMatch(/d09a5882bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/);
        expect(error.message, 'and the one GitHub kept reporting').toMatch(/cf6718cdaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
        return true;
      });
    expect(attempts, 'the whole budget was spent').toBe(2);
  });

  test('waitForRef: a ref GitHub has not created yet counts as a miss, never a throw (#902)', async () => {
    // A brand's FIRST snapshot: the branch does not exist until the push lands,
    // so the 404 is the ordinary case rather than a failure.
    const statuses = [];

    await waitForRef({
      owner: 'acme',
      repo: 'acme-omega',
      ref: 'main',
      sha: 'abc1234567890abcdef1234567890abcdef12345',
      token: TOKEN,
      attempts: 5,
      delayMs: 0,
      fetchFn: async () => {
        statuses.push(statuses.length === 0 ? 404 : 200);
        return statuses.length === 1
          ? { status: 404 }
          : { status: 200, json: async () => ({ object: { sha: 'abc1234567890abcdef1234567890abcdef12345' } }) };
      },
    });

    expect(statuses, 'the miss was polled through, and the 200 that carried the sha resolved it').toStrictEqual([404, 200]);
  });
});
