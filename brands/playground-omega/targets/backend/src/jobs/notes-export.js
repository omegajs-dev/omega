/**
 * Surface: background job, notes-export (every note of its owner in one text, newest first)
 * Doc: node_modules/@omega.js/manager/docs/backend/background-jobs.md
 */

// The Notes page starts it by itself, and each start counts one export
export const fromPage = { feature: 'exports' };

export default async ({ ctx, omega, job, progress }) => {
  // The composite index of GET /notes serves it too
  const snapshot = await omega.firebase.admin.firestore()
    .collection('notes')
    .where('owner', '==', job.owner)
    .orderBy('metadata.created.timestampUNIX', 'desc')
    .get();

  if (snapshot.empty) {
    // The page shows the sentence, and the export is not counted
    throw ctx.report('There are no notes to export yet.', { code: 400 });
  }

  const notes = [];

  for (const doc of snapshot.docs) {
    const { text, metadata } = doc.data();

    notes.push(`${metadata.created.timestamp}\n${text}`);
    progress(notes.join('\n\n'));
  }

  return notes.join('\n\n');
};
