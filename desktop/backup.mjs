import { app, dialog, ipcMain } from "electron";
import path from "node:path";
import { backupExtensionErrorCode } from "../desktop-dist/backend.mjs";

export function installDesktopBackup({
  mainWindow,
  backend,
  extension,
  onRestored,
  dialogs = dialog,
}) {
  let busy = false;
  const filters = [{ name: "LifeKit 백업", extensions: [extension] }];

  ipcMain.handle("lifekit:backup", async (event, operation) => {
    const frame = event.senderFrame;
    if (
      event.sender !== mainWindow.webContents ||
      !frame ||
      frame !== mainWindow.webContents.mainFrame ||
      new URL(frame.url).origin !== backend.url
    ) {
      throw new Error("메인 창에서만 백업과 복원을 사용할 수 있습니다.");
    }
    if (operation !== "save" && operation !== "restore")
      throw new Error("지원하지 않는 백업 동작입니다.");
    if (busy) throw new Error("백업 또는 복원이 이미 진행 중입니다.");

    busy = true;
    try {
      if (operation === "save") {
        const date = new Date().toLocaleDateString("sv-SE");
        const { canceled, filePath } = await dialogs.showSaveDialog(
          mainWindow,
          {
            title: "LifeKit 전체 백업 저장",
            defaultPath: path.join(
              app.getPath("documents"),
              `LifeKit-${date}.${extension}`,
            ),
            filters,
          },
        );
        if (canceled || !filePath || mainWindow.isDestroyed()) return null;
        backend.saveBackup(filePath);
        return { path: filePath };
      }

      const { canceled, filePaths } = await dialogs.showOpenDialog(mainWindow, {
        title: "복원할 LifeKit 백업 선택",
        properties: ["openFile"],
        filters,
      });
      if (canceled || !filePaths[0] || mainWindow.isDestroyed()) return null;
      const source = filePaths[0];
      const prepared = backend.prepareRestore(source);
      let recoveryPath;
      try {
        const { guides, versions, runs, pdfs } = prepared.summary;
        const { response } = await dialogs.showMessageBox(mainWindow, {
          type: "warning",
          title: "LifeKit 전체 복원",
          message: "현재 데이터를 이 백업으로 교체할까요?",
          detail: `${path.basename(source)}\n가이드 ${guides}개 · 버전 ${versions}개 · 실행 기록 ${runs}개 · PDF ${pdfs}개\n\n현재 데이터는 복원 전에 자동으로 백업합니다. 백업에 없는 기본 상황 가이드는 복원할 때 추가됩니다. 열려 있는 체크리스트와 문서 창은 복원 후 닫힙니다.`,
          buttons: ["취소", "자동 백업 후 복원"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response !== 1 || mainWindow.isDestroyed()) return null;
        recoveryPath = prepared.restore();
      } finally {
        prepared.close();
      }
      try {
        onRestored();
      } catch (error) {
        console.error(
          "Restored data, but could not close auxiliary windows:",
          error,
        );
      }
      return { path: recoveryPath };
    } catch (error) {
      console.error(`LifeKit backup ${operation} failed:`, error);
      if (operation === "save") {
        if (error?.code === backupExtensionErrorCode) throw error;
        throw new Error(
          "백업을 저장하지 못했습니다. 파일 이름, 저장 위치와 남은 공간을 확인해 주세요.",
        );
      }
      const reason =
        error instanceof Error && !error.code ? `${error.message} ` : "";
      throw new Error(`${reason}복원할 수 없습니다. 기존 데이터는 유지됩니다.`);
    } finally {
      busy = false;
    }
  });
  return () => busy;
}
