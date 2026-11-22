# Leadschool Videos Creator

Personal macOS (Apple Silicon M1) Electron app for Sagiv (שגיב): records screen + webcam bubble + mic for his digital course, saves automatically, and edits automatically. Reply to him in Hebrew. Everything must stay **free and local** – he explicitly does not want paid APIs (no OpenAI/Claude API calls inside the app).

## How he gets updates
- Code lives here; on his Mac it is cloned at `~/LeadschoolVideosCreator`.
- `/Applications/Leadschool Videos Creator.app` is a tiny osacompile applet that runs `launch.sh`.
- `launch.sh` (runs from a temp copy of itself) → `git pull` → `npm install` if the lockfile changed → makes sure Electron/ffmpeg binaries exist → starts the bundled Electron binary **directly** (not `open -a`: an old Electron v8 is installed on his Mac and LaunchServices opened it instead).
- So: push to `main` = he gets it on next app launch. Changes to `launch.sh` itself apply one launch later.
- New npm (Homebrew node) **blocks install scripts**, so `electron` and `ffmpeg-static` postinstall never run. `launch.sh`/`התקנה.command` download Electron directly from GitHub releases and unzip with `ditto -xk` (keeps framework symlinks).
- Bump `version` in package.json for user-visible changes (shown in the header; "✨ התוכנה עודכנה" banner appears after an update).

## Architecture (src/)
- `main.js` – windows (control, camera bubble, editors), IPC, recording session (chunks streamed to disk), cursor sampling for auto-zoom, single-instance lock.
- `control.html/js` – recorder UI. Pressing record asks **שיעור לקורס / רילס** and **מה מצלמים: מסך + אני / רק אני** (reel: 2-line title + layout cam/split). "רק אני" (`source: 'camera'`) records the webcam itself as the main video (no screen, no cursor zoom); `camera.mp4` is hard-linked to `recording.mp4` so reels use the cam layout. While "רק אני" is selected (and during that recording) the bubble window becomes a preview of the final frame (`bubble:update` with `frame: {aspect:'16:9'|'9:16', title, hint}`): 16:9 for a lesson, 9:16 center crop for a reel with the title and a caption-position hint; it goes back to the round bubble afterwards. The preview is mirrored like a selfie; the recording is not.
- `editor.html/js` – timeline editor (waveform, cut/delete, silence removal, undo), auto-edit status panel, reel creation from selection, caption/title editor modal. Opening an existing video asks course/reel and runs the same pipeline; outputs go to `<name> - עריכה/` next to the source.
- `instructions.js` – rule-based (no AI, stays free) parser for free-text Hebrew editing instructions → options (silence auto/tight/loose/off, fillers, captions on/off, highlight color, caption size, title, punch zooms, progress bar, voice enhancement, cursor zoom strength, layout, trim start/end). After recording (and after choosing an existing video) the editor shows "✨ איך לערוך?" with a textarea, quick chips and a live "הבנתי: …" preview, then calls `auto:start` with the text. Last instructions per mode are remembered in settings.
- `pipeline.js` – automatic editing after recording: silence detection (on RNNoise-denoised audio) → course: export final with audio enhancement + cursor zoom; reel: local transcription → captions → render.
- `reels.js` – 1080x1920 reel render: layouts cam/split/screen, varied punch zooms (cycle 1.0/1.12/1.04/1.16 + slow push-in), thin progress bar at the top edge, ASS captions with the spoken word highlighted in yellow, 10 ms audio fades at every cut, filler-word removal (אממ/אהה).
- Reels use tight jump cuts (`REEL_SILENCE` in pipeline.js: pauses > 0.35 s removed, 0.08 s pad); lessons keep 0.8 s / 0.2 s.
- Safe zones (IG/TikTok UI covers ~14% top, ~35% bottom, ~15% right): title MarginV 290, captions MarginV 720 (split: at the camera/screen seam), MarginL/R 90/150.
- `audio.js` – voice chain: highpass, RNNoise (`src/models/sh.rnnn`), gate, EQ, de-esser, compressor, limiter, two-pass linear loudnorm (−14 LUFS reels, −16 course).
- `zoom.js` – cursor-dwell detection (×1.8, smootherstep in/out, virtual camera that follows the cursor with a dead zone) + zoom graph. Recordings are kept at native resolution (≤3456 wide) so zooms stay sharp; the course export is scaled to ≤1920. Use scale(eval=frame)+**overlay** on a fixed canvas; `crop` does not follow mid-stream size changes (it zoomed to the top-left corner).
- `whisper.js` – local Hebrew transcription with Homebrew `whisper-cli` + ivrit-ai ggml model in `~/Library/Application Support/Leadschool Videos Creator/models/ggml-he.bin`.
- `ffmpeg.js` – ffmpeg helpers (h264_videotoolbox with libx264 fallback).

## Reel house style (from his sagiv-reels-edit skill)
Heebo 900 captions (white, black outline, pop-in `\fscx85\fscy85\t(0,80,\fscx100\fscy100)`), Heebo 800 title on a black box at the top, max 4 words / 20 chars per caption, no 1-word orphans, numbers as digits with ₪ (kept attached to the number), spell his name שגיב (fix סגיב). ASS styles use **Encoding -1** (auto base direction) – with 177/LTR, libass orders override-tag runs left-to-right and Hebrew words come out reversed. Keep each highlighted word as its own `{\c}` run. RLM (U+200F) wrapping is kept too; "1,500 ₪" is joined with a no-break space so it stays one token. Output name: `שגיב - <title> - כתוביות.mp4`.

## Testing in a Linux container
`xvfb-run -a node_modules/.bin/electron --no-sandbox <test-script>` with `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`; Hugging Face is unreachable there, so fake `whisper-cli` on PATH and put a dummy model in `~/.config/Electron/models/`. macOS-only parts (content protection, TCC permissions, VideoToolbox, the launcher) can only be verified on his Mac – say so.
