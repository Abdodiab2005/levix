#!/usr/bin/env bash
# Keep Gitleaks exit status while printing only safe finding metadata.
# Never print or upload raw reports, which may contain source excerpts.
set -euo pipefail

: "${GITLEAKS_IMAGE:?GITLEAKS_IMAGE must be set}"
root="$(git rev-parse --show-toplevel)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/report"

case "${1:-}" in
  source)
    mkdir "$work/source"
    git -C "$root" archive HEAD | tar -xf - -C "$work/source"
    scan_root="$work/source"
    args=(dir)
    ;;
  introduced)
    scan_root="$root"
    if [[ "${BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] && git -C "$root" cat-file -e "$BASE_SHA^{commit}" 2>/dev/null; then
      range="$BASE_SHA..${GITHUB_SHA:?GITHUB_SHA must be set}"
    else
      range="${GITHUB_SHA:?GITHUB_SHA must be set}"
    fi
    # A newly pushed release tag has an all-zero before SHA. Only use an
    # earlier stable tag reachable from this release; otherwise scan the
    # full reachable history as before. The tracked-source scan is separate.
    if [[ "$range" == "$GITHUB_SHA" && "${GITHUB_REF_TYPE:-}" == "tag" &&
          "${GITHUB_REF_NAME:-}" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      current_ref="refs/tags/$GITHUB_REF_NAME"
      head="$(git -C "$root" rev-parse --verify "$GITHUB_SHA^{commit}")"
      if [[ "$(git -C "$root" rev-parse --verify "$current_ref^{commit}")" == "$head" ]]; then
        seen_current=false
        while IFS= read -r ref; do
          if [[ "$ref" == "$current_ref" ]]; then
            seen_current=true
            continue
          fi
          if [[ "$seen_current" != true || ! "$ref" =~ ^refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
            continue
          fi
          previous="$(git -C "$root" rev-parse --verify "$ref^{commit}")"
          if [[ "$previous" != "$head" ]]; then
            range="$previous..$head"
            echo "Scanning release commits since ${ref#refs/tags/}."
            break
          fi
        done < <(git -C "$root" for-each-ref --merged="$head" --sort=-version:refname \
          --format="%(refname)" refs/tags)
      fi
    fi
    args=(git "--log-opts=$range")
    ;;
  history)
    scan_root="$root"
    args=(git "--log-opts=--all")
    ;;
  *)
    echo "Usage: $0 {source|introduced|history}" >&2
    exit 2
    ;;
esac

status=0
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$scan_root:/scan:ro" -v "$work/report:/report" "$GITLEAKS_IMAGE" \
  "${args[@]}" --redact=100 --report-format=json --report-path=/report/findings.json /scan || status=$?

if [[ -s "$work/report/findings.json" ]]; then
  echo "Gitleaks finding locations (no secret or matched source content):"
  jq -c '.[] | {rule: .RuleID, file: .File, startLine: .StartLine, endLine: .EndLine, commit: .Commit}' \
    "$work/report/findings.json"
elif (( status != 0 )); then
  echo "Scanner failed without producing a findings report." >&2
fi
exit "$status"
