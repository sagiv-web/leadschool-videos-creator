#!/bin/bash
# מפעיל את Leadschool Videos Creator: מתעדכן אוטומטית מ-GitHub ואז פותח את התוכנה.
# נקרא מהקיצור "Leadschool Videos Creator" בתיקיית Applications.
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR" || exit 1
LOG="$DIR/.launch.log"
exec >"$LOG" 2>&1
echo "launch $(date)"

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
  rm -rf node_modules/electron/dist "$HOME/Library/Caches/electron"
  node node_modules/electron/install.js
fi
if [ ! -x node_modules/ffmpeg-static/ffmpeg ]; then
  echo "ffmpeg missing – downloading"
  node node_modules/ffmpeg-static/install.js
fi

# 3. פתיחה דרך LaunchServices – כך מק משייך את ההרשאות לתוכנה עצמה ולא לקיצור.
#    אם התוכנה כבר פתוחה – מק פשוט מציג אותה.
ELECTRON_APP="$DIR/node_modules/electron/dist/Electron.app"
echo "version $(git log -1 --format=%h 2>/dev/null) | electron: $(ls -d "$ELECTRON_APP" 2>&1)"
echo "running before: $(pgrep -f "$ELECTRON_APP" | tr '\n' ' ')"
if ! open -a "$ELECTRON_APP" --args "$DIR"; then
  echo "open failed – starting directly"
  nohup "$ELECTRON_APP/Contents/MacOS/Electron" "$DIR" >>"$LOG" 2>&1 &
fi
sleep 4
RUNNING=$(pgrep -f "$ELECTRON_APP" | tr '\n' ' ')
echo "running after: $RUNNING"
# גיבוי: אם התוכנה לא נשארה פתוחה – מפעילים ישירות ושומרים כל הודעה ביומן
if [ -z "$RUNNING" ]; then
  echo "--- direct start ---"
  nohup "$ELECTRON_APP/Contents/MacOS/Electron" "$DIR" >>"$LOG" 2>&1 &
  sleep 6
  echo "running after direct: $(pgrep -f "$ELECTRON_APP" | tr '\n' ' ')"
fi
