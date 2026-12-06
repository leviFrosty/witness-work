#!/usr/bin/env bash
# Ship the current commit to the WitnessWork Beta app (internal TestFlight).
#
# Publishes a Hot Updater bundle to the `beta` channel when HEAD's native fingerprint
# and marketing version both match the latest TestFlight beta build; otherwise builds
# locally and uploads a new TestFlight build (including after a release version bump).
# Waits first for the Beta API (api-beta.witnesswork.app) to serve main's services/api
# (scripts/release-api.sh --env beta), and deploys the web beta
# (beta.app.witnesswork.app). Run for every push to main by the Beta ship
# workflow, on one of our own Macs (.github/workflows/beta-ship.yml).
#
# Usage: scripts/build-beta.sh [--mode auto|ota|native] [--interactive] [--dry-run]
#   --mode         auto (default) picks OTA vs native from the fingerprint and version.
#   --interactive  Let EAS prompt (Apple login for first-time signing setup).
#   --dry-run      Report the chosen mode and pending API release without shipping anything.
set -euo pipefail
cd "$(dirname "$0")/.."

MODE=auto
INTERACTIVE=false
DRY_RUN=false
while [ $# -gt 0 ]; do
  case "$1" in
    --mode)
      MODE=${2:-}
      shift 2
      ;;
    --interactive)
      INTERACTIVE=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --)
      shift
      ;;
    *)
      echo "error: unknown argument $1" >&2
      exit 2
      ;;
  esac
done
case "$MODE" in auto | ota | native) ;; *)
  echo "error: --mode must be auto, ota or native" >&2
  exit 2
  ;;
esac

START_TIME=$SECONDS
format_duration() {
  local total=$1
  echo "$((total / 60))m $((total % 60))s"
}

# One beta build per machine: parallel worktrees would race on EAS build
# numbers and saturate the Mac.
LOCK_DIR="${TMPDIR:-/tmp}/witnesswork-beta-build.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  HOLDER=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
  if [ -n "$HOLDER" ] && kill -0 "$HOLDER" 2>/dev/null; then
    echo "error: another beta build is running (pid $HOLDER, $(cat "$LOCK_DIR/source" 2>/dev/null))" >&2
    exit 1
  fi
  rm -rf "$LOCK_DIR"
  mkdir "$LOCK_DIR"
fi
echo $$ >"$LOCK_DIR/pid"
pwd >"$LOCK_DIR/source"
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$LOCK_DIR" "$TMP_DIR"' EXIT

# Builds ship committed code only, so the reported commit is what testers run.
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "error: uncommitted changes to tracked files; commit them first" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi

pnpm sync:widget-shared >/dev/null
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "error: widget shared sources were out of sync; commit the changes from pnpm sync:widget-shared" >&2
  exit 1
fi

# .env.beta is gitignored, so worktrees fall back to the main checkout's copy.
ENV_FILE=.env.beta
if [ ! -f "$ENV_FILE" ]; then
  MAIN_CHECKOUT=$(git worktree list --porcelain | awk 'NR == 1 { print $2 }')
  ENV_FILE="$MAIN_CHECKOUT/.env.beta"
fi
if [ ! -f "$ENV_FILE" ]; then
  echo "error: .env.beta not found here or in the main checkout (see docs/build.md)" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
# Public update client configuration may be kept in the local override.
if [ -f "${ENV_FILE}.local" ]; then source "${ENV_FILE}.local"; fi
if [ "$ENV_FILE" != .env.beta ] && [ -f .env.beta.local ]; then source .env.beta.local; fi
set +a
# Without the key the Beta paywall can't load and nothing else fails loudly.
if [ -z "${EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY:-}" ]; then
  echo "error: EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY is empty in $ENV_FILE (see docs/build.md → Beta builds)" >&2
  exit 1
fi
# The shell environment is the single source of truth: never let Expo merge
# the development .env into a beta bundle.
export APP_VARIANT=beta EXPO_NO_DOTENV=1 NODE_ENV=production

# asc resolves the App Store Connect app from its exact bundle id.
APP_ID=com.leviwilkerson.jwtimebeta
BRANCH=$(git rev-parse --abbrev-ref HEAD)
SHA=$(git rev-parse --short HEAD)
SUBJECT=$(git log -1 --format=%s)
APP_VERSION=$(node -p "require('./package.json').version")

RUNTIME=$(node scripts/ota-fingerprint.mjs ios)
echo "Commit:   $BRANCH @ $SHA — $SUBJECT"
echo "Version:  $APP_VERSION"
echo "Runtime:  $RUNTIME"

# The latest beta build records its runtime in its What to Test notes, and its
# marketing version on its preReleaseVersion. Both must match for an automatic
# OTA; a release version bump cuts a new full native TestFlight build instead.
LATEST_RUNTIME=$(asc builds test-notes view --app "$APP_ID" --latest --exclude-expired --locale en-US --output json 2>/dev/null |
  node scripts/lib/beta-mode.mjs parse-runtime || true)
LATEST_VERSION=$(asc builds pre-release-version view --app "$APP_ID" --latest --exclude-expired --output json 2>/dev/null |
  node scripts/lib/beta-mode.mjs parse-version || true)
echo "Latest TestFlight version: ${LATEST_VERSION:-none}"
echo "Latest TestFlight runtime: ${LATEST_RUNTIME:-none}"

