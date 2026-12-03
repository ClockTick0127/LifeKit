import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  clipboard,
  ipcMain,
  session,
  shell,
} from "electron";
import { mkdirSync, existsSync, copyFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  backupExtension,
  startDesktopBackend,
} from "../desktop-dist/backend.mjs";
import { smokeTest } from "./smoke.mjs";
import { installMemoWindows } from "./memo-window.mjs";
import { memoSmokeTest } from "./memo-smoke.mjs";
import { installDesktopSettings } from "./settings.mjs";
import { installDesktopBackup } from "./backup.mjs";
import { createBackupSmoke } from "./backup-smoke.mjs";

const argument = (name) =>
  process.argv
    .find((value) => value.startsWith(`${name}=`))
    ?.slice(name.length + 1);
const memoSmoke = process.argv.includes("--lifekit-memo-smoke");
const smoke = process.argv.includes("--lifekit-smoke-test") || memoSmoke;
const smokeDirectory = argument("--lifekit-smoke-dir");
app.setName("LifeKit");
app.setPath(
  "userData",
  smoke && smokeDirectory
    ? path.resolve(smokeDirectory)
    : path.join(app.getPath("appData"), "LifeKit"),
);

let backend;
let mainWindow;
let stopping = false;
let tray;
const hiddenPdfWindows = new Set();

