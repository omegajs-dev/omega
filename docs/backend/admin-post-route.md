# Admin Post Route

The `POST /admin/posts` route creates blog posts in the brand's repo on GitHub, and [on your own computer](#on-your-own-computer) in a folder git ignores. It handles image extraction, resize, upload, and body rewriting. `GET` [lists the posts or reads one](#listing-the-posts), `PUT` [edits a post](#editing-a-post), and `DELETE` [takes it out of the repo](#deleting-a-post).

**Consumers.** Besides direct admin/blogger HTTP calls, this route is the publish target for the **Ghostii article engine** (`src/omega/libraries/content/ghostii.js` → `publishArticle()`), which is used by two paths: the standalone daily `blog-auto-publisher.js` cron (off by default), and the newsletter generator's linked-article flow (`marketing.newsletter.content.article.enabled`). Both POST `title`/`url`/`description`/`headerImageURL`/`body`/`author`/`categories`/`tags`/`postPath`, admin-authenticated via the `omega-admin-key` header. **The target repo is never part of the request**: every CMS route opens the brand's own repo through one door, `cmsContext` (the public read) or `cmsWriteContext` (every other), which sets owner and repo from the brand config whatever the caller sent. Note: `headerImageURL` MUST resolve to a `.jpg`, a `.png` or a `.webp`; Ghostii's `unsplash` hero satisfies this. See [docs/backend/marketing-campaigns.md](marketing-campaigns.md).

**Ghostii is unopinionated about @omega.js/backend.** Its `/write/article` response is a generic article — a `json` block array (`[{ name, content }]` where name ∈ `heading-1..6`/`image`/`paragraph`/`blockquote`/`list`) plus top-level `title`/`description`/`headerImageUrl`/`images`/`categories`/`keywords`. @omega.js/backend owns the transform into this route's shape: `blocksToPost(article.json)` extracts the `heading-1` as the title, the first `image` block as `headerImageURL`, and joins every remaining block as the `body` (content only — NO title, NO header image embedded, since this route adds those itself; section images stay in the body and are extracted normally). Older Ghostii responses without `json` fall back to the flat `article.{title,body,headerImageUrl}` fields.

## Which website: the `target` parameter

A brand's website lives at `targets/<name>/` inside the source monorepo, and ONE backend serves every website the brand runs ([#887](https://github.com/omegajs-dev/omega/issues/887)). So every CMS route that touches repo content takes a `target` naming the web target (the `targets` key, [#886](https://github.com/omegajs-dev/omega/issues/886)): each of `/admin/posts` and `/admin/repo/content`, and `GET /content/posts`.

The one-or-many rule, in `src/omega/helpers/web-target.js` (`resolveWebTarget`), is the same on each:

- A brand with exactly ONE web target may omit it, and that target is the answer.
- A brand with SEVERAL requires it: a missing name answers 400 listing the declared web targets, and so does a name nobody declared. Nothing is guessed.
- A brand with no web target at all answers 400 too: content has nowhere to land.

