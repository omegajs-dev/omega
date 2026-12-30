# Code Signing

Cross-platform code signing reference. Covers macOS (sign + notarize), Windows (EV token + cloud), and Linux (no signing required for AppImage/deb but Snap/Flatpak have their own conventions).

## tl;dr

- **macOS production**: Developer ID Application cert + notarization API key. One set of files in the company's shared folder signs every app of its brands, and omega finds them there.
- **Windows production**: EV USB token (self-hosted runner now) or cloud signing (future, pluggable via `platforms.windows.signing.strategy`).
- **Linux**: No signing for AppImage/deb. Snap/Flatpak have their own pipelines.

## Where files live

Signing material lives in the SIGNING TREE and is read there, never copied into a target
([#891](https://github.com/omegajs-dev/omega/issues/891)):

```
<your brand>/.omega/certificates/apple/              # wins for each file it holds
<company brand>/company/.omega/certificates/apple/   # the rest, when the brand names a company
  certificates/DEVELOPER_ID_APPLICATION_G2.p12       # what CSC_LINK resolves to
  certificates/DEVELOPER_ID_INSTALLER_G2.p12         # only for .pkg builds (rare)
  AuthKey_XXXXXXXXXX.p8                              # what APPLE_API_KEY resolves to

<your-app>/
  build/
    entitlements.mac.plist             # universal, already in @omega.js/desktop defaults
    icon.icns / icon.ico / icon.png    # per-brand
  config/certs/                        # gitignored, and EMPTY on a developer machine:
                                       # only a RUNNER writes here, decoding the pushed secrets
    README.md                          # the ONE tracked file here (#913): it says the above
```

- `CSC_KEY_PASSWORD`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` and `APPLE_TEAM_ID` live in the `.env` of the company or of the brand. No path is needed there, unless a file has [another name](#a-file-with-another-name).

There is no provisioning profile: Developer ID is direct distribution, signed and notarized,
and needs none.

## Where the macOS certificate comes from (the lookup order)

Every desktop boot (the CLI and gulp alike) finds the signing files ONCE, at the env load
([src/utils/load-env.js](../../packages/desktop/src/utils/load-env.js), over `@omega.js/devkit/signing-env`), so
the build, `omega validate-certs` and the deploy precheck's secret publish all read the same
answer. `CSC_LINK` resolves in ONE order:

1. **`CSC_LINK` as somebody typed it**, in the shell or in a `.env` ([below](#a-file-with-another-name)). It always wins.
2. **The brand's own signing tree**:
   `<brandRoot>/.omega/certificates/apple/certificates/DEVELOPER_ID_APPLICATION_G2.p12`.
3. **Its company's tree**, when the brand names a company and that company is on this
   machine ([#677](https://github.com/omegajs-dev/omega/issues/677)):
   `<company>/company/.omega/certificates/apple/certificates/DEVELOPER_ID_APPLICATION_G2.p12`.
   A brand is NEVER physically inside its company folder: membership is its
   `company: { id }` key. Where the certificate is kept is its row's to say in
   [the env schema](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission), and
   `@omega.js/manager`'s certificates service produces both trees
   ([certificates.md](../manager/certificates.md)).
4. **The macOS Keychain** — electron-builder's own identity auto-discovery.

`APPLE_API_KEY` follows the same order for `AuthKey_<APPLE_API_KEY_ID>.p8` (an unset id means
there is no filename to look for). Both derived values are ABSOLUTE paths into the tree.

**Keychain stays the default.** A project with no signing tree resolves to it exactly as
before. Two further conditions keep a build on the Keychain rather than handing
electron-builder a file it cannot use: no `CSC_KEY_PASSWORD` in the `.env` cascade, or a
password that does not OPEN the `.p12` (verified with `openssl pkcs12 -legacy`, retried
without the flag for LibreSSL — stock macOS openssl — which reads legacy containers but
rejects the flag; a missing openssl is named as the reason rather than blamed on the
password). Either case prints one line naming the file and the reason, and leaves the key
unset rather than failing the build silently.

The password itself never lives in config: `CSC_KEY_PASSWORD` comes from the `.env`
cascade (the manager's certificates service writes it to the signing root's `.env`),
and the config validator hard-fails secret-shaped config keys.

### A file with another name

- A file the signing tree does not know by its name is named by its path in `.env`, in the company's for every brand of it, or in the brand's own:

  ```bash
  CSC_LINK=".omega/certificates/apple/other.p12"
  ```

- Three keys take one: `CSC_LINK`, `APPLE_API_KEY` and `CSC_INSTALLER_LINK`, the certificate of a `.pkg` installer for a brand that adds one in `electronBuilder`. Its password is `CSC_INSTALLER_KEY_PASSWORD`.
- **A relative path** is this target's own file when it has one, else the brand's, else its company's. The boot prints `CSC_LINK derived from <full path>`, and every later step reads that full path.
- **A full path** is read as it is. A relative one that climbs out with `../` stops every desktop command, and the error names it. `~/` and `file://` are not expanded.
- **A path that names no file** stays as typed, and the boot prints each place it looked: `CSC_LINK not derived: no file at <path> or <path> or <path>`.
  - A value that does not read like a file's name, with an extension at its end, is not printed: the line gives its length alone.
  - `omega dev` goes on, since it signs nothing. A build that signs and `validate-certs` end in an error, and [the send](#pushing-secrets-to-github-actions) sends nothing.
- **The value can also be a web address, or the file itself as base64.** Neither is looked for on disk. Paste base64 only: any other text is taken for a path. omega never prints a secret pasted there, but electron-builder's own error in your terminal can.
- Keep the file under `.omega/`: git ignores that folder in a brand and in a company alike.
- A desktop project used alone, with no brand around it, looks in its own folder, then in its company's.

## What's universal vs per-brand

**Universal (one set per Apple Developer team / Windows signing identity):**
- Developer ID Application cert (`.p12`)
- Developer ID Installer cert (`.p12`) — only if you ship `.pkg`
- App Store Connect API key (`.p8`)
- Apple Team ID, Apple ID, app-specific password
- Windows EV USB token

**Per-brand (per app):**
- Provisioning profile (`.provisionprofile`) — only required if your app uses entitlements that Apple gates (push notifications, in-app purchase, network extensions, app groups, etc.)
- Icons (`icon.icns`, `icon.ico`, `icon.png`)

- **One universal set serves every app of a company.** The files sit in the company's `company/.omega/certificates/apple/`, and the passwords and ids in `company/.env`. Nothing is copied into an app.
- A brand with an Apple account of its own holds its own files and its own `.env` lines, and those win for that brand.

## macOS setup

### 1. Apple Developer prerequisites

You need an Apple Developer Program membership ($99/year). Inside it:

1. **Developer ID Application certificate** — generate at Apple Developer → Certificates → `+` → "Developer ID Application." Download the `.cer`, install in Keychain Access, then export from Keychain as `.p12` with a password.
2. **App Store Connect API key** (preferred over Apple ID + app-specific password) — generate at App Store Connect → Users and Access → Keys → `+`. Download the `.p8` once (Apple won't show it again). Note the Key ID and Issuer ID shown on the page.
3. **Team ID** — visible in your Apple Developer membership page.

### 2. Put the files in the company's shared folder

- `npx omega manage --service=certificates` does this step for you once the three `APPLE_*` ids of step 3 are there: it makes or downloads the certificates, exports the `.p12` and files the `.p8` ([certificates.md](../manager/certificates.md)). By hand:

```bash
# At the company brand's root. A brand with no company uses its own .omega/certificates/apple/
mkdir -p company/.omega/certificates/apple/certificates
cp ~/Downloads/developer-id-application.p12 company/.omega/certificates/apple/certificates/DEVELOPER_ID_APPLICATION_G2.p12
cp ~/Downloads/AuthKey_XXXXXXXXXX.p8        company/.omega/certificates/apple/
```

- Under these names omega finds both files by itself. A file you keep under another name is named by its path ([above](#a-file-with-another-name)).

### 3. Fill in the company's `.env`

```bash
# company/.env. A brand with no company uses the .env at its own root
CSC_KEY_PASSWORD="<password you set on export>"

APPLE_API_KEY_ID="XXXXXXXXXX"             # 10 chars from key filename
APPLE_API_ISSUER="00000000-0000-..."      # UUID from App Store Connect

APPLE_TEAM_ID="XXXXXXXXXX"
```

> **Empty values are safe.** The `.env` template ships these as `CSC_LINK=""` placeholders; @omega.js/desktop deletes empty/whitespace signing vars after loading `.env` (`src/utils/sanitize-signing-env.js`) so they read as *unset*. Without the guard, app-builder-lib only null-checks — `importCertificate('')` resolves `''` to the project root and the build dies with `"<projectRoot> not a file"`. With no `CSC_LINK` at all, electron-builder falls back to Keychain identity auto-discovery (so local `package:quick` builds still sign when an identity is installed).

- It holds for every signing key of the env schema that goes to the desktop app, those of the cloud signing services included.
- It holds for electron-builder's own `CSC_NAME`, `WIN_CSC_LINK`, `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD` too.

### 4. Verify

```bash
npx omega validate-certs
```

This checks:
- `CSC_LINK` exists and is readable
- macOS Keychain has a Developer ID Application identity, and ONLY when `CSC_LINK` names no certificate: electron-builder imports a `CSC_LINK` `.p12` into its own temporary keychain, so the login keychain says nothing about that build
- API key file exists and `APPLE_API_KEY_ID` + `APPLE_API_ISSUER` are set
- Team ID matches the cert

The electron-builder floor is 26.16.1 (the package's peer range, installed by ensure-target for any consumer below it): every earlier build hands the `.p12` password to `security set-key-partition-list`, which wants the temporary keychain's own password, and the macos-26 runner image rejects the mismatch (electron-userland/electron-builder#10066, [#891](https://github.com/omegajs-dev/omega/issues/891)).

### 5. Build + notarize

```bash
npx omega release --target=<name>   # at the brand root: signs + notarizes + publishes
```

@omega.js/desktop's built-in notarize is wired as electron-builder's `afterSign` hook (via `gulp/build-config`) and calls `@electron/notarize` with the API key creds. Consumers can extend it with an optional `hooks/notarize/post.js` for post-notarization work.

## Windows setup

### Self-hosted EV USB token (recommended for v1)

Buy an EV code-signing cert from Sectigo, DigiCert, SSL.com, etc. Get a physical USB token (you can't transfer EV certs).

1. Plug the token into a Windows machine that's registered as a self-hosted GitHub Actions runner labeled `windows`, `self-hosted`, `ev-token`.
2. Install the token's middleware (SafeNet, etc.) on that machine.
3. Put both keys in the brand's `.env`, or in its company's for every brand of it, never in a file on the signing machine ([how they get there](runner.md#how-the-two-signing-keys-get-to-the-box)):
   ```
   WIN_EV_TOKEN_PATH="<cert SHA1 thumbprint, or the path of a .pfx on the signing machine>"
   WIN_CSC_KEY_PASSWORD="<token PIN>"
   ```
4. The `windows-sign` job in `.github/workflows/build.yml` will route signing to that runner.

Setting the box up is [`docs/desktop/runner.md`](runner.md) — the runner home, the Startup-folder auto-start, the commands, and the Session 0 / Session 1 rule that makes the whole thing work.

**A workflow that targets this runner fires only on dispatch**, and the box enforces it ([#875](https://github.com/omegajs-dev/omega/issues/875)). Whoever can start a job on the signing box can sign binaries with your token, so two guards stand between a stray trigger and `signtool`:

- The generated `windows-sign` job runs only on `workflow_dispatch`, the one trigger the file carries (#923). A `push` or `pull_request` trigger added to `build.yml` later SKIPS the sign job instead of signing what it built.
- The runner itself refuses the job before its first step. `npx omega runner install` writes `job-started.js` beside the runner and points every registration's `ACTIONS_RUNNER_HOOK_JOB_STARTED` at it; the hook exits nonzero, failing the job with one line, unless the event is a dispatch, `GITHUB_REPOSITORY` is on `allowed-repos.txt` and `GITHUB_ACTOR` is on `allowed-actors.txt`. Both lists live on the box and are yours to edit ([`docs/desktop/runner.md`](runner.md) § One-time setup).

`npx omega sign-windows` is the strategy-aware command that drives `signtool` (or the cloud provider CLI).

Every signed artifact is verified before the job moves on, and the log says so in the mac lane's shape: `Signed and verified: signtool verify /pa accepts <file>.` mirrors macOS's `Stapled and verified: ...`, so a deploy log proves the Windows signature was checked rather than only claimed ([#918](https://github.com/omegajs-dev/omega/issues/918)). A failing verify aborts the job.

### Cloud signing (future migration)

Once the framework's cloud strategy is finalized, set the provider in `config/omega.json5`:
```
# config: { targets: { win: { signing: { strategy: 'cloud', cloud: { provider: 'azure' } } } } }
# provider: 'azure' | 'sslcom' | 'digicert'
# Provider-specific creds (secrets) live in .env Custom Values section.
```

No provider signer ships yet: `npx omega sign-windows` refuses the `cloud` strategy, naming the provider, while `validate-certs` already checks the provider's keys. The strategy and provider sets are declared once, in @omega.js/config's `windows-signing.js`, and each provider's keys are the env schema's `requiredWhen` set for it.

### Local (developer-machine) fallback

If no signing runner is available, CI uploads the unsigned `.exe` and a developer manually signs locally:
```
# config: { signing: { windows: { strategy: 'local' } } }
```

## Pushing secrets to GitHub Actions

`omega deploy`'s precheck pushes the target's **composed env** to the repo's GitHub Actions secrets over the same shared `gh` transport the other three frameworks use (`gh secret set`, which seals each value with the repo's public key locally): values travel on **stdin**, never in argv, and are never logged. For `CSC_LINK`, `CSC_INSTALLER_LINK` and `APPLE_API_KEY` the secret is the **base64 of the file they name**: the workflow decodes the certificate and the notarization key back to a temp file at job start.

There is no standalone `omega push-secrets` verb ([#891](https://github.com/omegajs-dev/omega/issues/891)): the push happens where it matters, and the manage walk's [`disperse`](../manager/disperse.md) service runs the same function when you want a brand brought current without deploying.

```bash
# Make sure the company's or the brand's .env holds CSC_KEY_PASSWORD + the APPLE_* three, and `gh auth login` has run
npx omega deploy

# See exactly what it would publish, and publish nothing
npx omega deploy --dry-run
```

Behavior:
- The source is `composeTargetEnv({ targetDir, target: 'desktop' })`: company `.env` ← brand `.env` ← target `.env`, the brand-side layers filtered by the env schema to the keys the desktop target reads. The company's `.env` holds what its brands share, and the brand root's what is its own; a target `.env` is an optional per-key override.
- Files only — the shell is never a source — and an empty value never claims a key, so unset keys simply don't publish.
- Three keys send a file's content: `CSC_LINK`, `CSC_INSTALLER_LINK` and `APPLE_API_KEY`. A web address or pasted base64 there is sent as it is.
- Every other value is sent as it is written, a path included. `WIN_EV_TOKEN_PATH` and `SIGNTOOL_PATH` name what the Windows machine holds, so nothing looks for either on this one.
- Publishes to the brand's SOURCE repo (`repo.owner` + `brand.id` → `<brand.id>-omega`), and REFUSES unless the checkout's own remote IS that repo: a fork, a template clone or a vendored target never arms a stranger's Actions with your certificates.
- No PAT: the credential is `gh`'s auth session. A missing or signed-out `gh` fails loudly with install/auth instructions; a CI run, an empty cascade or a remote-less checkout skips loudly, and a checkout whose `origin` is not the derived source repo refuses on the one drift line (`origin is <slug> but config derives <derived>: ...`, [#934](https://github.com/omegajs-dev/omega/issues/934)).
- The send finds the files by [the lookup above](#where-the-macos-certificate-comes-from-the-lookup-order), so nobody types a path for one of the signing tree ([#891](https://github.com/omegajs-dev/omega/issues/891)).
- A key the config REQUIRES that neither the tree nor the `.env` answers STOPS the deploy (the step is `fatal`) and nothing is sent. The line names both tier paths it looked in and `omega manage --service certificates`.
- A typed path that names no file, or climbs out with `../`, stops it too, on a dry run as well: `CSC_LINK: no file at <path> or <path> or <path>. Nothing was published.`
- Logs key NAMES only; never a value.
- Once they are sent, each secret there that omega sends for no target is deleted, one set by hand too ([the rule](../shared/deploys.md#what-github-keeps-of-your-keys)).

The corresponding decode step in CI looks like:

```yaml
- name: Decode signing assets
  run: |
    mkdir -p config/certs
    echo "${{ secrets.CSC_LINK }}" | base64 --decode > config/certs/dev-id.p12
    echo "${{ secrets.APPLE_API_KEY }}" | base64 --decode > config/certs/AuthKey.p8
  env:
    CSC_KEY_PASSWORD: ${{ secrets.CSC_KEY_PASSWORD }}
    APPLE_API_KEY_ID: ${{ secrets.APPLE_API_KEY_ID }}
    APPLE_API_ISSUER: ${{ secrets.APPLE_API_ISSUER }}
    APPLE_TEAM_ID:    ${{ secrets.APPLE_TEAM_ID }}
- name: Build and release
  run: npm run release:local
  env:
    CSC_LINK:         config/certs/dev-id.p12
    APPLE_API_KEY:    config/certs/AuthKey.p8
    GH_TOKEN:         ${{ secrets.GH_TOKEN }}
```

This is wired up automatically in the `.github/workflows/build.yml` template (lands in Pass 3).

## CI integration

- The Actions secrets the workflow reads. `omega deploy` sends each one from the `.env` ([above](#pushing-secrets-to-github-actions)), so set none by hand:

| Secret | Purpose |
|---|---|
| `GH_TOKEN` | Cross-repo publish, secret rotation |
| `CSC_LINK` | base64-encoded `.p12` (workflow decodes to file) |
| `CSC_KEY_PASSWORD` | `.p12` password |
| `APPLE_API_KEY` | base64-encoded `.p8` |
| `APPLE_API_KEY_ID` | Plain string |
| `APPLE_API_ISSUER` | UUID |
| `APPLE_TEAM_ID` | 10-char team ID |
| `WIN_EV_TOKEN_PATH` | Windows EV cert reference — SHA1 thumbprint or `.pfx` path (the ONE name; the `WIN_CSC_LINK` alias is gone) |
| `WIN_CSC_KEY_PASSWORD` | EV token PIN / `.pfx` password |
| `SIGNTOOL_PATH` | Full path to `signtool.exe` on the signing runner |

The workflow base64-decodes secrets into temp files inside `config/certs/` at job start, runs the build, and the runner's ephemeral filesystem cleans up afterward. Local `.env` files are never committed and never shipped.

## Troubleshooting

### "Could not find a certificate" on macOS
- Run `security find-identity -v -p codesigning` — you should see "Developer ID Application: <your name> (TEAMID)".
- If absent: re-import your `.p12` to Keychain Access and make sure the private key is included.

### Notarization timeout
- Run `npx omega validate-certs`: it names the key file it found, or each place where `AuthKey_<APPLE_API_KEY_ID>.p8` was looked for. A typed `APPLE_API_KEY` is looked for [as any typed path](#a-file-with-another-name).
- Confirm `APPLE_API_KEY_ID` matches the `XXXXXXXXXX` portion of the `AuthKey_XXXXXXXXXX.p8` filename.
- Confirm `APPLE_API_ISSUER` is the issuer UUID from App Store Connect → Users and Access → Keys.

### "Hardened runtime requires entitlements"
- @omega.js/desktop generates `dist/config/entitlements.mac.plist` from defaults + your overrides at build time.
- Defaults cover Electron's needs (allow-jit, network client/server, library validation off, etc.).
- To override or add: set the `platforms.mac.entitlements` block in `config/omega.json5`. It merges over the defaults by the one merge rule ([docs/shared/config.md](../shared/config.md#merge-rules)), and a key set to `null` is left out of the plist, removing a default.
  ```json5
  platforms: {
    mac: {
      entitlements: {
        'com.apple.security.cs.allow-jit': false,         // override default
        'com.apple.security.device.camera': true,         // add a key
        'com.apple.security.network.server': null,        // remove a default
      },
    },
  }
  ```
- The Mac App Store default (`src/defaults/_mas/entitlements.mas.plist`) leaves out `com.apple.security.automation.apple-events`, `com.apple.security.files.bookmarks.app-scope` and `com.apple.security.files.bookmarks.document-scope`: add the ones your app needs.

### Windows: "SignTool Error: No certificates were found"
- Token unplugged or middleware not running.
- For cloud: verify `platforms.windows.signing.cloud.provider` in `config/omega.json5` matches the provider whose creds are in `.env`.

## What lives in `config/certs/`

- **On your machine: its README and nothing else.** Signing files stay in the signing tree, and no build copies one here ([the inventory](../../packages/desktop/src/defaults/config/certs/README.md)).
- **On GitHub's Mac**: the certificate and the notarization key, decoded from the pushed secrets for the length of the run.
- **Never commit** a signing file: the target's `.gitignore` blocks them, here and anywhere else in the target.
- Everything else is generated by @omega.js/desktop at build time: the entitlements into `dist/config/`, and `dist/electron-builder.yml`. App icons, the DMG background and tray icons resolve from `config/icons/`, else from @omega.js/desktop's own.

## Related docs

- [`config/certs/README.md`](../../packages/desktop/src/defaults/config/certs/README.md) — cert file inventory
