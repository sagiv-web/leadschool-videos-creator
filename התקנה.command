#!/bin/bash
# התקנה חד-פעמית של Leadschool Videos Creator עם עדכונים אוטומטיים מ-GitHub.
# אחרי ההתקנה: פותחים את "Leadschool Videos Creator" מתיקיית Applications – והיא מתעדכנת לבד בכל פתיחה.
set -e
REPO="sagiv-web/leadschool-videos-creator"
DEST="$HOME/LeadschoolVideosCreator"
echo "🎬 התקנת Leadschool Videos Creator"
echo

# 1. Homebrew
if [ -x /opt/homebrew/bin/brew ]; then eval "$(/opt/homebrew/bin/brew shellenv)"; fi
if ! command -v brew >/dev/null 2>&1; then
  echo "📦 מתקין Homebrew (יבקש את סיסמת המחשב – זה תקין)..."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  eval "$(/opt/homebrew/bin/brew shellenv)"
fi

# 2. כלים: Node.js, GitHub, תמלול
for pkg in node gh whisper-cpp; do
  case $pkg in
    node) cmd=npm ;; gh) cmd=gh ;; whisper-cpp) cmd=whisper-cli ;;
  esac
  if ! command -v $cmd >/dev/null 2>&1; then echo "📦 מתקין $pkg..."; brew install $pkg; fi
done

# 3. התחברות ל-GitHub (פעם אחת – נפתח דפדפן לאישור)
if ! gh auth status >/dev/null 2>&1; then
  echo "🔑 מתחבר ל-GitHub – יופיע קוד, העתק אותו ואשר בדפדפן שייפתח"
  gh auth login --hostname github.com --git-protocol https --web
fi
gh auth setup-git

# 4. הורדת התוכנה (או עדכון אם כבר קיימת)
if [ -d "$DEST/.git" ]; then
  echo "🔄 מעדכן..."; git -C "$DEST" pull --ff-only
else
  echo "⬇️  מוריד את התוכנה..."; gh repo clone "$REPO" "$DEST"
fi
cd "$DEST"
npm install --no-audit --no-fund
# npm חדש חוסם סקריפטי התקנה – מורידים את Electron ו-ffmpeg ישירות
FW="node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework"
[ -e "$FW" ] || { rm -rf node_modules/electron/dist; node node_modules/electron/install.js; }
[ -x node_modules/ffmpeg-static/ffmpeg ] || node node_modules/ffmpeg-static/install.js
shasum package-lock.json | cut -d' ' -f1 > .lock-hash
chmod +x launch.sh

# 5. מודל עברית לתמלול (פעם אחת, ~1.6GB)
MODEL_DIR="$HOME/Library/Application Support/Leadschool Videos Creator/models"
OLD_MODEL="$HOME/Library/Application Support/Course Recorder/models/ggml-he.bin"
MODEL="$MODEL_DIR/ggml-he.bin"
mkdir -p "$MODEL_DIR"
# מודל שכבר ירד בגרסה הקודמת (Course Recorder) – מעבירים במקום להוריד שוב
if [ ! -f "$MODEL" ] && [ -f "$OLD_MODEL" ]; then mv "$OLD_MODEL" "$MODEL"; fi
if [ ! -f "$MODEL" ]; then
  echo "⬇️  מוריד מודל עברית (~1.6GB – כמה דקות)..."
  if ! curl -fL --progress-bar -o "$MODEL.part" "https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ggml/resolve/main/ggml-model.bin"; then
    curl -fL --progress-bar -o "$MODEL.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin"
  fi
  mv "$MODEL.part" "$MODEL"
fi

# 6. קיצור ב-Applications (מחליף את הגרסה הישנה שנבנתה בהתקנות הקודמות)
APP="/Applications/Leadschool Videos Creator.app"
rm -rf "$APP" "/Applications/Course Recorder.app"
cat > /tmp/cr-launcher.applescript <<EOF
do shell script "/bin/bash '$DEST/launch.sh' > /dev/null 2>&1 &"
EOF
osacompile -o "$APP" /tmp/cr-launcher.applescript
rm -f /tmp/cr-launcher.applescript

echo
echo "✅ מוכן! מעכשיו פותחים את Leadschool Videos Creator מתיקיית Applications (או מ-Spotlight)."
echo "   התוכנה בודקת עדכונים בכל פתיחה ומתעדכנת לבד."
open "$APP"
