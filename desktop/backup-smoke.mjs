import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function createBackupSmoke(userData, extension) {
  const backupPath = path.join(userData, `체크리스트.${extension}`);
  const invalidPath = path.join(userData, `손상된 파일.${extension}`);
  const invalidSavePath = path.join(userData, "체크리스트.zip");
  writeFileSync(invalidPath, "invalid backup");
  let savePath = invalidSavePath;
  let selectedFile = invalidPath;
  let confirm = false;
  let previews = 0;
  let duringRestoreDialog;

  return {
    // Avoid driving native file dialogs while testing the real renderer and IPC.
    dialogs: {
      async showSaveDialog(_window, options) {
        assert.ok(options.filters[0].extensions.includes(extension));
        return { canceled: false, filePath: savePath };
      },
      async showOpenDialog() {
        await duringRestoreDialog?.();
        return { canceled: false, filePaths: [selectedFile] };
      },
      async showMessageBox(_window, options) {
        assert.equal(options.defaultId, 0);
        assert.match(
          options.detail,
          /가이드 \d+개 · 버전 \d+개 · 실행 기록 \d+개 · PDF [1-9]\d*개/,
        );
        previews++;
        await duringRestoreDialog?.();
        return { response: confirm ? 1 : 0 };
      },
    },
    async run({ mainWindow, baseURL, memoWindows }) {
      const evaluate = (code) => mainWindow.webContents.executeJavaScript(code);
      const waitFor = async (condition, label) => {
        const deadline = Date.now() + 12000;
        while (Date.now() < deadline) {
          if (await condition()) return;
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
        throw new Error(`백업 검사 시간 초과: ${label}`);
      };
      const openSettings = `Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('설정 및 데이터'))`;
      await waitFor(() => evaluate(`Boolean(${openSettings})`), "설정 버튼");
      await evaluate(`${openSettings}.click()`);
      const clickBackup = async (label) => {
        const find = `Array.from(document.querySelectorAll('.backup-controls button')).find(b => b.textContent.includes(${JSON.stringify(label)}))`;
        await waitFor(
          () =>
            evaluate(
              `(() => { const button = ${find}; if (!button || button.disabled) return false; button.click(); return true; })()`,
            ),
          label,
        );
      };
      const request = async (route, method, body) => {
        const response = await fetch(baseURL + route, {
          method,
          headers: { "Content-Type": "application/json", Origin: baseURL },
          body: JSON.stringify(body),
        });
        assert.ok(response.ok, `${route}: ${response.status}`);
        return response.json();
      };
      const safetyBackups = () => {
        const directory = path.join(userData, "data", "backups");
        return existsSync(directory) ? readdirSync(directory).length : 0;
      };
      const previousBackups = safetyBackups();
      const runs = await request("/api/runs");
      const run = runs.find((item) => item.name === "EXE 실행 검사");
      assert.ok(run);
      const runRoute = `/api/runs/${run.id}`;

      await clickBackup("전체 백업 저장");
      await waitFor(
        () =>
          evaluate(
            `document.querySelector('.backup-controls [role="alert"]')?.textContent.includes('확장자는 .${extension}이어야 합니다')`,
          ),
        "확장자 오류 안내",
      );
      assert.equal(existsSync(invalidSavePath), false);
      savePath = backupPath;
      await clickBackup("전체 백업 저장");
      await waitFor(
        () =>
          evaluate(
            `document.querySelector('.backup-controls [role="status"]')?.textContent.includes('백업을 저장했습니다')`,
          ),
        "백업 완료",
      );
      assert.ok(existsSync(backupPath));
      const changedNote = "백업 후 수정한 메모";
      await request(`${runRoute}/tasks/portal`, "PATCH", { note: changedNote });
      await evaluate(
        `window.lifeKitDesktop.openMemo(${JSON.stringify(run.id)})`,
      );
      assert.equal(memoWindows.size, 1);
      const memo = memoWindows.get(run.id).window;
      duringRestoreDialog = async () => {
        await memo.webContents.executeJavaScript(
          "window.lifeKitDesktop.showMain()",
        );
      };

      await clickBackup("백업에서 복원");
      await waitFor(
        () =>
          evaluate(
            `document.querySelector('.backup-controls [role="alert"]')?.textContent.includes('기존 데이터는 유지됩니다')`,
          ),
        "손상 파일 오류",
      );
      assert.equal(previews, 0);
      assert.equal((await request(runRoute)).progress.portal.note, changedNote);

      selectedFile = backupPath;
      await clickBackup("백업에서 복원");
      await waitFor(
        async () =>
          previews === 1 &&
          (await evaluate(
            "!document.querySelector('.backup-controls button').disabled",
          )),
        "복원 취소",
      );
      assert.equal(safetyBackups(), previousBackups);
      assert.equal(memoWindows.size, 1);

      confirm = true;
      await clickBackup("백업에서 복원");
      await waitFor(
        () =>
          evaluate(
            `document.querySelector('.backup-controls [role="status"]')?.textContent.includes('복원했습니다') && !document.querySelector('.backup-controls button').disabled`,
          ),
        "복원 완료",
      );
      assert.equal(previews, 2);
      assert.equal(
        (await request(runRoute)).progress.portal.note,
        run.progress.portal.note,
      );
      assert.equal(safetyBackups(), previousBackups + 1);
      const recoveryPath = await evaluate(
        `document.querySelector('.backup-controls [role="status"] code')?.textContent`,
      );
      assert.ok(recoveryPath && existsSync(recoveryPath));
      await waitFor(() => memoWindows.size === 0, "복원 후 체크리스트 닫힘");
      duringRestoreDialog = undefined;
      writeFileSync(
        path.join(userData, "backup-settings.png"),
        (await mainWindow.capturePage()).toPNG(),
      );

      return [
        "backup saved through settings and the desktop bridge",
        "invalid extension is explained before a backup is written",
        "invalid file rejected and canceled restore leaves current data intact",
        "confirmed restore restores the original note and creates a safety backup",
        "checklist navigation cannot dismiss restore feedback during either dialog",
      ];
    },
  };
}
