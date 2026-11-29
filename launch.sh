#!/bin/bash
# מפעיל את Sagiv Roth Video Creator: מתעדכן אוטומטית מ-GitHub ואז פותח את התוכנה.
# נקרא מהקיצור "Sagiv Roth Video Creator" בתיקיית Applications.
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
# רץ מעותק זמני: git pull עלול לשנות את הקובץ הזה באמצע הריצה
if [ -z "$CR_LAUNCH_COPY" ]; then
  SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
  cp "$0" /tmp/cr-launch.sh
  CR_LAUNCH_COPY=1 exec bash /tmp/cr-launch.sh "$SRC_DIR"
fi
DIR="$1"
cd "$DIR" || exit 1
LOG="$DIR/.launch.log"
exec >"$LOG" 2>&1
echo "launch $(date)"

fetch_electron() {
  # מוריד את Electron ישירות מ-GitHub ופותח עם ditto (שומר על ה-symlinks של ה-Framework)
  local E="$1/node_modules/electron" V A
  V=$(node -p "require('$E/package.json').version") || return 1
  A=$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64)
  rm -rf "$E/dist" && mkdir -p "$E/dist"
  curl -fL --progress-bar -o /tmp/cr-electron.zip "https://github.com/electron/electron/releases/download/v$V/electron-v$V-darwin-$A.zip" &&
    ditto -xk /tmp/cr-electron.zip "$E/dist" &&
    printf "Electron.app/Contents/MacOS/Electron" > "$E/path.txt"
  rm -f /tmp/cr-electron.zip
}

# 1. עדכון (אם אין אינטרנט – ממשיכים עם הגרסה הקיימת)
BEFORE=$(git rev-parse HEAD 2>/dev/null)
git -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=10 pull --ff-only --quiet || echo "update skipped"
AFTER=$(git rev-parse HEAD 2>/dev/null)
[ "$BEFORE" != "$AFTER" ] && echo "$AFTER" > "$DIR/.just-updated"

# 2. אם הרכיבים השתנו – מתקינים מחדש (נדיר)
LOCK_HASH=$(shasum package-lock.json 2>/dev/null | cut -d' ' -f1)
if [ ! -d node_modules ] || [ "$LOCK_HASH" != "$(cat .lock-hash 2>/dev/null)" ]; then
  npm install --no-audit --no-fund && echo "$LOCK_HASH" > .lock-hash
fi

# 2ב. גרסאות חדשות של npm חוסמות סקריפטי התקנה – לכן מורידים את Electron ו-ffmpeg בעצמנו אם חסרים
FW="$DIR/node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework"
if [ ! -e "$FW" ]; then
  echo "electron missing – downloading"
  fetch_electron "$DIR"
fi
if [ ! -x node_modules/ffmpeg-static/ffmpeg ]; then
  echo "ffmpeg missing – downloading"
  node node_modules/ffmpeg-static/install.js
fi

# 3. פתיחה ישירה של ה-Electron של התוכנה.
#    (לא דרך "open -a": אם מותקן במחשב Electron אחר – מק עלול לפתוח אותו במקום)
ELECTRON_BIN="$DIR/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
echo "version $(git log -1 --format=%h 2>/dev/null)"
if pgrep -f "$ELECTRON_BIN" >/dev/null; then
  echo "already running – the app will show its window"
fi
nohup "$ELECTRON_BIN" "$DIR" >>"$LOG" 2>&1 &
sleep 5
echo "running after: $(pgrep -f "$ELECTRON_BIN" | tr '\n' ' ')"

# 4. שינוי שם הקיצור ב-Applications (פעם אחת, אחרי שהתוכנה קיבלה שם חדש)
OLD_APPLET="/Applications/Leadschool Videos Creator.app"
NEW_APPLET="/Applications/Sagiv Roth Video Creator.app"
if [ -d "$OLD_APPLET" ] && [ ! -d "$NEW_APPLET" ]; then
  printf 'do shell script "/bin/bash \x27%s/launch.sh\x27 > /dev/null 2>&1 &"\n' "$DIR" > /tmp/cr-applet.applescript
  osacompile -o "$NEW_APPLET" /tmp/cr-applet.applescript && rm -rf "$OLD_APPLET" && echo "renamed shortcut"
  rm -f /tmp/cr-applet.applescript
fi
