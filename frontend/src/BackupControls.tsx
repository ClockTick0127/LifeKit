import { useState } from "react";
import { Download, Upload } from "lucide-react";

export default function BackupControls({
  desktop,
  disabled,
  onPendingChange,
  onRestored,
}: {
  desktop: NonNullable<Window["lifeKitDesktop"]>;
  disabled: boolean;
  onPendingChange: (pending: boolean) => void;
  onRestored: () => Promise<void>;
}) {
  const [pending, setPending] = useState<"save" | "restore" | null>(null);
  const [notice, setNotice] = useState<{
    message: string;
    path?: string;
    error?: boolean;
  } | null>(null);

  async function run(operation: "save" | "restore") {
    onPendingChange(true);
    setPending(operation);
    setNotice(null);
    try {
      const result = await (operation === "save"
        ? desktop.saveBackup()
        : desktop.restoreBackup());
      if (!result) return;
      if (operation === "save") {
        setNotice({ message: "백업을 저장했습니다.", path: result.path });
      } else {
        setNotice({
          message: "복원했습니다. 복원 전 데이터의 자동 백업 위치",
          path: result.path,
        });
        try {
          await onRestored();
        } catch {
          setNotice({
            message:
              "복원했습니다. 최신 데이터를 보려면 앱을 다시 열어 주세요. 복원 전 자동 백업 위치",
            path: result.path,
          });
        }
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : "백업 또는 복원에 실패했습니다.";
      setNotice({ message, error: true });
    } finally {
      setPending(null);
      onPendingChange(false);
    }
  }

  return (
    <div className="backup-controls">
      <h3>전체 백업과 복원</h3>
      <p>
        가이드, 버전, 진행 기록, PDF를 하나의 백업 파일로 저장합니다. 복원할
        때는 현재 데이터를 자동 백업한 뒤 전체를 교체합니다.
      </p>
      <div className="button-group">
        <button
          type="button"
          className="button primary"
          disabled={disabled || pending !== null}
          onClick={() => void run("save")}
        >
          <Download size={16} /> 전체 백업 저장
        </button>
        <button
          type="button"
          className="button secondary"
          disabled={disabled || pending !== null}
          onClick={() => void run("restore")}
        >
          <Upload size={16} /> 백업에서 복원
        </button>
      </div>
      {pending && (
        <p role="status">
          {pending === "save" ? "백업 진행 중…" : "복원 진행 중…"}
        </p>
      )}
      {notice && (
        <div
          role={notice.error ? "alert" : "status"}
          className={notice.error ? "backup-error" : ""}
        >
          <p>{notice.message}</p>
          {notice.path && <code>{notice.path}</code>}
        </div>
      )}
    </div>
  );
}
