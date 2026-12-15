// Optional consumer extension hook, called AFTER @omega.js/desktop's built-in macOS
// notarization has already run, with the full electron-builder afterSign context.
// Use it to archive or upload the notarized .app, or to send a notification.
//
// This file is NOT the notarization entrypoint, so an edit here can never break
// notarization. At worst, a thrown error fails the build loudly.

export default async (context) => {
  // No-op by default. Add your post-notarize logic here.
};
