const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  getAutostart: () => ipcRenderer.invoke('get-autostart'),
  setAutostart: (on) => ipcRenderer.invoke('set-autostart', on),
  setLocked: (on) => ipcRenderer.send('set-locked', on),
  setMemoLocked: (on) => ipcRenderer.send('set-memo-locked', on),
  desktopMode: () => ipcRenderer.send('desktop-mode'),
  setMemoVisible: (on) => ipcRenderer.send('set-memo-visible', on),
  checkUpdate: () => ipcRenderer.send('check-update'),
  reset: () => ipcRenderer.send('reset'),
  // 뽀모도로 창
  setPomodoro: (on) => ipcRenderer.send('pomo-visible', on),
  pomoAction: (name) => ipcRenderer.send('pomo-action', name),
  pickPomoVideo: () => ipcRenderer.invoke('pomo-pick-video'),
  pomoTray: (d) => ipcRenderer.send('pomo-tray', d),
  onPomo: (cb) => ipcRenderer.on('pomo-state', (_e, s) => cb(s)),
  // 유튜브 창
  setYoutube: (on) => ipcRenderer.send('yt-visible', on),
  ytAction: (name, arg) => ipcRenderer.send('yt-action', name, arg),
  onYt: (cb) => ipcRenderer.on('yt-state', (_e, s) => cb(s)),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  notify: (t, b) => ipcRenderer.send('notify', t, b),
  // 백업
  ask: (o) => ipcRenderer.invoke('ask', o),
  backupSave: (json, name) => ipcRenderer.invoke('backup-save', json, name),
  backupOpen: () => ipcRenderer.invoke('backup-open'),
  backupAuto: (json, day) => ipcRenderer.send('backup-auto', json, day),
  backupFolder: () => ipcRenderer.send('backup-folder'),
  reloadAll: () => ipcRenderer.send('reload-all'),
  openLog: () => ipcRenderer.send('open-log'),
  quit: () => ipcRenderer.send('quit')
});
