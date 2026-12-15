// `npx omega cdp capture <out.png> [--window-id <CGWindowID>]`: composited
// capture of what the user ACTUALLY sees, every WebContentsView included. macOS
// only. Usage: docs/desktop/cdp-debugging.md.
//
// The default path region-captures, so anything overlapping the window lands in
// the shot; `--window-id` does not. WHY the sips step: macOS embeds the
// MONITOR's ICC profile in the PNG and many viewers misrender it (a dark panel
// can read near-white), so it is converted to sRGB.

const { execFileSync } = require('child_process');
const { shownPath } = require('@omega.js/devkit/typed-path');
const client = require('./client');

const build = require('../../build.js');

const SRGB_PROFILE = '/System/Library/ColorSync/Profiles/sRGB Profile.icc';

// Dev runs under the Electron binary's name; packaged builds under the
// product name — try each until one raises.
function raiseApp(names, { env }) {
  let lastError = null;
  for (const name of names) {
    try {
      execFileSync('osascript', ['-e', `tell application "System Events" to set frontmost of (first process whose name contains "${name}") to true`], { env });
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`could not raise the app (tried: ${names.join(', ')}): ${lastError.message}`);
}

// CGWindowID lookup via a Swift snippet — slow (~2-4s compile) but dependable.
// (JXA's CoreGraphics bridge segfaults on CGWindowListCopyWindowInfo.)
function findWindowIds(names, { env }) {
  const matchExpr = names.map((n) => `owner.contains("${n}") || name.contains("${n}")`).join(' || ');
  const swift = `
import CoreGraphics
import Foundation
let opts = CGWindowListOption([.optionOnScreenOnly, .excludeDesktopElements])
guard let list = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { exit(1) }
for w in list {
    let owner = w["kCGWindowOwnerName"] as? String ?? ""
    let name = w["kCGWindowName"] as? String ?? ""
    if ${matchExpr} {
        print("\\(w["kCGWindowNumber"] ?? 0) | \\(owner) | \\(name)")
    }
}
`;
  return execFileSync('swift', ['-'], { input: swift, encoding: 'utf8', env }).trim();
}

module.exports = async function (options) {
  if (process.platform !== 'darwin') {
    throw new Error('mgr cdp capture is macOS-only (screencapture/sips/osascript)');
  }

  const { env = process.env } = options;
  const names = client.appNames(build.getConfig({ env }));

  if (options['find-window-id'] || options.findWindowId) {
    console.log(findWindowIds(names, { env }) || `no windows found (tried: ${names.join(', ')})`);
    return;
  }

  const outPath = options._[2];
  if (!outPath) {
    throw new Error('Usage: npx omega cdp capture <out.png> [--window-id <id>] | --find-window-id');
  }

  const windowId = options['window-id'] || options.windowId;
  if (windowId) {
    execFileSync('screencapture', ['-x', '-o', '-l', String(windowId), outPath], { env });
  } else {
    raiseApp(names, { env });
    const rect = await client.evaluate(client.MAIN_VIEW, '({ x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight })', { env });
    execFileSync('screencapture', ['-x', `-R${rect.x},${rect.y},${rect.w},${rect.h}`, outPath], { env });
  }

  execFileSync('sips', ['-m', SRGB_PROFILE, outPath, '--out', outPath], { stdio: 'ignore', env });
  console.log(`captured ${shownPath(outPath, { env })}`);
};
