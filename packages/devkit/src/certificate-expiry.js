/**
 * How long a signing certificate has left: the ONE expiry reader, for a `.cer`
 * or `.pem` and for the cert half of a `.p12`.
 *
 * The password rides an env var (`-passin env:`), never argv and never a shell
 * string. It THROWS on a file it cannot read: an unreadable certificate is not
 * "zero days left", and the caller reports it as its own error.
 */
const { execFileSync } = require('node:child_process');
const { extname } = require('node:path');
const jetpack = require('fs-jetpack');

const PASSWORD_ENV = 'OMEGA_P12_PASSWORD';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// The ONE renewal window: under this many days left, every reader of this
// module warns (the manager walk per type, the desktop's validate-certs step);
// past zero, every one of them errors.
const EXPIRY_WARN_DAYS = 30;

/**
 * The certificate half of a .p12, as PEM. OpenSSL 3 needs `-legacy` for the containers the manager exports (macOS
 * `security import` needs that format); stock macOS openssl is LibreSSL, which
 * rejects the FLAG but reads them natively. So a rejected flag is retried without it.
 *
 * @param {string} filePath - Path to the .p12.
 * @param {object} options
 * @param {string} options.password - Password that opens it.
 * @param {object} options.env - The environment openssl runs in and is found on.
 * @returns {string} PEM text.
 */
function p12Certificate(filePath, { password, env }) {
  const run = (extra) => execFileSync(
    'openssl',
    ['pkcs12', ...extra, '-in', filePath, '-nokeys', '-passin', `env:${PASSWORD_ENV}`],
    { encoding: 'utf8', stdio: 'pipe', env: { ...env, [PASSWORD_ENV]: password } },
  );

  try {
    return run(['-legacy']);
  } catch (error) {
    if (String(error.stderr || '').includes('unknown option')) {
      return run([]);
    }
    throw error;
  }
}

/**
 * When a certificate expires, and how many days that is from now.
 * @param {string} filePath - A .cer, .pem or .p12 on disk.
 * @param {object} [options]
 * @param {string} [options.password] - The .p12 password (ignored for a .cer/.pem).
 * @param {object} [options.env] - The environment openssl runs in and is found on (default: process.env).
 * @returns {{ expiresAt: Date, daysLeft: number }} `daysLeft` is negative for an
 *   expired certificate.
 * @throws {Error} When the file is missing, unopenable, or carries no date.
 */
function certificateExpiry(filePath, { password = '', env = process.env } = {}) {
  if (!filePath || !jetpack.exists(filePath)) {
    throw new Error(`certificateExpiry: no file at ${filePath}`);
  }

  const isP12 = extname(filePath).toLowerCase() === '.p12';
  let output;

  try {
    output = isP12
      ? execFileSync('openssl', ['x509', '-enddate', '-noout'], {
        encoding: 'utf8',
        stdio: 'pipe',
        input: p12Certificate(filePath, { password, env }),
        env,
      })
      : execFileSync('openssl', ['x509', '-enddate', '-noout', '-in', filePath], {
        encoding: 'utf8',
        stdio: 'pipe',
        env,
      });
  } catch (error) {
    throw new Error(`certificateExpiry: could not read ${filePath}: ${error.message}`);
  }

  const match = String(output).match(/notAfter=(.+)/);
  const expiresAt = match ? new Date(match[1].trim()) : null;
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) {
    throw new Error(`certificateExpiry: no expiration date in ${filePath}`);
  }

  return {
    expiresAt,
    daysLeft: Math.floor((expiresAt.getTime() - Date.now()) / MS_PER_DAY),
  };
}

module.exports = { certificateExpiry, EXPIRY_WARN_DAYS };
