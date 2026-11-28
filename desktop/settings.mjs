import { ipcMain } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export function installDesktopSettings({ mainWindow, baseURL, userData }) {
  const settingsPath = path.join(userData, "desktop-settings.json");
  let closeBehavior = "quit";
  try {
    const saved = JSON.parse(readFileSync(settingsPath, "utf8"));
    if (saved?.closeBehavior === "tray") closeBehavior = "tray";
  } catch (error) {
    if (error.code !== "ENOENT")
      console.warn("Desktop settings could not be read:", error.message);
  }

  ipcMain.handle("lifekit:close-behavior", (event, behavior) => {
    const frame = event.senderFrame;
    if (
      event.sender !== mainWindow.webContents ||
      !frame ||
      frame !== mainWindow.webContents.mainFrame ||
      new URL(frame.url).origin !== baseURL
    ) {
      throw new Error("메인 창에서만 종료 설정을 변경할 수 있습니다.");
    }
    if (behavior === undefined) return closeBehavior;
    if (behavior !== "quit" && behavior !== "tray")
      throw new Error("창을 닫을 때의 동작을 선택해 주세요.");
    try {
      const pending = `${settingsPath}.tmp`;
      writeFileSync(pending, JSON.stringify({ closeBehavior: behavior }));
      renameSync(pending, settingsPath);
    } catch (error) {
      console.error("Desktop settings could not be saved:", error);
      throw new Error("종료 설정을 저장하지 못했습니다.");
    }
    closeBehavior = behavior;
    return closeBehavior;
  });

  return () => closeBehavior;
}
