/**
 * jobs: a page's side of the background jobs (docs/backend/background-jobs.md). A job's document
 * says how it stands, and the page listens to it: nothing asks again and again.
 *
 *   omega.jobs.follow(id, callback, errorCallback)    each change as it comes
 *   omega.jobs.writeOut(id, callback, errorCallback)  the same, its parts written out bit by bit
 *   omega.jobs.watch(name, callback, errorCallback)   starts a job by its name, and finds it again
 *                                                     when the page is loaded again
 */

import { JOBS, shownJob } from './background-job.js';
import { errorWithCode } from './error-with-code.js';
import { createWriter } from './write-out.js';

const ROUTE = '/omega/background-jobs';
const GONE = 'This work is no longer there.';

// The ends of a job, after which its document never changes again
const ENDS = ['completed', 'failed'];

/** `omega.jobs`, one for each page. */
class Jobs {
  constructor(omega) {
    this.omega = omega;
  }

  /**
   * Follow a job to its end, where the listening stops by itself.
   * @param {string} id - what the start of the job answered
   * @param {function({ id: string, status: string, progress: *, result: *, error: string|null }): void} callback -
   *   called with how the job stands, and at each change
   * @param {function(Error): void} [errorCallback] - called when nothing more will come, with the
   *   code `not-found` for a job that is gone. A lost connection is no error
   * @returns {Function} stops it
   */
  follow(id, callback, errorCallback) {
    return this._listen(id, (job) => callback(shownJob(job)), errorCallback);
  }

  /**
   * follow() with the parts written out: between two parts it calls again and again, with a
   * `progress` that has grown a little. What stood there before the page came is told at once,
   * and `completed` once the last word stands.
   * @param {string} id - as follow() takes it, like the two callbacks
   * @param {function(object): void} callback
   * @param {function(Error): void} [errorCallback]
   * @returns {Function} stops it
   */
  writeOut(id, callback, errorCallback) {
    return this._writeOut(id, callback, errorCallback);
  }

  // writeOut(), and with `isNew` for a job this page has just started: nothing of it stood there
  // before the page came, however far it is by the time the page hears of it
  _writeOut(id, callback, errorCallback, { isNew = false } = {}) {
    // The job as it is told while its text is still being written, and what of the text stands
    let now = null;
    let progress = null;
    let isStopped = false;

    const writer = createWriter((value) => {
      progress = value;
      callback({ ...now, progress });
    });

    const stopListening = this._listen(id, (job) => {
      const stoodThere = now === null && !isNew;
      const told = shownJob(job);

      if (job.status === 'failed' || (stoodThere && job.status === 'completed')) {
        writer.stop();
        callback(told);
        return;
      }

      const lastStatus = now?.status;
      const isOver = job.status === 'completed';
      now = isOver ? { ...told, status: 'processing', result: null } : told;

      if (stoodThere && job.progress !== null) {
        writer.standAt(job.progress);
        return;
      }

      if (now.status !== lastStatus) {
        callback({ ...now, progress });
      }

      if (job.progress !== null) {
        writer.write(job.progress);
      }

      if (isOver) {
        writer.finish().then(() => {
          if (!isStopped) {
            callback(told);
          }
        });
      }
    }, (error) => {
      writer.stop();
      errorCallback?.(error);
    });

    return () => {
      isStopped = true;
      stopListening();
      writer.stop();
    };
  }

  /**
   * Start a job that a page may start, by its name, and write it out. This tab keeps its id, so a
   * page that is loaded again goes on with it by itself.
   * @param {string} name - the job's file in the backend's `src/jobs/`, which has a `fromPage`
   * @param {function(object): void} callback - as writeOut() calls it
   * @param {function(Error): void} [errorCallback]
   * @returns {{ start: function(object): Promise<string>, stop: function(): void }} `start(data)`
   *   answers the job's id, or rejects with the backend's refusal. `stop()` forgets the job, which
   *   goes on by itself.
   */
  watch(name, callback, errorCallback) {
    const { auth, storage: { session } } = this.omega;
    const key = `jobs.${name}`;

    // Ends the listening to the job that is followed now
    let leave = () => {};

    // The starts and stops in their order, and the newest one that counts: an answer that comes
    // after a newer one's, or after a stop, is not followed
    let asked = 0;
    let counted = 0;

    const forget = () => {
      leave();
      session.remove(key);
    };

    // A person's job is theirs alone. A visitor's stays theirs when they sign in
    const isTheirs = ({ uid }) => uid === null || this.omega.firebaseAuth?.currentUser?.uid === uid;

    const follow = (kept, { isFound = false } = {}) => {
      let isFirst = true;

      const stopWriting = this._writeOut(kept.id, (job) => {
        // One that failed before the page came back is over without a word
        const isStale = isFound && isFirst && job.status === 'failed';
        isFirst = false;

        if (isStale || !isTheirs(kept)) {
          forget();
          return;
        }

        callback(job);
      }, (error) => {
        // Firestore refuses the next person this job, a moment before the page hears of them
        if (!isTheirs(kept)) {
          forget();
          return;
        }

        if (error.code !== 'not-found') {
          leave();
          errorCallback?.(error);
          return;
        }

        forget();

        if (!isFound || !isFirst) {
          errorCallback?.(error);
        }
      }, { isNew: !isFound });

      const stopAsking = auth.listen(() => {
        if (!isTheirs(kept)) {
          forget();
        }
      });

      leave = () => {
        stopWriting();
        stopAsking();
      };
    };

    // Go on with this tab's last job of that name
    const resume = async () => {
      const kept = session.get(key);

      if (!kept) {
        return;
      }

      // Until the saved session is back, nobody seems to be signed in
      await this.omega.ready;
      await auth.sessionUser();

      if (counted > 0) {
        return;
      }

      if (isTheirs(kept)) {
        follow(kept, { isFound: true });
      } else {
        forget();
      }
    };

    // It rejects only on a page whose client did not start, which has said so itself
    resume().catch(() => {});

    return {
      start: async (data = {}) => {
        asked += 1;
        const turn = asked;

        // Whom the job will belong to: the person this page holds, or nobody
        const uid = (await auth.sessionUser(auth.user.uid))?.uid ?? null;
        const { job: id } = await this.omega.request(ROUTE, { method: 'POST', uid, body: { name, data } });

        if (turn > counted) {
          const kept = { id, uid };

          counted = turn;
          leave();
          session.set(key, kept);
          follow(kept);
        }

        return id;
      },

      stop: () => {
        asked += 1;
        counted = asked;
        forget();
      },
    };
  }

  // Hear a job's document at each change of what a page is told, to its end
  _listen(id, callback, errorCallback) {
    let heard = null;

    // With the metadata Firestore also tells when the connection is back, for a job that is
    // gone by then: with none it knows of no job at all
    const stop = this.omega.firestore.doc(JOBS, id).onSnapshot((snapshot) => {
      if (!snapshot.exists()) {
        if (!snapshot.metadata.fromCache) {
          stop();
          errorCallback?.(errorWithCode(GONE, 'not-found'));
        }

        return;
      }

      const job = snapshot.data();
      const isNews = job.status !== heard?.status || job.progress !== heard?.progress;

      heard = job;

      if (!isNews) {
        return;
      }

      if (ENDS.includes(job.status)) {
        stop();
      }

      callback(job);
    }, errorCallback, { includeMetadataChanges: true });

    return stop;
  }
}

export default Jobs;