RESOLVED=$(node scripts/lib/beta-mode.mjs resolve "$MODE" "$RUNTIME" "$LATEST_RUNTIME" "$APP_VERSION" "$LATEST_VERSION")
read -r MODE MODE_REASON <<<"$RESOLVED"
echo "Mode:     $MODE ($MODE_REASON)"

# Beta calls the Beta API, which the API deploy workflow deploys from main.
# Wait for it, so the backend is live before the app that needs it.
API_ARGS=(--env beta)
[ "$DRY_RUN" = true ] && API_ARGS+=(--dry-run)
scripts/release-api.sh "${API_ARGS[@]}"

# The web beta ships the same commit (docs/web-hosting.md). It runs after the
# phone build, so a web failure never holds back the phone's Beta.
ship_web() {
  # A web build refreshes its Help Center from the beta profile's site first
  # (scripts/web.mjs) and fails without it. When that site doesn't answer,
  # skip the web beta rather than fail a Beta whose phone build has shipped.
  local manifest
  manifest=$(node -p "require('./config/web-environments.json').beta.helpManifest")
  if ! curl -fsS -o /dev/null --max-time 20 "$manifest"; then
    echo "WEB_RESULT target=beta status=skipped reason=help-center-unreachable"
    return 0
  fi
  local flag=
  [ "$DRY_RUN" = true ] && flag=--dry-run
  # The frames the web beta embeds (maps, Turnstile) ship from the same commit.
  # Their deploys refuse a checkout that main has already moved past; the next
  # ship covers that, so a refusal doesn't fail this one.
  if [ "$DRY_RUN" = false ]; then
    node scripts/web-maps.mjs deploy beta || echo "WEB_RESULT target=beta frame=maps status=skipped"
    node scripts/web-verify.mjs deploy beta || echo "WEB_RESULT target=beta frame=verify status=skipped"
  fi
  if node scripts/web-host.mjs deploy beta ${flag:+"$flag"}; then
    [ "$DRY_RUN" = true ] && echo "WEB_RESULT target=beta status=planned"
    return 0
  fi
  echo "WEB_RESULT target=beta status=failed" >&2
  return 1
}

if [ "$DRY_RUN" = true ]; then
  ship_web || true
  echo "BETA_RESULT mode=$MODE reason=$MODE_REASON sha=$SHA version=$APP_VERSION runtime=$RUNTIME dry_run=true"
  exit 0
fi

if [ "$MODE" = ota ]; then
  node scripts/ota.mjs beta ios --message "$BRANCH@$SHA: $SUBJECT"
  WEB_OK=true
  ship_web || WEB_OK=false

  echo
  echo "──────────────────────────────────────────"
  echo "  Beta update published"
  echo "  Commit:   $BRANCH @ $SHA"
  echo "  Runtime:  $RUNTIME"
  echo "  Channel:  beta (Cloudflare)"
  echo "  Let the download finish, then relaunch Beta, or use Check for update to apply it now."
  echo "  Duration: $(format_duration $((SECONDS - START_TIME)))"
  echo "──────────────────────────────────────────"
  echo "BETA_RESULT mode=ota sha=$SHA runtime=$RUNTIME channel=beta"
  [ "$WEB_OK" = true ] || exit 1
  exit 0
fi

IPA=./build-beta.ipa
NON_INTERACTIVE=--non-interactive
[ "$INTERACTIVE" = true ] && NON_INTERACTIVE=
rm -f "$IPA"
eas build -p ios --profile beta --local $NON_INTERACTIVE --output "$IPA"

unzip -o -q "$IPA" 'Payload/*.app/Info.plist' -d "$TMP_DIR"
APP_DIR=$(find "$TMP_DIR/Payload" -maxdepth 1 -name '*.app' | head -n 1)
VERSION=$(plutil -extract CFBundleShortVersionString raw "$APP_DIR/Info.plist")
BUILD=$(plutil -extract CFBundleVersion raw "$APP_DIR/Info.plist")
BUILT_RUNTIME=$(plutil -extract HOT_UPDATER_FINGERPRINT_HASH raw "$APP_DIR/Info.plist")
BUILT_CHANNEL=$(plutil -extract HOT_UPDATER_CHANNEL raw "$APP_DIR/Info.plist")
if [ "$BUILT_CHANNEL" != beta ]; then
  echo "error: Beta build has update channel $BUILT_CHANNEL; refusing upload" >&2
  exit 1
fi
if [ "$BUILT_RUNTIME" != "$RUNTIME" ]; then
  echo "warning: built runtime $BUILT_RUNTIME differs from local fingerprint $RUNTIME; recording the built one" >&2
fi

NOTES="$BRANCH @ $SHA
$SUBJECT

Hot Updater runtime: $BUILT_RUNTIME"

echo "Uploading $IPA to App Store Connect (app $APP_ID)..."
asc builds upload --app "$APP_ID" --ipa "$IPA" --test-notes "$NOTES" --locale en-US --wait --output json >"$TMP_DIR/upload.json"
WEB_OK=true
ship_web || WEB_OK=false

echo
echo "──────────────────────────────────────────"
echo "  Beta build uploaded to TestFlight"
echo "  Commit:   $BRANCH @ $SHA"
echo "  Version:  $VERSION ($BUILD)"
echo "  Runtime:  $BUILT_RUNTIME"
echo "  Duration: $(format_duration $((SECONDS - START_TIME)))"
echo "──────────────────────────────────────────"
echo "BETA_RESULT mode=native sha=$SHA version=$VERSION build=$BUILD runtime=$BUILT_RUNTIME"
[ "$WEB_OK" = true ] || exit 1
