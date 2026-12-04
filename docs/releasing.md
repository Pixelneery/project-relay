# Releasing Relay

Releases are GitHub prereleases while the project is in alpha. Source installation is supported; npm registry publication is deliberately disabled with `private: true`. The package tarball can still be built, installed locally, and attached to a GitHub release.

## Prepare

1. Confirm `origin` is the public `Pixelneery/project-relay` repository. Keep personal hub data in its separate private repository. Review every file and the source history for secrets, local state, private repository details, or real messages before publication. Use a secret scanner as well as manual review.
2. Set the release version in `package.json`, `src/mcp.js`, and the smoke client's version in `scripts/smoke.js`. Refresh the lockfile with `npm install --package-lock-only --ignore-scripts`. Add dated release notes in `CHANGELOG.md` and update pinned versions in the setup guide and issue template.
3. Read the current OpenCode V2 plugin and MCP documentation if changing adapters. Record the host version actually checked. Preserve old hub compatibility or document migration and backup steps explicitly.
4. Run the local checks, then ensure the source commit's CI jobs pass on every supported platform and Node version:

```sh
npm ci
npm test
npm run check
npm run check:package
npm audit --omit=dev
```

`check:package` creates a tarball, verifies its file list, installs it into an isolated directory, imports its entrypoints, and exercises CLI and skill installation. It does not publish a package or use your configured hub. For a live read-only MCP check, use `npm run smoke` only with a deliberately selected state directory and review its private output before sharing.

## Publish the checked commit

Commit and push the reviewed source. Create an annotated version tag after its CI passes, using the version in `package.json`. Push only the intended branch and tag, never a mirror of a personal hub repository:

```sh
git push origin main
git tag -a v0.1.0-alpha.1 -m "Project Relay 0.1.0-alpha.1"
git push origin refs/tags/v0.1.0-alpha.1
```

Build the release tarball outside the repository with `npm pack --ignore-scripts --pack-destination <release-directory>`. Inspect its contents. Create the GitHub release from the existing tag with `--verify-tag` and `--prerelease`, attach the tarball, and use a reviewed notes file with `--notes-file`.

Check that the public repository exposes only source refs, the tag resolves to the checked commit, private vulnerability reporting is enabled, and setup links point to a user-owned placeholder hub. Try the installation commands against the released source in an isolated environment. Keep the alpha label and compatibility limits visible in the README and release notes.

## After release

Leave a project handoff with the public branch and exact commit, release URL, checks actually performed, and any limits. Keep the personal hub private. New work should use a new branch or checkout; avoid changing an installed plugin's path without updating its client configuration.
