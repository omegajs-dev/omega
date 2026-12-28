// holdsBack(contents): whether a page would keep its window open, asked with the window left as it
// is. Electron says so only while a window closes (`will-prevent-unload`), and one whose page
// agreed is gone by then, so a quit could not be called off for the whole app. Here each frame
// is sent the event a close sends, `beforeunload`, by the browser's own rule for the answer.

// A page that hangs answers nothing. Its window then asks for itself as it closes
const ANSWER_LIMIT_MS = 1000;

const ASK = `(() => {
  const event = document.createEvent('BeforeUnloadEvent');
  event.initEvent('beforeunload', false, true);
  window.dispatchEvent(event);
  return event.defaultPrevented || event.returnValue !== '';
})()`;

/**
 * @param {Electron.WebContents} contents
 * @returns {Promise<boolean>}
 */
async function holdsBack(contents) {
  const late = new Promise((resolve) => { setTimeout(resolve, ANSWER_LIMIT_MS, false); });

  try {
    const answers = contents.mainFrame.framesInSubtree
      .map((frame) => Promise.race([frame.executeJavaScript(ASK).catch(() => false), late]));

    return (await Promise.all(answers)).includes(true);
  } catch {
    // A page that has crashed has no frames to ask, and holds nothing back
    return false;
  }
}

module.exports = { holdsBack };
