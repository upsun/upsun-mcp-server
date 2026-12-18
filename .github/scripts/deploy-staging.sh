#!/usr/bin/env bash
# Pushes the newest commit of origin/main with a successful CI/CD Pipeline run to the staging environment.
# The concurrency group cancels a pending run, and CI runs of main can finish out of order,
# so the commit of the triggering event is not always the newest one that passed CI.
set -euo pipefail

: "${UPSUN_PROJECT:?UPSUN_PROJECT must be set}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

gh run list --workflow ci.yml --branch main --event push --status success --limit 50 \
  --json headSha --jq '.[].headSha' > "$work/passed"
git rev-list --first-parent origin/main > "$work/main"
target="$(grep -Fx -m1 -f "$work/passed" "$work/main" || true)"
if [ -z "$target" ]; then
  echo "::error::No commit of origin/main has a successful CI/CD Pipeline run."
  exit 1
fi

staging_head="$(upsun environment:info head_commit --environment staging --project "$UPSUN_PROJECT")"
set +e
git merge-base --is-ancestor "$target" "$staging_head"
contained=$?
set -e
case "$contained" in
  0)
    # head_commit moves on a push even when the deployment then fails, so a re-run must not report success.
    deployed="$(upsun environment:info deployment_state.last_deployment_successful --environment staging --project "$UPSUN_PROJECT")"
    if [ "$deployed" != "true" ]; then
      echo "::error::Staging runs $staging_head, which contains $target, but its last deployment failed: redeploy staging."
      exit 1
    fi
    echo "::notice::Staging runs $staging_head, which contains $target: nothing to push."
    exit 0
    ;;
  1) ;;
  *)
    echo "::error::Cannot compare $target with the staging commit $staging_head."
    exit 1
    ;;
esac
upsun push "$target" --target staging --project "$UPSUN_PROJECT" --wait
