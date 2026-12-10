#!/usr/bin/env bash
# Builds the Otodial Android APKs: call engine (Vite) -> Gradle debug + signed release.
# Signing: set OTODIAL_KEYSTORE_PROPS to a keystore.properties outside git
# (storeFile/storePassword/keyAlias/keyPassword), or provide android/keystore.properties (gitignored).
set -euo pipefail
cd "$(dirname "$0")"
if [[ -z "${JAVA_HOME:-}" || ! -x "${JAVA_HOME}/bin/java" ]]; then for j in /workspace/android-tools/jdk21 /usr/lib/jvm/java-21-openjdk-amd64; do [[ -x "$j/bin/java" ]] && { export JAVA_HOME="$j"; break; }; done; fi
export ANDROID_HOME="${ANDROID_HOME:-/workspace/android-tools/sdk}"
( cd ../frontend && npx vite build --config vite.engine.config.js --logLevel warn )
PROPS="${OTODIAL_KEYSTORE_PROPS:-}"
if [[ -n "$PROPS" && -f "$PROPS" ]]; then
  export OTODIAL_KEYSTORE_FILE="$(grep '^storeFile=' "$PROPS" | cut -d= -f2-)"
  export OTODIAL_KEYSTORE_PASSWORD="$(grep '^storePassword=' "$PROPS" | cut -d= -f2-)"
  export OTODIAL_KEY_ALIAS="$(grep '^keyAlias=' "$PROPS" | cut -d= -f2-)"
  export OTODIAL_KEY_PASSWORD="$(grep '^keyPassword=' "$PROPS" | cut -d= -f2-)"
fi
if [[ $# -eq 0 ]]; then set -- assembleDebug assembleRelease; fi
./gradlew --no-daemon "$@"
ls -la app/build/outputs/apk/*/*.apk
