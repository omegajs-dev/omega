/**
 * The ONE expiry reader (#892), against REAL openssl material: a self-signed
 * DER `.cer` with a known lifetime, the `.p12` exported from it with a password,
 * and an already-expired cert. Nothing here is mocked, because a mocked expiry
 * proves nothing about the parse that the manager walk and the desktop's
 * validate-certs step now both depend on.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { certificateExpiry } = require('../src/certificate-expiry.js');
const { mintCert } = require('@omega.js/devkit/test/mint-cert');

const PASSWORD = 'fixture-pass';

/** A self-signed cert + key + .p12 whose lifetime we chose. */
function stageCert(t, { days = 365 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-expiry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const keyPath = path.join(dir, 'private.key');
  const certPath = path.join(dir, 'cert.cer');
  const p12Path = path.join(dir, 'cert.p12');

  mintCert({ keyPath, certPath, days, subject: '/CN=Expiry Fixture/C=US' });

  execFileSync('openssl', [
    'pkcs12', '-export', '-legacy', '-inkey', keyPath, '-in', certPath,
    '-out', p12Path, '-passout', 'env:OMEGA_P12_PASSWORD',
  ], { stdio: 'pipe', env: { ...process.env, OMEGA_P12_PASSWORD: PASSWORD } });

  return { dir, certPath, p12Path };
}

describe('certificate-expiry', () => {
  test('certificateExpiry: a .cer reports its expiry date and the days left', (t) => {
    const { certPath } = stageCert(t, { days: 365 });

    const { expiresAt, daysLeft } = certificateExpiry(certPath);

    expect(expiresAt instanceof Date).toBeTruthy();
    expect(daysLeft >= 363 && daysLeft <= 365, `daysLeft was ${daysLeft}`).toBeTruthy();
    expect(Math.round((expiresAt - new Date()) / 86400000)).toBe(365);
  });

  test('certificateExpiry: a .p12 reads through its password, the same answer as its .cer', (t) => {
    const { certPath, p12Path } = stageCert(t, { days: 90 });

    const fromP12 = certificateExpiry(p12Path, { password: PASSWORD });
    const fromCer = certificateExpiry(certPath);

    expect(fromP12.expiresAt.getTime()).toBe(fromCer.expiresAt.getTime());
    expect(fromP12.daysLeft >= 88 && fromP12.daysLeft <= 90, `daysLeft was ${fromP12.daysLeft}`).toBeTruthy();
  });

  test('certificateExpiry: an expired certificate reports negative days, never an error', (t) => {
    const { certPath } = stageCert(t, { days: -30 });

    const { daysLeft, expiresAt } = certificateExpiry(certPath);

    expect(daysLeft < 0, `daysLeft was ${daysLeft}`).toBeTruthy();
    expect(expiresAt < new Date()).toBeTruthy();
  });

  test('certificateExpiry: an unreadable file THROWS, it is never zero days left', (t) => {
    const { dir, p12Path } = stageCert(t);

    expect(() => certificateExpiry(path.join(dir, 'nope.cer'))).toThrow(/no file at/);

    const garbage = path.join(dir, 'garbage.cer');
    fs.writeFileSync(garbage, 'not a certificate');
    expect(() => certificateExpiry(garbage)).toThrow(/could not read/);

    expect(() => certificateExpiry(p12Path, { password: 'wrong-password' })).toThrow(/could not read/);
  });
});
