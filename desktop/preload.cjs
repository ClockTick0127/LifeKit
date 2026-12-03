const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("lifeKitDesktop", {
  copyText: (value) => ipcRenderer.invoke("lifekit:copy-text", value),
  saveBackup: () => ipcRenderer.invoke("lifekit:backup", "save"),
  restoreBackup: () => ipcRenderer.invoke("lifekit:backup", "restore"),
  getCloseBehavior: () => ipcRenderer.invoke("lifekit:close-behavior"),
  setCloseBehavior: (behavior) =>
    ipcRenderer.invoke("lifekit:close-behavior", behavior),
  openMemo: (runId) => ipcRenderer.invoke("lifekit:open-memo", runId),
  memoState: () => ipcRenderer.invoke("lifekit:memo", "state"),
  expandMemo: (expanded) =>
    ipcRenderer.invoke("lifekit:memo", "expand", expanded),
  pinMemo: (pinned) => ipcRenderer.invoke("lifekit:memo", "pin", pinned),
  showMain: () => ipcRenderer.invoke("lifekit:memo", "show-main"),
  closeMemo: () => ipcRenderer.send("lifekit:close-memo"),
  onOpenRun: (callback) => {
    const listener = (_event, runId) => callback(runId);
    ipcRenderer.on("lifekit:open-run", listener);
    return () => ipcRenderer.removeListener("lifekit:open-run", listener);
  },
});
