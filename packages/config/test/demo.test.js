/**
 * demo.js — the shared demo-project test. Firebase's own convention:
 * `demo-*` project ids are emulator-only, and every cloud-touching service
 * short-circuits on them, so the truth table is a wire-visible contract.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { isDemoProject } = require('../src/index.js');

describe('demo', () => {
  test('demo-* project ids are demo projects', () => {
    expect(isDemoProject('demo-omega')).toBe(true);
    expect(isDemoProject('demo-sandbox-brand')).toBe(true);
    // The bare prefix counts — Firebase accepts `demo-` as a valid emulator id.
    expect(isDemoProject('demo-')).toBe(true);
  });

  test('real project ids are not demo projects', () => {
    expect(isDemoProject('omegajs')).toBe(false);
    expect(isDemoProject('omegajs-playground')).toBe(false);
    // The prefix must LEAD — a mid-string match is a real project.
    expect(isDemoProject('my-demo-project')).toBe(false);
    // Case-sensitive: Firebase project ids are lowercase, so `Demo-` is real.
    expect(isDemoProject('Demo-omega')).toBe(false);
    expect(isDemoProject('demo')).toBe(false);
  });

  test('absent or non-string ids are not demo projects', () => {
    expect(isDemoProject(undefined)).toBe(false);
    expect(isDemoProject(null)).toBe(false);
    expect(isDemoProject('')).toBe(false);
    expect(isDemoProject(0)).toBe(false);
    expect(isDemoProject({})).toBe(false);
  });
});
