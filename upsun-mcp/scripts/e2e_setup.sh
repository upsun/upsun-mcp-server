#!/usr/bin/env bash
# Finds or creates the fixture project of the e2e suite, then deploys the app of test/e2e/fixture-app to it,
# with a backup and basic auth. A rerun updates the same project.
set -euo pipefail

title=mcp-e2e-fixture

case "${MCP_E2E_TARGET:-staging}" in
  staging) default_cli=upsunstg default_org= issuer=https://auth.upsun.plat.farm ;;
  production) default_cli=upsun default_org=upsun-internal issuer=https://auth.upsun.com ;;
  *) echo "MCP_E2E_TARGET must be one of: staging, production" >&2; exit 1 ;;
esac
cli="${MCP_E2E_CLI:-$default_cli}"
org="${MCP_E2E_ORGANIZATION:-$default_org}"
if [[ -z "$org" ]]; then
  echo "Set MCP_E2E_ORGANIZATION to the organization name or ID" >&2
  exit 1
fi

# MCP_E2E_CLI can point to the other target, where the force-push below would overwrite the fixture.
if ! token="$("$cli" auth:token)"; then
  echo "$cli auth:token failed. Run: $cli login" >&2
  exit 1
fi
# A JSON parse error quotes its input, so hide the output of node: it could show a part of the token.
if ! cli_issuer="$(node -e '
  const payload = require("node:fs").readFileSync(0, "utf8").split(".")[1];
  console.log(JSON.parse(Buffer.from(payload, "base64url")).iss);
' <<<"$token" 2>/dev/null)"; then
  echo "$cli auth:token did not print a JWT access token" >&2
  exit 1
fi
if [[ "$cli_issuer" != "$issuer" ]]; then
  echo "$cli uses $cli_issuer, but the ${MCP_E2E_TARGET:-staging} target needs $issuer. Check MCP_E2E_CLI and MCP_E2E_TARGET." >&2
  exit 1
fi

app_src="$(cd "$(dirname "${BASH_SOURCE[0]}")/../test/e2e/fixture-app" && pwd)"

# --title is a case-insensitive search, so keep the exact matches only.
matches="$("$cli" project:list --org "$org" --title "$title" --refresh 1 --count 0 \
  --format tsv --columns id,title --no-header | awk -F'\t' -v t="$title" '$2 == t')"
if [[ "$(grep -c . <<<"$matches")" -gt 1 ]]; then
  echo "More than one project is named $title in $org; delete the extra ones:" >&2
  cut -f1 <<<"$matches" >&2
  exit 1
fi
project_id="$(cut -f1 <<<"$matches")"

if [[ -n "$project_id" ]]; then
  echo "Reused project $project_id" >&2
elif [[ "${MCP_E2E_TARGET:-staging}" != staging ]]; then
  # Only the weekly staging reset deletes the fixture; elsewhere a missing project is an error.
  echo "No project is named $title in $org. Create it once, as the README says:" >&2
  echo "  $cli project:create --org $org --region <region> --title $title --default-branch main --no-set-remote" >&2
  exit 1
else
  region="${MCP_E2E_REGION:?Set MCP_E2E_REGION to a region ID from: $cli api:curl /regions}"
  project_id="$("$cli" project:create --org "$org" --region "$region" --title "$title" \
    --default-branch main --no-set-remote --yes)"
  echo "Created project $project_id" >&2
fi
trap 'echo "Setup failed. Run the script again: it reuses project $project_id" >&2' ERR

app_dir="$(mktemp -d)"
trap 'rm -rf "$app_dir"' EXIT
# Only the tracked files: an untracked file would reach the shared fixture and change the commit.
git -C "$app_src" ls-files -z | tar -C "$app_src" --null -T - -cf - | tar -C "$app_dir" -xf -
git -C "$app_dir" init --quiet --initial-branch main
git -C "$app_dir" add --all
# Fixed author, committer and dates give the same commit for the same files, so a rerun pushes no change.
GIT_AUTHOR_DATE=2026-01-01T00:00:00Z GIT_COMMITTER_DATE=2026-01-01T00:00:00Z \
  git -C "$app_dir" -c user.name=mcp-e2e -c user.email=mcp-e2e@example.invalid \
  -c commit.gpgsign=false -c core.hooksPath=/dev/null commit --quiet --message "Minimal app for the MCP e2e fixture"

# Each run makes a new root commit, which is not a fast-forward of a changed app.
(cd "$app_dir" && "$cli" push main --target main --project "$project_id" --force --wait --yes)
# A rerun after a failed deployment pushes the same commit, so Git sees no change and deploys nothing.
if [[ "$("$cli" environment:info --project "$project_id" --environment main \
  deployment_state.last_deployment_successful)" != true ]]; then
  echo "The last deployment of main failed. Fix it, then run: $cli redeploy --project $project_id --environment main" >&2
  exit 1
fi
if [[ -z "$("$cli" backup:list --project "$project_id" --environment main --format tsv --columns id --no-header)" ]]; then
  "$cli" backup:create --project "$project_id" --environment main --wait --yes
fi
# The read-tool cases check that no tool sends this password; it must match FIXTURE_BASIC_AUTH.
"$cli" environment:http-access --project "$project_id" --environment main \
  --auth mcp-e2e:mcp-e2e-redaction-check --enabled 1 --wait --yes

echo "export MCP_E2E_PROJECT=$project_id"
