import { BrowserWindow, ipcMain, screen } from "electron";
import path from "node:path";

// Only window operations are exposed. Data continues to use the existing local API.
export function installMemoWindows({
  mainWindow,
  baseURL,
  root,
  hidden = false,
}) {
  const windows = new Map();
  const trusted = (event) =>
    event.senderFrame === event.sender.mainFrame &&
    new URL(event.senderFrame.url).origin === baseURL;
  const entryFor = (event) => {
    if (!trusted(event)) throw new Error("허용되지 않은 창입니다.");
    const entry = [...windows.values()].find(
      (item) => item.window.webContents === event.sender,
    );
    if (!entry) throw new Error("메모 창에서만 사용할 수 있습니다.");
    return entry;
  };
  const state = (entry) => ({
    expanded: entry.expanded,
    pinned: entry.window.isAlwaysOnTop(),
  });

  ipcMain.handle("lifekit:open-memo", async (event, runId) => {
    if (!trusted(event) || event.sender !== mainWindow.webContents)
      throw new Error("메인 창에서만 메모를 열 수 있습니다.");
    if (typeof runId !== "string" || !/^[a-f0-9-]{36}$/.test(runId))
      throw new Error("실행 기록을 확인해 주세요.");
    const response = await fetch(`${baseURL}/api/runs/${runId}`);
    if (!response.ok) throw new Error("진행 기록을 찾을 수 없습니다.");
    const existing = windows.get(runId);
    if (existing) {
      if (existing.window.isMinimized()) existing.window.restore();
      if (!hidden) {
        existing.window.show();
        existing.window.focus();
      }
      return;
    }

    const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const offset = (windows.size % 5) * 24;
    const window = new BrowserWindow({
      title: "LifeKit 메모",
      width: 300,
      height: 96,
      x: Math.max(area.x, area.x + area.width - 324 - offset),
      y: Math.min(area.y + 32 + offset, area.y + area.height - 96),
      frame: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: "#fffdf7",
      icon: path.join(root, "desktop", "assets", "lifekit.png"),
      webPreferences: {
        preload: path.join(root, "desktop", "preload.cjs"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    windows.set(runId, { window, runId, expanded: false });
    window.setMenu(null);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("will-attach-webview", (event) =>
      event.preventDefault(),
    );
    window.on("closed", () => windows.delete(runId));
    window.once("ready-to-show", () => {
      if (!hidden) window.show();
    });
    try {
      await window.loadURL(
        `${baseURL}/?view=memo&run=${encodeURIComponent(runId)}`,
      );
    } catch (error) {
      window.close();
      throw error;
    }
  });

  ipcMain.handle("lifekit:memo", (event, action, value) => {
    const entry = entryFor(event);
    if (action === "expand" && typeof value === "boolean") {
      entry.expanded = value;
      const bounds = entry.window.getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      const width = Math.min(value ? 360 : 300, area.width);
      const height = Math.min(value ? 520 : 96, area.height);
      entry.window.setBounds({
        x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
        width,
        height,
      });
    } else if (action === "pin" && typeof value === "boolean") {
      entry.window.setAlwaysOnTop(value);
    } else if (action === "show-main") {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!hidden) {
        mainWindow.show();
        mainWindow.focus();
      }
      mainWindow.webContents.send("lifekit:open-run", entry.runId);
    } else if (action !== "state") {
      throw new Error("지원하지 않는 창 동작입니다.");
    }
    return state(entry);
  });
  ipcMain.on("lifekit:close-memo", (event) => {
    try {
      entryFor(event).window.close();
    } catch {
      // Ignore messages from a window that is already closing or is not a memo.
    }
  });
  return windows;
}
