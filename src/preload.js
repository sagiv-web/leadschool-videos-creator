const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, d) => cb(d));

contextBridge.exposeInMainWorld('api', {
  permStatus: invoke('perm:status'),
  permRequest: invoke('perm:request'),
  openScreenSettings: invoke('perm:open-screen'),
  relaunch: invoke('app:relaunch'),
  appInfo: invoke('app:info'),

  getSettings: invoke('settings:get'),
  setSettings: invoke('settings:set'),
  chooseDir: invoke('settings:choose-dir'),
  listSources: invoke('sources:list'),

  updateBubble: invoke('bubble:update'),
  onBubbleConfig: on('bubble:config'),

  compact: invoke('control:compact'),
  recStart: invoke('rec:start'),
  recChunk: invoke('rec:chunk'),
  recStop: invoke('rec:stop'),
  recPause: invoke('rec:pause'),
  recCancel: invoke('rec:cancel'),
  onRecProgress: on('rec:progress'),
  onShortcut: on('shortcut'),
  onUpdateStatus: on('update:status'),

  openEditorDialog: invoke('editor:open-dialog'),
  editorLoad: invoke('editor:load'),
  editorSave: invoke('editor:save'),
  editorSilences: invoke('editor:silences'),
  editorExport: invoke('editor:export'),
  editorInfo: invoke('editor:info'),
  editorZooms: invoke('editor:zooms'),
  onEditorProgress: on('editor:progress'),

  whisperStatus: invoke('whisper:status'),
  autoGet: invoke('auto:get'),
  autoStart: invoke('auto:start'),
  parseInstructions: invoke('instr:parse'),
  reelCreate: invoke('reel:create'),
  reelRead: invoke('reel:read'),
  reelRerender: invoke('reel:rerender'),
  reelRevise: invoke('reel:revise'),
  reelApprove: invoke('reel:approve'),
  parseChanges: invoke('changes:parse'),
  onAutoUpdate: on('auto:update'),

  reveal: invoke('reveal'),
  openPath: invoke('open-path'),
  openUrl: invoke('open-url'),
});