The path rule: the repo path is `targetPath(config, target)` (@omega.js/config's one derivation, `targets/<name>`) plus the SITE-relative path each route already composed. So a post is `targets/<target>/src/_posts/<year>/<postPath>/<date>-<url>.md`, its images are `targets/<target>/src/assets/images/blog/post-<id>/`, and `POST /admin/repo/content` keeps the caller's site-relative `path` and reports where it landed as `repoPath`. No route composes `targets/` by hand.

- `postPath` is a folder under the year's, `guest` when the call names none. An empty one puts the post in the year's folder itself.
- A `postPath` that holds `..` or `//`, has a part that is `.`, or has a slash at either end is a 400, `Invalid path: it must stay inside targets/<target>`. It comes before a picture is downloaded.

What follows from the path rule:

- `GET /content/posts` lists the files under `targets/<target>/src/_posts` on the repo's default branch, its subfolders included, and reads the one the address names. So two websites with the same slug can never answer for each other.
  - A post is the `.md` or `.html` file whose name, without its date and ending, is exactly the last part of the address, capitals included. A post file with no date answers too, as the website publishes it.
  - A slash at the end is ignored, an encoded name is read as a person sees it (`caf%C3%A9` is `café`), and what stands before the last part does not matter (`/es/blog/seo-tips`).
  - Every miss is the same 404, `Post not found in targets/<target>/src/_posts`, a website with no posts folder included.
  - A list GitHub cut short is a 500 and never a 404, whether the post is in the part it sent or not. So is a list GitHub refuses: `Error listing posts: <reason>`.
  - An address that two files have is a 409 that names both ([below](#one-address-one-post)).
  - **A post's front matter opens on the file's first line, `---`, and ends at the next line that is `---`.** The same three signs inside a title end nothing. A file without it, or with text above it, is a 500, so an edit of it is one too. [The list](#listing-the-posts) still holds it.
  - `headerImageURL` in its answer is the full address of the post's main picture, by [the website's own rule](../web/template-kit.md#pictures-and-videos): `post.image`, else the file in the post's folder, else that name as a `.jpg`. A post with `post.image: false` answers `null`.
    - Only a post that names no picture costs a request more to GitHub, for the files in its folder.
- `PUT /admin/posts` finds its post through that same read, so an edit changes that one post or answers the 404. It sends the read the address as it came, and its answer carries that same address in `url`.
- `POST /admin/posts` drops a leading `blog/` or `/blog/` from `url` only, then slugifies the rest: `blog/my-post` is `my-post`, and `seo-blog/tips` is `seo-blog-tips`.
- The D13 publish dispatch names the target's own workflow. A brand monorepo composes one workflow per target ([#265](https://github.com/omegajs-dev/omega/issues/265)), so the post's target decides: `web-build.yml`, `community-build.yml`, and so on.

The repo is still never part of the request: it is the brand's SOURCE monorepo, derived from the one `repo` block ([#883](https://github.com/omegajs-dev/omega/issues/883)).

## One address, one post

- **An address of a website belongs to one post.** It is the name of the post's file, without the date and the ending, in whatever folder and of whatever day. Two websites of one brand can each have a post of the same address.

| Call | What it does about the address |
|---|---|
| `POST /admin/posts` | Refuses one that another post has, before a picture is downloaded, and looks again on each branch right before the commit |
| `POST /admin/repo/content`, for the file of a post | Refuses it too. The post that has the address may be written over |
| `GET /content/posts`, `PUT /admin/posts` | Refuse one that two files have, since nobody can tell which is meant |
| `DELETE /admin/posts` | Nothing: it names one file by its path, and is how one of two is taken away |

- **The refusal is a 409 that names the post**, and nothing is written: `A post has the address /blog/<slug> already: <path>. Choose another address, or change that post.`
  - Of two files: `2 posts have the address /blog/<slug>: <path>, <path>. Delete one of them, or give its file another name.`
- **Send an `id` with a new post, and the same one when you send that post again**, after an answer that never came say. A post there with that `id` is the same post, on another day too, and is never made twice.
  - A branch that has it stays as it is, so an edit made meanwhile is not lost. One that lacks it gets it, and the build starts.
  - The answer is a 200 with `existed: true` and the words that are stored. It has no `headerImageURL`. Words you changed since are not saved: send them as an edit.
  - With no `id`, or another one, the second call is the 409.
- A list of the posts that GitHub cut short could hide one. So it is a 500 on each of these calls, and nothing is written.
- An address with none of a to z and 0 to 9 in it is a 400: `The address has nothing left in it: send a url with some of a to z or 0 to 9`.
- An address somebody typed into a post as `permalink` is not looked at here. [The website's build](../web/index.md#one-address-one-file) finds it.
- The admin's post editor sends the `id` by itself, and shows the 409 at the address field with the text kept.

## On your own computer

- **Only a deployed backend reads and writes the repo on GitHub.** Every other one works with the website's folder on this computer: the emulator of `npm start`, a test run, `omega serve`. It never asks GitHub, so it needs no `GH_TOKEN` and no `repo` in the config.
- **It changes no file of the website's own.** What it writes is a copy in `targets/<target>/.omega/local-content/`, at the file's path from the website's folder: `.omega/local-content/src/_posts/2026/guest/2026-12-26-my-post.md`. Git ignores that folder, and no build and no deploy takes it along.
- It reads the copy first, then the website's own folder. So a post you changed reads as you changed it, and the list holds it once.
- `omega dev` shows the posts and their pictures ([how](../web/index.md#key-contracts)). Another file, written through `/admin/repo/content`, is kept and read back, and the website does not show it.
- **The answer of a create, an edit, a file written and a delete says `local: true`.** It has no `deployBranch` and no `deployDispatched`. The post editor then reads `Saved on this computer`.
- An edit's new picture lies among the copies, and the copy of one it takes out goes. A picture in the website's own folder stays there.
- **A delete takes away only what was made on this computer.** For a file in the website's own folder, one with a local copy too, it is a 500: `Not deleted: only a deployed backend changes a website's own files, and <path> is one`.
- To undo a local change, delete its copy in `.omega/local-content/`. `npx omega clean --target=<target>` takes all of them away, with the rest of `.omega/`.
- A read finds no `.env` file, nothing in `.omega/` and nothing in `.temp/`: no repo holds them. A write to `.gitignore` is a 400, so the folder stays ignored. A path that a link leads out of the website's folder is a 400.
- A backend with no brand folder above it answers a 500, `No brand folder above this backend: a local run keeps a website's files in it`.
- **A post for the live website is made in the live website's editor, or as a file in `src/_posts/`.** Code of your own that publishes calls the deployed backend.

## Image Processing Flow

1. Receives markdown body with external image URLs (e.g., `![alt](https://images.unsplash.com/...)`)
2. Extracts each `![alt](url)` whose address starts with `http://` or `https://`. A picture the website has itself, such as `@post/cat.jpg`, is left alone
3. Downloads each image to a tmp dir
4. **Converts** png/webp sources to progressive JPEG in place (`convertToJpeg` — alpha flattened onto white); other non-JPG formats are rejected, naming the offending URL
5. **Resizes** each image in place if its long edge exceeds `IMAGE_MAX_DIMENSION` (see below)
6. Commits all images to `targets/<target>/src/assets/images/blog/post-{id}/` on GitHub (single commit via Git Trees API)
7. **Rewrites the body** to replace external URLs with `@post/{filename}` format
8. The website's build resolves the `@post/` prefix to the post's own picture folder (`packages/web/src/markdown-images.js`)

**Download failures:** the header image is fatal (the whole request 400s); body images are skipped with a warning (the body keeps the original external URL, and the post still publishes). Failure reasons go through `formatImageDownloadError`: `Could not download image (<url>): <reason>`, with HTML stripped from the reason (CDN 404 pages return raw HTML bodies) and long reasons truncated, so callers (e.g. sponsorship failure emails) surface something readable. Unsupported formats (anything that isn't jpg/png/webp) are rejected, naming the offending URL. Tests: `test/routes/admin/posts/pictures/download-error.test.js` + `test/routes/admin/posts/pictures/convert.test.js`.

## Image resize

Sources from guest-post submissions can be enormous (16384×10576 has been seen in the wild, ~520MB of raw RGB). Sources that large stall downstream Jekyll/imagemin pipelines on the consumer site, and can OOM a 512 MB function when sharp decompresses them (a 5184×3456 JPEG decodes to ~71MB raw pixels).

Two defenses:

1. **CDN pre-scale** — `applyImageCDNParams(src)` adds server-side resize params to supported CDN URLs *before* downloading. Currently supports Unsplash (`images.unsplash.com`, Imgix-style `?w=&q=` params) and Pexels (`images.pexels.com`, `?w=&auto=compress`). The CDN delivers a pre-scaled image (e.g. ~314KB instead of 3.8MB for a 2048px cap), so sharp never sees the massive original. Params are only added if not already present on the URL.

2. **Local sharp resize**: after download, `resizeImage()` checks the long edge against `IMAGE_MAX_DIMENSION` and re-encodes as progressive JPEG at `IMAGE_JPEG_QUALITY` if it exceeds the limit. Images already within the limit pass through untouched. `sharp.cache(false)` is set so decoded pixel buffers are freed immediately between images: without this, processing several images serially can OOM even at 512 MB.

The resize happens in `downloadImage()` (after the `.jpg` extension check, before returning to the caller), so:
- The base64 content that gets committed to GitHub is the resized version
- The consumer repo never sees the giant source
- Future downstream optimization (web's imagemin, etc.) starts from a sane source size

Constants live in `src/omega/routes/admin/posts/images.js` (web's `imagemin.js` uses the same names and values):
```js
const IMAGE_MAX_DIMENSION = 2048;
const IMAGE_JPEG_QUALITY = 80;
```

If these need to become configurable later, promote to `config/omega.json5` rather than env vars (deploy-environment-specific overrides aren't a real use case — the values are algorithm constants).

## Listing the posts

- `GET /omega/admin/posts` is for an admin or a blogger. It lists the `.md` and `.html` files under `targets/<target>/src/_posts` on the default branch, in [the shape every list has](routes.md#the-shape-of-a-records-routes), 20 at a time unless `limit` says another number.
- **The newest comes first, by the date in the file's name.** Posts of one date are in the order of their paths, and a post with no date comes last.
- Each post has `path`, `target`, `slug`, `date`, and `title`, `description`, `author`, `id`, `tags`, `categories` and `source` from its front matter, `null` for each it does not say.
- The cursor is a post's path. One whose post is gone still works, and a `startAfter` that is no path of a post is a 400.
- **With `path` it reads that one post**: `post` holds the same, with `sha`, `frontmatter` and `body`. No post there is a 404, `Post not found`.
- A post whose front matter is broken is in the list, with its path and slug and `null` for the rest. Read by its path, it answers its whole text in `body` and `frontmatter: null`, so a person can mend it.
- GitHub's own status is never passed on: a failure, and a list it cut short, is a 500 with its reason. One post GitHub answers cut short is a 500 too; the list and the delete read its front matter all the same.

## One file of a website

- `/omega/admin/repo/content` reads, writes and deletes one file, for an admin or a blogger. `path` is the file's from the website's folder, such as `src/_data/authors.json`. An empty one, one that starts with `/`, and one that holds `..`, `//` or a part that is `.` is a 400.

| Call | What it does |
|---|---|
| `GET` | Reads a text file on the default branch: `{ success: true, file: { path, repoPath, target, sha, size, content } }`. A folder, a file over 1 MB and one that is no text are each a 400 that says which |
| `POST` | Writes the file on both branches, over what is there. A post's file whose address another post has is [a 409](#one-address-one-post) |
| `DELETE` | Takes the file away on both branches: `{ success: true, deleted, repoPath, target }`. Any file goes, a picture or one over 1 MB too |

- A file that is not there is a 404, `File not found`, and so is a folder to the delete. The delete is one only when neither branch holds the file.
- On your own computer all three work [beside the website's own files](#on-your-own-computer).
- None of the three starts a build.
- GitHub's own status is never passed on, here or on a create or an edit: a failure is a 500 with its reason.

## Editing a post

- **`PUT /omega/admin/posts` changes what it is sent and keeps everything else.** It finds the post by `url`, its public address.

| Field | What it does |
|---|---|
| `url` | required. The address never changes, whatever else does |
| `body` | the new text, whole. An empty one changes nothing |
| `title`, `description` | the new one. An empty one is a 400 |
| `headerImageURL` | the address of the new header picture. An empty one changes nothing, and so does the post's own picture |
| `author` | the new author. An empty one takes the author out, so the post shows the brand |
| `tags`, `categories` | the whole list, in the old one's place |
| `target`, `deploy` | as on a create |

- An edit that sends none of the seven that change something is a 400 that names them.
- **The front matter is changed value by value.** What a person wrote around one stays to the letter: a comment, an order, a quote, a key of the brand's own.
- **A picture of the new text that lies on another site is downloaded and stored** in the post's folder, as for a new post. Its name ends in 8 signs worked out from the picture itself, `a-cat-3f2a9c1b.jpg`.
  - So a changed picture shows at once: a browser keeps a website's picture for a year under its name ([cache lifetimes](../manager/edge.md#cache-lifetimes-assets-and-buildjs-for-a-year-html-for-a-minute)).
  - A new header picture is named in the front matter as `post.image`.
- **A picture the post showed and no longer shows is taken out of the repo.** It stays when another post names it, has the same `post.id`, or cannot be read and names that id, and the log says why. A file of the folder that the post never showed stays too.
- **The text and its pictures go in one commit** on each branch. Both branches are read before the first one.
- A header picture that cannot be downloaded is a 400, and nothing is changed. One in the text stays at the address that was typed, and the rest is saved.
- **A post with no `post.id` takes no new picture**, since its folder has no name: a 400 that says so. Its words can be changed.
- **A post that somebody changed meanwhile is a 409**, and nothing is written: `The post was changed meanwhile: read it again, then send the edit once more`.
- The answer holds the fields that were sent, and the post's file as `path`.
- The admin's post editor shows the same fields, filled from the post, all but the address. A post that came with no description can be saved without one. One that came with one needs one.

## Deleting a post

```
DELETE /omega/admin/posts
omega-admin-key: <the site's OMEGA_ADMIN_KEY>
content-type: application/json

{ "path": "targets/web/src/_posts/2026/guest/2026-01-14-my-post.md" }
```

| Field | Holds |
|---|---|
| `path` | required: the post's file in the repo, exactly as `GET` and `POST /admin/posts` and `GET /content/posts` answer it in `path` |
| `target` | the web target, by [the rule above](#which-website-the-target-parameter) |
| `deploy` | `true` by default; `false` starts no build, as on create and edit |

- It takes the post's file and its picture folder, `post-<id>/`, out of the default branch and the deploy branch, in one commit on each that holds the post. Then it starts the website's build.
- Both branches are read before the first commit, so a read that fails changes neither. When only one commit went through, the same call sent again makes the other.
- The path alone names the post, never its address. So it takes one of [two posts with one address](#one-address-one-post) away.
- It takes every post [the list](#listing-the-posts) answers, one kept as `.html` too.
- **The pictures stay**, with a line in the log that says why, when:
  - the post has no id that can be read. An id of `0` counts as no id;
  - another post has the same id, or cannot be read and names it.
- **What else stays**: a picture outside that folder, the post's saved translations, each link to it, and the post in the repo's git history.
- A backend on your own computer deletes [only what was made there](#on-your-own-computer), a test run with `--extended` too.
- The read, a create, an edit and a delete all go by the branch GitHub names as the repo's default.

| Status | Body | When |
|---|---|---|
| 200 | `{ path, target, deleted: true, deployDispatched }` | the post was removed from at least one branch. With `deploy: false` there is no `deployDispatched` |
| 200 | `{ path, target, deleted: true, local: true }` | a post made on this computer was removed |
| 200 | `{ path, target, deleted: false }` | it was on neither branch: nothing is committed and no build starts |
| 400 | the reason | no `path`, or one that is no `.md` or `.html` file under `targets/<target>/src/_posts/`, such as one that climbs out with `..`; a missing or unknown `target` |
| 401, 403 | the reason | nobody is signed in, or the caller is neither admin nor blogger |
| 500 | the reason | GitHub is not set up, or GitHub failed. The same call may be sent again. On your own computer: the file is the website's own |

- GitHub's own status is never passed on. So a 404 here means that the site has no such route.
- `deployDispatched: false` says that the build could not be started: the post is out of the repo, and on the site until its next build. The same call sent again starts none.

## Key Details

- **Every value of a new post's front matter is written as YAML by `renderPost()`.** Send the title, the description, the author and the source as plain text, whatever signs they hold, and escape nothing.
- The layout prints the title itself, so a `# <title>` heading line equal to it (case ignored) is stripped from the body, on create and edit alike. Every other heading stays, and an edit sent with no `title` strips nothing
- **A new post's picture is named by the words beside it**: `![A cat](...)` is `a-cat.jpg`, and the header picture has the post's own address for a name.
  - Of two pictures whose words make one name, or the header's, the later one gets ` (2)` behind its words.
  - Words with none of a to z and 0 to 9 leave 8 signs worked out from the picture.
- `.jpg`, `.png` and `.webp` are taken, the last two as a `.jpg`. Any other format counts as a failed download: a 400 for the header image, a skipped picture in the body
- Header image (`headerImageURL`) is uploaded but NOT rewritten in the body (it's in frontmatter)
- Failed image downloads are skipped — the original external URL stays in the body
- All images + the post markdown are committed in a single commit via the Git Trees API
- The lines these routes write themselves name a post by its path or its address and never hold its text. The answer of a create, an edit and a read of one post or file holds it whole, so it has no `Sending response` line

## Files

- `src/omega/routes/admin/posts/post.js`: POST handler (create)
- `src/omega/routes/admin/posts/store-pictures.js`: `storePictures()`, how create and edit download, shrink and name a post's pictures
- `src/omega/routes/admin/posts/images.js`: the image helpers and constants (`applyImageCDNParams`, `formatImageDownloadError`, `convertToJpeg`, `resizeImage`, `IMAGE_MAX_DIMENSION`, `IMAGE_JPEG_QUALITY`)
- `src/omega/routes/admin/posts/clean-body.js`: `cleanBody()`, the one body rule create and edit share (the title heading, blank runs)
- `src/omega/routes/admin/posts/render-post.js`: `renderPost()`, the one place that fills `templates/post.html`, and `editFrontMatter()`, which changes one value and leaves every other sign
- `src/omega/routes/admin/posts/get.js`: GET handler (the list, and one post by its path)
- `src/omega/routes/admin/repo/content/{get,post,delete}.js`: one file of a website
- `src/omega/routes/admin/posts/delete.js`: DELETE handler; `remove-post.js` holds `removePost()`, which says what goes on each branch, or on this computer
- `src/omega/routes/admin/posts/others-pictures.js`: `unneededPictures()`, which of a post's pictures no other post needs, for the delete and the edit
- `src/omega/helpers/post-address.js`: who has an address, `postsAt()`, and what a writer may do with it, `claimAddress()`
- `src/omega/helpers/site-files/index.js`: `siteFiles()`, the one door to a website's files. `isProduction()` picks between its two makers, which answer the same calls: `list`, `texts`, `read`, `write`, `remove` and `publish`
  - `github.js`: the repo on GitHub, both branches and the build ([deploys.md](../shared/deploys.md#content-publish-implies-deploy))
  - `local.js`: the website's folder on this computer, and the copies in `localContentDir()` of `@omega.js/config`
- `src/omega/routes/admin/posts/put.js`: PUT handler (edit); asks `GET /content/posts` for the post at the address as it was sent, changes what was sent, and hands the post and its pictures to one write
- `src/omega/routes/content/posts/get.js`: the read: the folder's list, the exact match and the misses
- `src/omega/helpers/post-files.js`: what a post's file says: the date and slug in its name (`postNameOf()`), its front matter and its body (`readPostFile()`)
  - It also names the folders of the posts and of one post's pictures (`postsFolder()`, `picturesFolder()`), and says whether a path is a post of the website (`isPostOf()`) and which pictures of its folder a post shows (`picturesShownBy()`).
- `src/omega/helpers/web-target.js`: `resolveWebTarget()`, the one-or-many rule every CMS route resolves its target through, `sitePath()`, the check that a file's path stays in its website, and the two calls that open a website
  - `cmsContext(ctx, data)`, the public read's, answers `{ files, target }`, `files` from that door. It sets the target on `data`, and on a deployed backend the brand's repo. There it throws a 500 with no `GH_TOKEN` or no repo in config, and everywhere the 400s of the target rule.
  - `cmsWriteContext(ctx, { user, data })`, every other route's, whether it writes or lists, checks the caller first (401 signed out, 403 neither admin nor blogger), then answers the same.
- `test/routes/admin/posts/{create,edit}.test.js`, `test/routes/admin/repo/content.test.js`: their live cases run these routes on the live test repo alone, never on a website's ([test-framework.md](test-framework.md))
- `test/routes/admin/posts/{list,delete,edit-fields,address}.test.js`, `test/routes/admin/posts/pictures/{create,edit}.test.js`, `test/routes/admin/repo/files.test.js`: the list, the delete, the words of an edit, the rule of one address, the pictures of a create and an edit, and one file of a website, over [a repo in memory](test-framework.md#a-brands-repo-on-github)
- `test/routes/admin/posts/local.test.js`: every one of these routes on a backend that is not deployed
- `test/content/web-target.test.js`, `test/routes/admin/posts/target-paths.test.js`, `test/routes/content/post-target-scope.test.js`: the target rule, the committed paths, and the scoped read
