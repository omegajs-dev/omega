/**
 * jwt.js: the one signer of a JWT, for Apple's two services (ES256) and for Google's service
 * accounts (RS256). Each token is checked with the public half, as the service that reads it does.
 */
const assert = require('node:assert/strict');
const { generateKeyPairSync, verify } = require('node:crypto');
const { describe, test } = require('@omega.js/devkit/test');

const { signJwt } = require('../../src/jwt.js');

describe('jwt', () => {
  test('ES256 tokens carry the kid header and a raw r||s signature that verifies', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const token = signJwt(
      { alg: 'ES256', kid: 'KEY-TEST', typ: 'JWT' },
      { iss: 'issuer-test', aud: 'appstoreconnect-v1' },
      privateKey.export({ type: 'pkcs8', format: 'pem' }),
    );

    const [header, payload, signature] = token.split('.');
    assert.deepStrictEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'ES256', kid: 'KEY-TEST', typ: 'JWT' });
    assert.deepStrictEqual(JSON.parse(Buffer.from(payload, 'base64url').toString()), { iss: 'issuer-test', aud: 'appstoreconnect-v1' });

    const sig = Buffer.from(signature, 'base64url');
    assert.strictEqual(sig.length, 64); // JOSE raw r||s, not ASN.1/DER
    assert.strictEqual(verify('sha256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig), true);
  });

  test('RS256 tokens verify, as a service account\'s sign-in needs them', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const token = signJwt(
      { alg: 'RS256', typ: 'JWT' },
      { iss: 'sa@project.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/datastore' },
      privateKey.export({ type: 'pkcs8', format: 'pem' }),
    );

    const [header, payload, signature] = token.split('.');
    assert.strictEqual(verify('sha256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url')), true);
  });
});
