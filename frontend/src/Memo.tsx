import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  GripVertical,
  LockKeyhole,
  Pin,
  PinOff,
  X,
} from "lucide-react";
import type { RunView } from "@lifekit/core";
import type { MemoWindowState } from "./desktop";
import { api } from "./api";
import { subscribeRunChanges } from "./runSync";
import "./memo.css";

export default function Memo() {
  const runId = new URLSearchParams(window.location.search).get("run") || "";
  const desktop = window.lifeKitDesktop;
  const [run, setRun] = useState<RunView | null>(null);
  const [windowState, setWindowState] = useState<MemoWindowState>({
    expanded: false,
    pinned: true,
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const revision = useRef(0);

  useEffect(() => {
    document.title = "LifeKit 메모";
    let disposed = false;
    const refresh = async () => {
      const current = ++revision.current;
      try {
        const next = await api.run(runId);
        if (!disposed && current === revision.current) {
          setRun(next);
          setError("");
        }
      } catch (e) {
        if (!disposed && current === revision.current)
          setError(
            e instanceof Error ? e.message : "기록을 불러오지 못했습니다.",
          );
      }
    };
    void refresh();
    desktop
      ?.memoState()
      .then((state) => {
        if (!disposed) setWindowState(state);
      })
      .catch((e) => {
        if (!disposed) setError(e.message);
      });
    const unsubscribe = subscribeRunChanges(() => void refresh());
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [runId, desktop]);

  const control = async (operation: () => Promise<MemoWindowState>) => {
    if (moving) return;
    setMoving(true);
    try {
      setWindowState(await operation());
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "창 상태를 변경하지 못했습니다.",
      );
    } finally {
      setMoving(false);
    }
  };
  const expand = () => {
    if (desktop) void control(() => desktop.expandMemo(!windowState.expanded));
    else setWindowState((state) => ({ ...state, expanded: !state.expanded }));
  };
  const toggleTask = async (taskId: string, done: boolean) => {
    if (saving) return;
    setSaving(true);
    const current = ++revision.current;
    setError("");
    try {
      const next = await api.task(runId, taskId, { done });
      if (current === revision.current) setRun(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="memo-shell" data-expanded={windowState.expanded}>
      <header className="memo-titlebar">
        <div className="memo-drag" title="드래그해서 이동">
          <GripVertical size={15} />
          <span>LifeKit 메모</span>
        </div>
        {desktop && (
          <button
            className="memo-icon"
            aria-label={
              windowState.pinned ? "항상 위에 표시 해제" : "항상 위에 표시"
            }
            aria-pressed={windowState.pinned}
            disabled={moving}
            onClick={() =>
              void control(() => desktop.pinMemo(!windowState.pinned))
            }
          >
            {windowState.pinned ? <Pin size={14} /> : <PinOff size={14} />}
          </button>
        )}
        <button
          className="memo-icon"
          aria-label={windowState.expanded ? "메모 접기" : "메모 펼치기"}
          aria-expanded={windowState.expanded}
          disabled={moving}
          onClick={expand}
        >
          {windowState.expanded ? (
            <ChevronUp size={16} />
          ) : (
            <ChevronDown size={16} />
          )}
        </button>
        <button
          className="memo-icon memo-close"
          aria-label="메모 닫기"
          onClick={() => (desktop ? desktop.closeMemo() : window.close())}
        >
          <X size={15} />
        </button>
      </header>

      {!windowState.expanded ? (
        <button
          className="memo-folded"
          aria-label="체크리스트 펼치기"
          onClick={expand}
          disabled={moving}
        >
          <span className="memo-folded-heading">
            <strong title={run?.name}>
              {run?.name || "체크리스트 불러오는 중…"}
            </strong>
            <span>{run ? `${run.completed}/${run.total}` : "…"}</span>
          </span>
          <span
            className="memo-progress"
            role="progressbar"
            aria-label="완료율"
            aria-valuenow={run?.percent || 0}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${run?.percent || 0}%` }} />
          </span>
          <span className="memo-folded-hint">
            {error ? "연결 오류 · 눌러서 확인" : "눌러서 체크리스트 펼치기"}
          </span>
        </button>
      ) : (
        <>
          <section className="memo-heading">
            <h1>{run?.name || "체크리스트"}</h1>
            <p>
              {run
                ? `${run.completed} / ${run.total} 완료 · ${run.percent}%`
                : "불러오는 중…"}
            </p>
            <div
              className="memo-progress"
              role="progressbar"
              aria-label="완료율"
              aria-valuenow={run?.percent || 0}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${run?.percent || 0}%` }} />
            </div>
          </section>
          {error && (
            <div className="memo-error" role="alert">
              {error}
            </div>
          )}
          <div className="memo-tasks" aria-label="체크리스트">
            {run?.total === 0 && (
              <p className="memo-empty">이 조건에 해당하는 작업이 없습니다.</p>
            )}
            {run && run.total > 0 && run.percent === 100 && (
              <p className="memo-complete" role="status">
                모든 작업을 완료했어요.
              </p>
            )}
            {run?.plan.map((task, index) => (
              <div className="memo-task-group" key={task.id}>
                {(index === 0 ||
                  run.plan[index - 1].section !== task.section) && (
                  <h2 className="memo-section">{task.section || "할 일"}</h2>
                )}
                <div className={`memo-task ${task.status}`}>
                  <div className="memo-task-row">
                    <input
                      type="checkbox"
                      checked={task.status === "done"}
                      disabled={saving || task.status === "blocked"}
                      aria-label={`${task.title} ${task.status === "done" ? "완료 취소" : task.completionLabel === "제출" ? "제출 완료" : "완료"}`}
                      title={
                        task.status === "blocked"
                          ? "선행 작업을 먼저 완료하세요."
                          : undefined
                      }
                      onChange={() =>
                        void toggleTask(task.id, task.status !== "done")
                      }
                    />
                    <button
                      className="memo-task-text"
                      aria-expanded={detailId === task.id}
                      onClick={() =>
                        setDetailId(detailId === task.id ? null : task.id)
                      }
                    >
                      <strong>{task.title}</strong>
                      <span>
                        {task.status === "blocked" ? (
                          <>
                            <LockKeyhole size={10} />
                            선행 작업 대기
                          </>
                        ) : task.status === "done" ? (
                          task.completionLabel === "제출" ? (
                            "제출 완료"
                          ) : (
                            "완료"
                          )
                        ) : (
                          "진행 가능"
                        )}
                        {task.effectiveDueDate && ` · ${task.effectiveDueDate}`}
                      </span>
                    </button>
                    <ChevronRight
                      className={
                        detailId === task.id
                          ? "memo-chevron open"
                          : "memo-chevron"
                      }
                      size={14}
                      aria-hidden="true"
                    />
                  </div>
                  {detailId === task.id && (
                    <div className="memo-task-detail">
                      {task.description && <p>{task.description}</p>}
                      {task.preparations.length > 0 && (
                        <p>
                          <b>준비물</b> {task.preparations.join(", ")}
                        </p>
                      )}
                      {run.progress[task.id]?.note && (
                        <p>
                          <b>메모</b> {run.progress[task.id].note}
                        </p>
                      )}
                      {!task.description &&
                        !task.preparations.length &&
                        !run.progress[task.id]?.note && (
                          <p>추가 안내가 없습니다.</p>
                        )}
                      {task.status === "done" && (
                        <p className="memo-undo-hint">
                          완료를 취소하면 이 작업에 연결된 후속 작업도 다시
                          확인하게 됩니다.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
          <footer className="memo-footer">
            <span aria-live="polite">
              {saving ? "저장 중…" : "이 PC에 자동 저장"}
            </span>
            {desktop && (
              <button onClick={() => void control(() => desktop.showMain())}>
                큰 창에서 보기 <ArrowUpRight size={13} />
              </button>
            )}
          </footer>
        </>
      )}
    </div>
  );
}
