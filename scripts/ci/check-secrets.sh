#!/bin/sh
# Secret / credential scan over the files git would publish (tracked + untracked-but-not-ignored).
# Fails (exit 1) when it finds:
#   1. a real env file, key, certificate or database dump that is not git-ignored
#   2. a non-empty secret in an env template (.env.example, .env.docker.example)
#   3. credentials that were hard-coded in this project before (demo / broker fallback passwords)
#   4. well-known token formats (private keys, AWS, GitHub, Slack, Google API keys)
#   5. "password|secret|token = '<literal>'" assignments outside the test fixtures
# Usage: sh scripts/ci/check-secrets.sh [repo-dir]      (run by the Jenkinsfile and before every push)
set -eu
cd "${1:-.}"

FILES=$(mktemp)
trap 'rm -f "$FILES"' EXIT
git ls-files -co --exclude-standard | grep -v -E '(^|/)(node_modules|\.next)/' > "$FILES" || true
fail=0
report() { echo "SECRET-SCAN: $1"; fail=1; }

# 1. Files that must never be published
bad_files=$(grep -E '(^|/)\.env($|\.)|\.(pem|key|p12|pfx|jks)$|\.sql(\.gz)?$|\.dump$|(^|/)backups/|(^|/)mosquitto/(passwd|acl)$' "$FILES" \
  | grep -v -E '(^|/)\.env\.(docker\.)?example$' || true)
[ -n "$bad_files" ] && report "files that must stay git-ignored:
$bad_files"

# 2. Env templates must ship with empty secret values
for t in $(grep -E '(^|/)\.env\.(docker\.)?example$' "$FILES" || true); do
  hits=$(grep -n -E '^[A-Z_]*(PASSWORD|SECRET|PASS|TOKEN|API_KEY)=[^<[:space:]]' "$t" || true)
  [ -n "$hits" ] && report "non-empty secret in template $t:
$hits"
done

# Content scan, binary files skipped (grep -I). NUL-separated names, so paths with spaces are safe.
scan() { # $1 = regex, $2 = file filter (regex on path, inverted), $3 = label
  out=$(grep -v -E "$2" "$FILES" | while IFS= read -r f; do [ -f "$f" ] && printf '%s\0' "$f"; done \
        | xargs -0 grep -I -n -E -- "$1" /dev/null 2>/dev/null || true)
  [ -n "$out" ] && report "$3:
$out"
  return 0
}

SELF='scripts/ci/check-secrets\.sh$|^docs/verification/'
PATCHES='(^|/)patches/[^/]*\.patch$'
# 3. Values that were hard-coded in this project before (they are public now: rotate if used anywhere)
scan 'AcousticDemo#2026|dev-backend-password|dev-simulator-password' "$SELF|$PATCHES" "previously hard-coded credential"
# 4. Well-known token formats
scan '-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}' "$SELF" "token or private key"
# 5. Literal secrets assigned in code (test fixtures and docs are excluded; they hold policy-test values)
ASSIGN='([Pp]assword|PASSWORD|[Pp]asswd|[Ss]ecret|SECRET|[Tt]oken|TOKEN|[Aa]pi_?[Kk]ey|API_?KEY)["'"'"']?([[:space:]]*=|:)[[:space:]]*["'"'"'][^"'"'"' $<{]{8,}["'"'"']'
scan "$ASSIGN" "$SELF|$PATCHES|(^|/)tests/|\.md$|\.test\.ts$|\.spec\.ts$|package-lock\.json$" "literal secret assignment"

# Patch files: only the lines a patch ADDS can introduce a secret (removed lines are the clean-up).
for p in $(grep -E "$PATCHES" "$FILES" || true); do
  added=$(grep -n '^+' "$p" | grep -v -E '^[0-9]+:\+\+\+ ' \
    | grep -E "AcousticDemo#2026|dev-backend-password|dev-simulator-password|-----BEGIN [A-Z ]*PRIVATE KEY-----|$ASSIGN" || true)
  [ -n "$added" ] && report "secret added by patch $p:
$added"
done

if [ "$fail" -ne 0 ]; then
  echo "SECRET-SCAN: FAILED - move the value to .env / Jenkins credentials and rotate it."
  exit 1
fi
echo "SECRET-SCAN: OK ($(wc -l < "$FILES" | tr -d ' ') files checked)"
