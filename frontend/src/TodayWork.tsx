import { useEffect, useRef } from "react";
import { CalendarDays, ChevronRight, LockKeyhole } from "lucide-react";
import type { RunView, TaskState } from "@lifekit/core";
import { dateLabel } from "./dates";

const periods = [
  { id: "overdue", label: "기한 초과", empty: "기한이 지난 작업이 없습니다." },
  { id: "today", label: "오늘", empty: "오늘이 마감인 작업이 없습니다." },
  {
    id: "upcoming",
    label: "다가오는 작업",
    empty: "다가오는 작업이 없습니다.",
  },
] as const;
type Period = (typeof periods)[number]["id"];
export type TodayFilter = "all" | Period;

type DueTask = {
  runId: string;
  runName: string;
  runStart?: { number: number; dateTime: string; label: string };
  taskId: string;
  title: string;
  dueDate: string;
  status: Exclude<TaskState["status"], "done">;
};

function tasksByDeadline(runs: RunView[], today: string) {
  const runsByName = new Map<string, RunView[]>();
  for (const run of runs) {
    const matching = runsByName.get(run.name) ?? [];
    matching.push(run);
    runsByName.set(run.name, matching);
  }
  const runNumbers = new Map<string, number>();
  for (const matching of runsByName.values()) {
    if (matching.length < 2) continue;
    matching.sort(
      (a, b) =>
        Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
    matching.forEach((run, index) => runNumbers.set(run.id, index + 1));
  }
  const groups: Record<Period, DueTask[]> = {
    overdue: [],
    today: [],
    upcoming: [],
  };
  for (const run of runs) {
    const number = runNumbers.get(run.id);
    const runStart =
      number === undefined
        ? undefined
        : {
            number,
            dateTime: run.createdAt,
            label: new Date(run.createdAt).toLocaleString("ko-KR", {
              dateStyle: "short",
              timeStyle: "medium",
            }),
          };
    for (const task of run.plan) {
      const dueDate = task.effectiveDueDate;
      if (task.status === "done" || !dueDate) continue;
      const period =
        dueDate < today ? "overdue" : dueDate === today ? "today" : "upcoming";
      groups[period].push({
        runId: run.id,
        runName: run.name,
        runStart,
        taskId: task.id,
        title: task.title,
        dueDate,
        status: task.status,
      });
    }
  }
  for (const tasks of Object.values(groups)) {
    tasks.sort(
      (a, b) =>
        a.dueDate.localeCompare(b.dueDate) ||
        a.runName.localeCompare(b.runName, "ko") ||
        (a.runStart?.number ?? 0) - (b.runStart?.number ?? 0) ||
        a.runId.localeCompare(b.runId),
    );
  }
  return groups;
}

export default function TodayWork({
  runs,
  today,
  filter,
  onFilter,
  onOpenTask,
}: {
  runs: RunView[];
  today: string;
  filter: TodayFilter;
  onFilter: (filter: TodayFilter) => void;
  onOpenTask: (runId: string, taskId: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const groups = tasksByDeadline(runs, today);
  const total = periods.reduce((count, { id }) => count + groups[id].length, 0);
  const filters = [
    { id: "all" as const, label: "전체", count: total },
    ...periods.map(({ id, label }) => ({
      id,
      label,
      count: groups[id].length,
    })),
  ];
  const visible = periods.filter(
    ({ id }) => (filter === "all" || filter === id) && groups[id].length,
  );
  const emptyMessage =
    filter === "all"
      ? "실행 화면에서 작업의 목표 날짜를 저장하면 여기에 표시됩니다."
      : periods.find(({ id }) => id === filter)?.empty;

  return (
    <div className="today-work">
      <div className="page-heading">
        <div>
          <h1 ref={heading} tabIndex={-1}>
            오늘 할 일
          </h1>
          <p>
            여러 실행의 마감일을 확인하고, 작업을 선택해 해당 실행에서 열 수
            있습니다.
          </p>
        </div>
      </div>
      <div className="today-filters" role="group" aria-label="마감일 필터">
        {filters.map(({ id, label, count }) => (
          <button
            key={id}
            type="button"
            className="button secondary"
            aria-pressed={filter === id}
            onClick={() => onFilter(id)}
          >
            {label}
            <span>{count}개</span>
          </button>
        ))}
      </div>
      {visible.length ? (
        visible.map(({ id, label }) => (
          <section
            key={id}
            className={`panel today-group ${id}`}
            aria-labelledby={`today-${id}`}
          >
            <h2 id={`today-${id}`}>
              <CalendarDays size={17} aria-hidden="true" />
              {label}
            </h2>
            <ul>
              {groups[id].map((item) => (
                <li key={`${item.runId}/${item.taskId}`}>
                  <button
                    type="button"
                    className="today-task"
                    onClick={() => onOpenTask(item.runId, item.taskId)}
                  >
                    <span className="today-task-name">
                      <b>{item.title}</b>
                      <small>
                        {item.runName}
                        {item.runStart && (
                          <>
                            {` · ${item.runStart.number}번째 실행 · `}
                            <time dateTime={item.runStart.dateTime}>
                              {item.runStart.label}
                            </time>
                            {" 시작"}
                          </>
                        )}
                      </small>
                    </span>
                    <span className="today-task-meta">
                      <time dateTime={item.dueDate}>
                        {dateLabel(item.dueDate, true)}
                      </time>
                      <span
                        className={`badge today-task-status ${item.status}`}
                      >
                        {item.status === "blocked" ? (
                          <>
                            <LockKeyhole size={12} aria-hidden="true" />
                            선행 작업 대기
                          </>
                        ) : (
                          "진행 가능"
                        )}
                      </span>
                    </span>
                    <ChevronRight size={17} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))
      ) : (
        <div className="empty panel today-empty" role="status">
          <CalendarDays size={30} aria-hidden="true" />
          {filter === "all" && <h2>마감일이 있는 미완료 작업이 없습니다</h2>}
          <p>{emptyMessage}</p>
        </div>
      )}
    </div>
  );
}
