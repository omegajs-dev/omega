# `config/certs/`: signing material on a RUNNER, and nothing else

**Never commit anything in this directory.** The target's `.gitignore` ignores everything here except this file, which is tracked so the explanation travels with the repo.

## Locally: nothing lives here

Signing material is READ IN PLACE from the signing tree, never copied into a target. Each file is looked up on its own, the brand's over its company's:

```
<brand root>/.omega/certificates/apple/              # wins for each file it holds
<company root>/company/.omega/certificates/apple/    # the rest, when the brand names a company
```

The `omega manage --service certificates` walk produces that tree, and every desktop boot (the CLI and gulp alike) finds the files once, through `@omega.js/devkit/signing-env`:

| Env var | Derived from |
|---|---|
| `CSC_LINK` | `certificates/DEVELOPER_ID_APPLICATION_G2.p12` in the tree, when `CSC_KEY_PASSWORD` opens it |
| `APPLE_API_KEY` | `AuthKey_<APPLE_API_KEY_ID>.p8` in the tree |

So the build, `omega validate-certs` and the deploy precheck's secret publish all read one answer. With neither set nor derivable, electron-builder falls back to macOS Keychain identity discovery.

A file with another name is named by its path, in the `.env` of the brand or of its company. That line wins over the table above:

```
CSC_LINK=".omega/certificates/apple/other.p12"
```

- `CSC_LINK`, `APPLE_API_KEY` and `CSC_INSTALLER_LINK` (the certificate of a `.pkg` installer) each take one.
- A relative path is this target's own file, else the brand's, else its company's. A full path is read as it is, and one that climbs out with `../` is refused.
- Keep the file under `.omega/`, which git ignores in a brand and in a company alike.

There is no provisioning profile: Developer ID is DIRECT distribution, signed and notarized, and needs none.

## On the runner: this directory is the decode target

The generated `.github/workflows/build.yml` decodes the pushed base64 secrets back to disk here (`config/certs/dev-id.p12`, `config/certs/AuthKey.p8`) and points `CSC_LINK` / `APPLE_API_KEY` at the decoded files. `omega deploy`'s precheck is what pushes those secrets; a mac leg with either secret missing exits 1 rather than shipping an unsigned app.

## The rest of the signing set

These are values, not files, and live in the `.env` of the brand or of its company (never here):

- `CSC_KEY_PASSWORD`: the password for the `.p12`
- `APPLE_API_KEY_ID`: 10-char Key ID (it also names the `.p8` file in the tree)
- `APPLE_API_ISSUER`: issuer UUID from App Store Connect
- `APPLE_TEAM_ID`: 10-char team ID from developer.apple.com

Windows keeps no file here at all: the self-hosted EV USB token is addressed by `WIN_EV_TOKEN_PATH` / `WIN_CSC_KEY_PASSWORD`, and each cloud provider by its own env set.

For the whole picture see `node_modules/@omega.js/manager/docs/desktop/signing.md`.
