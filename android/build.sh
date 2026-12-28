#!/usr/bin/env bash
# Builds the Android shell around the dashboard into android/build/server-live.apk.
set -euo pipefail

ANDROID_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$ANDROID_DIR")"
OUT="$ANDROID_DIR/build"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
TOOLS="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-36/android.jar"
# Release builds set KEYSTORE, KEY_ALIAS, KEYSTORE_PASSWORD and KEY_PASSWORD. Without them the debug key
# signs. The passwords reach apksigner through the environment, never on its command line.
KEYSTORE="${KEYSTORE:-$HOME/.android/debug.keystore}"
export KEYSTORE_PASSWORD="${KEYSTORE_PASSWORD:-android}"
export KEY_PASSWORD="${KEY_PASSWORD:-$KEYSTORE_PASSWORD}"
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-1.0}"

rm -rf "$OUT"
mkdir -p "$OUT/assets/web/assets/fonts" "$OUT/res/drawable-nodpi" "$OUT/classes" "$OUT/dex"

cp "$ROOT"/{index.html,theme.css,styles.css,nowplaying.css,app.js,nowplaying.js,printmodel.js,data.js,live.js,manifest.json} "$OUT/assets/web/"
cp -R "$ROOT"/assets/. "$OUT/assets/web/assets/"

sed -i "s|<meta name=\"server-live-api\" content=\"\">|<meta name=\"server-live-api\" content=\"${SERVER_LIVE_API:-./}\">|" "$OUT/assets/web/index.html"
grep -q 'name="server-live-api" content="[^"]' "$OUT/assets/web/index.html"

cp -R "$ANDROID_DIR/res/." "$OUT/res/"
cp "$ROOT/assets/icon-512.png" "$OUT/res/drawable-nodpi/ic_launcher.png"

"$TOOLS/aapt2" compile --dir "$OUT/res" -o "$OUT/resources.zip"
"$TOOLS/aapt2" link \
  -o "$OUT/unsigned.apk" \
  -I "$PLATFORM" \
  -A "$OUT/assets" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  --min-sdk-version 30 \
  --target-sdk-version 36 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --proguard "$OUT/manifest-rules.pro" \
  "$OUT/resources.zip"

javac -proc:none -source 11 -target 11 -Xlint:-options \
  -classpath "$PLATFORM" \
  -d "$OUT/classes" \
  $(find "$ANDROID_DIR/src" -name '*.java')
# R8 shrinks and optimizes the code. aapt2's rules keep every class the manifest names.
java -cp "$TOOLS/lib/d8.jar" com.android.tools.r8.R8 --release --min-api 30 --lib "$PLATFORM" \
  --pg-conf "$OUT/manifest-rules.pro" --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')

(cd "$OUT/dex" && zip -q "$OUT/unsigned.apk" classes.dex)
"$TOOLS/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "${KEY_ALIAS:-androiddebugkey}" \
  --ks-pass env:KEYSTORE_PASSWORD \
  --key-pass env:KEY_PASSWORD \
  --out "$OUT/server-live.apk" \
  "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$OUT/server-live.apk"
echo "$OUT/server-live.apk"
