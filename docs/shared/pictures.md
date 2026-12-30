# Pictures in git

- Git keeps every version of every file, and everybody who clones a brand downloads them all. So a photo is made light as it enters git, and a file too large for git is stopped.
- Every brand gets both by itself, through a git hook ([where it is](#where-the-hook-is)). It looks at the files of a commit alone, so a start or a build costs nothing more.

## What a commit does

- **A `.jpg`, `.jpeg` or `.webp` over 200 kB in `targets/<name>/src/assets/images/` is made light**: 2048 pixels on its long side at most, at quality 80.
  - A tall one keeps 1024 pixels of width, the largest size [a build makes of it](#the-sizes-a-website-makes).
  - The light one is committed, and takes the first one's place in the folder too. A file that changed there after `git add` is not touched, nor a link that was put in its place.
  - It is replaced only when the light one weighs half or less. So no photo is made light twice, and one that is light already stays as it is.
  - A phone can save a photo lying down, with a note that says how to turn it. The photo is turned here, so it stands upright everywhere.
  - It is saved in the colours of the web (sRGB), and its notes, the place it was taken among them, are gone. One that stays as it is keeps them.
  - A photo that cannot be read stays as it is, and one line names it.
  - One that cannot be written, such as one locked in Finder, stays as it is in the folder and in the commit, and one line says so. If it is over [the limit](#the-limit), the commit stops until you unlock it.
- **What stays as it is, up to the limit:**

| The file | Why |
|---|---|
| A PNG | It is a logo, a drawing or a picture of a screen. As a `.jpg` no page would find it |
| A picture with see-through parts, or one that moves | A JPEG has neither |
| An SVG, an icon, an AVIF | It is drawn, tiny or light already |
| A picture in the folders `core` and `favicon` | A build makes no sizes of it |
| A picture anywhere else, such as `src/assets/downloads/` | Its exact bytes may count |
| A file that only moved, and all that a merge brings | It is in git already |

- A link that became a file is looked at like any new file.

- One line says what became of a photo:

```
targets/web/src/assets/images/team/office.jpg: 6.3 MB, now 330 kB. The first one, kept two weeks: git cat-file blob 1a2b3c4 > office.jpg
```

- **The first photo stays in git on that computer for two weeks.** The command in that line brings it back.
- What omega said is in the brand's `logs/shrink.log` too, written anew by each commit that starts omega.

## The limit

- **A commit with a file over 1 MB is stopped**, and nothing is committed. 1 MB is 1,000,000 bytes. Another limit is [`git.maxFileMb`](config.md#the-size-of-a-file-in-git-git) in the config.
- The photos of that commit are made light all the same, so the next try is quick.
- A text does not count, since git stores only what changed in it. Neither do the Photoshop templates in `assets/templates/`, the brand's or its company's.
- The message names each file, its weight and what to do in its place:

| The file | What to do |
|---|---|
| Sound or video | Put it into the brand's storage: upload it in the Firebase console, and link its download address |
| A GIF | Make it a video, about a tenth as heavy, and show it with [`omega_video`](../web/template-kit.md#pictures-and-videos). The message holds the `ffmpeg` command |
| A PNG | Save a photo as `.jpg` |
| Any other | Put it into the brand's storage |

## Where the hook is

- It is the `pre-commit` hook of the brand's own repo. `npm start` and `npm run manage` write it ([how](../manager/workspace.md#the-two-git-hooks)).

| Where | What happens |
|---|---|
| A computer where one of the two ran once in the brand | The hook is there, for an app such as GitHub Desktop too |
| A fresh clone, and a session in the cloud | No hook until then. Run `npx omega shrink` after `git add` |
| A brand with a `pre-commit` hook or a hooks folder of its own | It stays as it is, and one line says to [call `npx omega shrink` in it](#a-hook-of-your-own) |
| A brand inside another repo | No hook, since the commits are not its own |
| A linked worktree | It has no `node_modules` of its own, so its commits go unchecked until you install there |
| A file uploaded on GitHub's own page | It goes in as it is. No hook runs there |

- A commit with no file over 200 kB does not even start omega. Nor does a commit of texts alone, however long they are.
- A commit waits for none of omega's boot steps: no look at GitHub, no build of a linked omega.
- **A merge is not looked at**, by the hook or by the command. A squash merge, and a cherry-pick after a conflict, are looked at like any commit.
- **When omega cannot run, the commit goes on**, and one line says so: `omega: the commit goes on, its photos and large files unchecked.` So it is with no `node_modules`, and with a `git` section that does not read.

## By hand: `npx omega shrink`

- At the brand's root, after `git add`, it does what the hook does. `--dry-run` prints the same lines and changes nothing.
- It ends with 0, with 2 for a file too large, and with 1 when it could not look.
- It reads the index that git names in `GIT_INDEX_FILE`, or else the repo's own. `--index=<file>` names another.

### A hook of your own

- Stop the commit on exit code 2 alone. Code 1 means that omega could not look, and the commit may go on:

```sh
npx omega shrink || [ $? -ne 2 ] || exit 1
```

- Write it as it stands: `[ $? -eq 2 ] && exit 1` as the last line of a hook would stop every commit.
- The line that omega prints about it stops once your hook names `omega shrink`. With husky 9 it stays, since git starts a file of husky's that starts yours.

## The sizes a website makes

- A build makes each photo in 320, 640 and 1024 pixels and in full, each as WebP too ([which pictures](../web/template-kit.md#pictures-and-videos)). So the photo in git is the one source, and a phone never loads it whole.
- A picture of a post that comes in over the backend is made light too, before it is stored ([how](../backend/admin-post-route.md#image-processing-flow)).
- One function does all three, `@omega.js/devkit/shrink-photo`: its size, its quality and its encoder are typed nowhere else.

## A clone without the old pictures

```bash
git clone --filter=blob:none <the repo's address>
```

- Git then downloads an old version only when somebody looks at it. The files of today are all there.
