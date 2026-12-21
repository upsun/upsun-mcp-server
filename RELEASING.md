# Releasing

Releases are tagged `vX.Y.Z`, published as GitHub releases, and deployed to
Upsun production by hand. Staging follows `main`: it gets the newest commit of
`main` that passed CI, so it can skip a commit that a newer one follows.
These steps are written for a maintainer or a coding agent to follow.

## 1. Choose the version

List the changes since the last release:

```bash
git fetch origin --tags
PREV=$(git describe --tags --abbrev=0 origin/main)
git log --no-merges --format='%h %s' "$PREV..origin/main" -- upsun-mcp/
```

Before 1.0, breaking changes and new features bump the minor version, and fixes
bump the patch version. Changes outside `upsun-mcp/` don't need a release.

## 2. Open the release PR

From a branch off `origin/main`:

```bash
cd upsun-mcp && npm version X.Y.Z --no-git-tag-version
```

This updates `package.json` and `package-lock.json`. Commit them as
`chore: release vX.Y.Z` and open a PR with that title. The PR description holds
the draft release notes:

- Sections, in order and only when non-empty: **Breaking changes**, **Features**,
  **Fixes**, **Configuration**.
- One line per user-visible change, linking its PR or commit. Merge similar
  changes, and leave out internal refactors, tests, CI and dependency bumps
  unless users notice them.
- Under **Breaking changes**, say what users must do.
- Under **Configuration**, list new, removed or changed environment variables
  and defaults.

## 3. Tag and publish

After the release PR merges, save the release notes from its description to
`notes.md`, then tag the merge commit and publish:

```bash
git fetch origin
git tag -a vX.Y.Z -m vX.Y.Z <merge-commit>
git push origin vX.Y.Z
gh release create vX.Y.Z --title vX.Y.Z --notes-file notes.md
```

## 4. Deploy

The server runs on an Upsun project with two environments:

- `main`: production at `https://mcp.upsun.com/`, with Upsun Auth at
  `auth.upsun.com`. It uses manual deployments: a push builds the release, and
  `upsun environment:deploy` makes it live. It deploys with the rolling
  strategy, which needs the project's maintenance window to be set.
- `staging`: a child of `main` at `https://mcp.upsun.plat.farm/`, with the
  staging Auth at `auth.upsun.plat.farm`. It uses manual deployments too. After
  each successful CI run of a push to `main`, the `Deploy staging` workflow
  pushes the newest commit of `main` that passed CI to it, then deploys it with
  the rolling strategy, or with stop-start when the rolling deployment fails.
  The workflow uses the `STAGING_UPSUN_TOKEN` repository secret: an Upsun API
  token of a maintainer. The token has all the access of that maintainer,
  production included, so rotate it when the maintainer changes. Staging is
  never paused.

1. Make sure that staging runs the release, so that the staging checks test
   the commit that goes to production. From the merge of the release PR until
   production runs the release, merge nothing else into `main`: the
   `Deploy staging` workflow would push it to staging. The staging commit must
   be the release PR's merge commit, and the last staging deployment must have
   succeeded. The staging commit changes on a push even when the deployment
   then fails, so check both:

   ```bash
   git fetch origin --tags
   test "$(upsun environment:info -p <project-id> -e staging head_commit)" \
     = "$(git rev-parse 'vX.Y.Z^{commit}')" && echo "staging runs the release"
   upsun environment:info -p <project-id> -e staging \
     deployment_state.last_deployment_successful
   ```

   The second command must print `true`. If staging runs a later commit of
   `main`, stop, and release that commit as a new version from "1. Choose the
   version".

2. Smoke-test staging: check the OAuth metadata at
   `/.well-known/oauth-authorization-server`, then connect an MCP client and
   call the tools the release changed.

   Run the end-to-end suite (see "End-to-end tests" in `README.md`) against
   staging. A failure stops the release. On staging, the Observability and
   profiling endpoints fail, so `MCP_E2E_SKIP_OBSERVABILITY=1` skips them,
   with the log tools:

   The staging fixture is the `mcp-e2e-fixture` project in your own staging
   organization. The weekly staging reset deletes it; the setup script finds
   it, or creates it again, and prints its ID:

   ```bash
   (cd upsun-mcp && MCP_E2E_ORGANIZATION=<your-staging-org> MCP_E2E_REGION=<region> npm run test:e2e:setup)
   (cd upsun-mcp && MCP_E2E_SKIP_OBSERVABILITY=1 MCP_E2E_PROJECT=<staging-fixture> npm run test:e2e)
   ```

3. Add the project's Git remote once:

   ```bash
   git remote add upsun "$(upsun project:info -p <project-id> git)"
   ```

4. Deploy the tag to production without downtime:

   ```bash
   git fetch origin --tags
   git push upsun vX.Y.Z^{commit}:refs/heads/main
   upsun environment:deploy -p <project-id> -e main --strategy=rolling
   ```

   Repeat the checks on `https://mcp.upsun.com/`, and run the end-to-end
   suite against production. It is the only run of the log, Observability and
   profiling tools against a real pipeline. Read the list of skipped cases:
   each one is a tool that the run did not check.

   The production fixture is the `mcp-e2e-fixture` project in the
   `upsun-internal` organization. The setup script prints its ID, and
   deploys the fixture app to it again. It does not create this project:
   when it is gone, create it as "End-to-end tests" in `README.md` says.

   ```bash
   (cd upsun-mcp && MCP_E2E_TARGET=production npm run test:e2e:setup)
   (cd upsun-mcp && MCP_E2E_TARGET=production MCP_E2E_PROJECT=<production-fixture> npm run test:e2e)
   ```

   If the run fails, deploy the previous release `vA.B.C` to production again:

   ```bash
   git push --force upsun vA.B.C^{commit}:refs/heads/main
   upsun environment:deploy -p <project-id> -e main --strategy=rolling
   ```

Configuration comes from code defaults in `upsun-mcp/src/core/config.ts`, with
overrides in Upsun environment variables. Check those variables when a release
changes a setting.