function showMainWindow() {
  if (!mainWindow || stopping) return;
  mainWindow.setSkipTaskbar(false);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  for (const window of mainWindow.getChildWindows())
    window.setSkipTaskbar(false);
  for (const window of hiddenPdfWindows) {
    if (!window.isDestroyed()) window.showInactive();
  }
  hiddenPdfWindows.clear();
  mainWindow.focus();
  tray?.destroy();
  tray = undefined;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showMainWindow);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (!backend || stopping) return;
    event.preventDefault();
    stopping = true;
    tray?.destroy();
    tray = undefined;
    backend.close().finally(() => app.quit());
  });

  app
    .whenReady()
    .then(async () => {
      const root = app.getAppPath();
      const userData = app.getPath("userData");
      mkdirSync(userData, { recursive: true });
      const configPath = path.join(userData, ".env");
      if (!existsSync(configPath)) {
        copyFileSync(
          app.isPackaged
            ? path.join(process.resourcesPath, "lifekit.env.example")
            : path.join(root, "backend", ".env.example"),
          configPath,
        );
      }
      backend = await startDesktopBackend({
        dataDirectory: path.join(userData, "data"),
        configPath,
        frontendPath: path.join(root, "frontend", "dist"),
      });
      let smokeResult;
      if (smoke) {
        smokeResult = await smokeTest(backend.url, userData);
      }
      if (smoke && !memoSmoke) {
        const reportPath = argument("--lifekit-smoke-report");
        if (reportPath)
          writeFileSync(reportPath, JSON.stringify(smokeResult, null, 2));
        await backend.close();
        app.exit(0);
        return;
      }

      session.defaultSession.setPermissionRequestHandler(
        (_contents, _permission, callback) => callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      session.defaultSession.webRequest.onHeadersReceived(
        (details, callback) => {
          if (!details.url.startsWith(backend.url + "/"))
            return callback({ responseHeaders: details.responseHeaders });
          callback({
            responseHeaders: {
              ...details.responseHeaders,
              "Content-Security-Policy": [
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'self'; frame-src 'self'; base-uri 'self'; form-action 'self'",
              ],
            },
          });
        },
      );
      const preferences = {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      };
      const restrictNavigation = (window) => {
        window.webContents.on("will-navigate", (event, url) => {
          if (new URL(url).origin !== backend.url) event.preventDefault();
        });
        window.webContents.on("will-attach-webview", (event) =>
          event.preventDefault(),
        );
      };
      mainWindow = new BrowserWindow({
        title: "LifeKit",
        width: 1280,
        height: 860,
        minWidth: 760,
        minHeight: 560,
        backgroundColor: "#f7f8fa",
        show: false,
        icon: path.join(root, "desktop", "assets", "lifekit.png"),
        webPreferences: {
          ...preferences,
          preload: path.join(root, "desktop", "preload.cjs"),
        },
      });
      ipcMain.handle("lifekit:copy-text", (event, value) => {
        const frame = event.senderFrame;
        if (
          event.sender !== mainWindow.webContents ||
          !frame ||
          frame !== mainWindow.webContents.mainFrame ||
          new URL(frame.url).origin !== backend.url ||
          typeof value !== "string" ||
          value.length > 100_000
        ) {
          throw new Error("체크리스트를 클립보드에 복사할 수 없습니다.");
        }
        clipboard.writeText(value);
      });
      const getCloseBehavior = installDesktopSettings({
        mainWindow,
        baseURL: backend.url,
        userData,
      });
      const trayMenu = Menu.buildFromTemplate([
        { label: "LifeKit 열기", click: showMainWindow },
        { label: "완전히 종료", click: () => app.quit() },
      ]);
      mainWindow.on("close", (event) => {
        if (stopping || getCloseBehavior() !== "tray") return;
        event.preventDefault();
        if (!tray) {
          try {
            tray = new Tray(
              path.join(root, "desktop", "assets", "lifekit.ico"),
            );
            tray.setToolTip("LifeKit");
            tray.setContextMenu(trayMenu);
            tray.on("click", showMainWindow);
          } catch (error) {
            tray?.destroy();
            tray = undefined;
            console.error("Tray icon could not be created:", error);
            dialog.showErrorBox(
              "LifeKit",
              "트레이 아이콘을 만들지 못했습니다.",
            );
            return;
          }
        }
        for (const window of mainWindow.getChildWindows()) {
          window.setSkipTaskbar(true);
          if (window.isVisible() && !window.isMinimized()) {
            hiddenPdfWindows.add(window);
            window.hide();
          }
        }
        mainWindow.setSkipTaskbar(true);
        mainWindow.hide();
      });
      const backupSmoke = memoSmoke
        ? createBackupSmoke(userData, backupExtension)
        : undefined;
      const isBackupBusy = installDesktopBackup({
        mainWindow,
        backend,
        extension: backupExtension,
        dialogs: backupSmoke?.dialogs,
        onRestored: () => {
          for (const { window } of memoWindows.values()) window.close();
          for (const window of mainWindow.getChildWindows()) window.close();
        },
      });
      const memoWindows = installMemoWindows({
        mainWindow,
        baseURL: backend.url,
        root,
        hidden: memoSmoke,
        showMainWindow,
        isBackupBusy,
      });
      restrictNavigation(mainWindow);
      mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        const parsed = new URL(url);
        if (
          parsed.origin === backend.url &&
          /^\/api\/documents\/[a-f0-9-]+\/pdf$/.test(parsed.pathname)
        ) {
          // The existing source-PDF action opens a separate, isolated document window.
          const pdfWindow = new BrowserWindow({
            parent: mainWindow,
            title: "LifeKit · 원문 PDF",
            width: 950,
            height: 820,
            webPreferences: preferences,
          });
          restrictNavigation(pdfWindow);
          pdfWindow.webContents.setWindowOpenHandler(() => ({
            action: "deny",
          }));
          void pdfWindow.loadURL(url);
        }
        return { action: "deny" };
      });
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          {
            label: "LifeKit",
            submenu: [
              {
                label: "데이터 폴더 열기",
                click: () => void shell.openPath(path.join(userData, "data")),
              },
              {
                label: "기존 AI 설정 파일 위치 열기",
                click: () => shell.showItemInFolder(configPath),
              },
              {
                label: "앱 다시 시작",
                click: () => {
                  app.relaunch();
                  app.quit();
                },
              },
              { type: "separator" },
              { label: "종료", role: "quit" },
            ],
          },
          {
            label: "편집",
            submenu: [
              { role: "undo" },
              { role: "redo" },
              { type: "separator" },
              { role: "cut" },
              { role: "copy" },
              { role: "paste" },
              { role: "selectAll" },
            ],
          },
          {
            label: "보기",
            submenu: [
              { role: "reload" },
              { role: "resetZoom" },
              { role: "zoomIn" },
              { role: "zoomOut" },
              { role: "togglefullscreen" },
            ],
          },
          {
            label: "도움말",
            submenu: [
              {
                label: "LifeKit 정보",
                click: () =>
                  void dialog.showMessageBox(mainWindow, {
                    type: "info",
                    title: "LifeKit",
                    message: `LifeKit ${app.getVersion()}`,
                    detail:
                      "상황별 실행 순서와 체크리스트를 관리하는 로컬 도구\n데이터는 이 PC의 사용자 폴더에 저장됩니다.",
                  }),
              },
            ],
          },
        ]),
      );
      mainWindow.once("ready-to-show", () => {
        if (!memoSmoke) mainWindow.show();
      });
      mainWindow.on("closed", () => {
        ipcMain.removeHandler("lifekit:copy-text");
        mainWindow = undefined;
        for (const window of BrowserWindow.getAllWindows()) window.close();
      });
      await mainWindow.loadURL(backend.url);
      if (memoSmoke) {
        const backupChecks = await backupSmoke.run({
          mainWindow,
          baseURL: backend.url,
          memoWindows,
        });
        const checks = await memoSmokeTest({
          mainWindow,
          memoWindows,
          baseURL: backend.url,
          userData,
          getTray: () => tray,
          restarted: smokeResult.restartPersistenceVerified,
        });
        const reportPath = argument("--lifekit-smoke-report");
        if (reportPath)
          writeFileSync(
            reportPath,
            JSON.stringify(
              { ...smokeResult, memoWindowChecks: checks, backupChecks },
              null,
              2,
            ),
          );
        if (smokeResult.restartPersistenceVerified) {
          mainWindow.close();
        } else {
          // Exercise the same menu action that explicitly quits a hidden app.
          trayMenu.items[1].click();
        }
      }
    })
    .catch(async (error) => {
      const reportPath = argument("--lifekit-smoke-report");
      if (smoke && reportPath)
        writeFileSync(
          reportPath,
          JSON.stringify(
            { ok: false, error: String(error?.stack || error) },
            null,
            2,
          ),
        );
      if (!smoke)
        dialog.showErrorBox(
          "LifeKit을 실행할 수 없습니다",
          error instanceof Error ? error.message : String(error),
        );
      if (backend) await backend.close();
      app.exit(1);
    });
}
