#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-/tmp/android-sdk}"
export PATH="/tmp/gradle-dl/gradle-8.7/bin:$ANDROID_HOME/platform-tools:$PATH"

cd "$ROOT"
npm run build
rm -rf "$ROOT/android/app/src/main/assets/www"
mkdir -p "$ROOT/android/app/src/main/assets/www"
cp -R "$ROOT/dist/." "$ROOT/android/app/src/main/assets/www/"

STORE="${RAKEGAUGE_STORE_FILE:-$HOME/.rakegauge/rakegauge-release.jks}"
if [[ ! -f "$STORE" ]]; then
  mkdir -p "$(dirname "$STORE")"
  keytool -genkeypair -keystore "$STORE" -alias rakegauge -keyalg RSA -keysize 2048 -validity 3650 \
    -storepass "${RAKEGAUGE_STORE_PASSWORD:-rakegauge-local}" \
    -keypass "${RAKEGAUGE_KEY_PASSWORD:-rakegauge-local}" \
    -dname "CN=RakeGauge, OU=Inspection, O=RakeGauge, L=Local, ST=NA, C=US"
fi

export RAKEGAUGE_STORE_FILE="$STORE"
export RAKEGAUGE_STORE_PASSWORD="${RAKEGAUGE_STORE_PASSWORD:-rakegauge-local}"
export RAKEGAUGE_KEY_ALIAS="${RAKEGAUGE_KEY_ALIAS:-rakegauge}"
export RAKEGAUGE_KEY_PASSWORD="${RAKEGAUGE_KEY_PASSWORD:-rakegauge-local}"

printf 'sdk.dir=%s\n' "$ANDROID_HOME" > "$ROOT/android/local.properties"
cd "$ROOT/android"
gradle :app:assembleRelease --offline || gradle :app:assembleRelease

APK="$ROOT/android/app/build/outputs/apk/release/app-release.apk"
"$ANDROID_HOME/build-tools/34.0.0/apksigner" verify --verbose "$APK"
mkdir -p /opt/cursor/artifacts
cp "$APK" /opt/cursor/artifacts/RakeGauge-3.0.0-release.apk
echo "APK $APK"
echo "ARTIFACT /opt/cursor/artifacts/RakeGauge-3.0.0-release.apk"
