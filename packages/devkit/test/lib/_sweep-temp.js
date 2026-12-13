/**
 * Devkit's scratch sweep: a suite that keeps its scratch in `.temp/<suite>-<pid>`
 * requires this file at its top, which removes the folders earlier runs left
 * behind whose process is gone. A live process's folder and every file stay.
 */
const fs = require('node:fs');
const path = require('node:path');
const { alive } = require('@omega.js/devkit/test');

const TEMP_DIR = path.join(__dirname, '..', '..', '.temp');

if (fs.existsSync(TEMP_DIR)) {
  for (const entry of fs.readdirSync(TEMP_DIR, { withFileTypes: true })) {
    const match = entry.isDirectory() && entry.name.match(/-(\d+)$/);
    if (!match || alive(parseInt(match[1], 10))) continue;
    fs.rmSync(path.join(TEMP_DIR, entry.name), { recursive: true, force: true });
  }
}
