import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import type { ChecklistTemplate } from "@lifekit/core";
import { api } from "./api";

export default function QuickChecklistCreator({
  busy,
  onCreate,
}: {
  busy: boolean;
  onCreate: (input: Parameters<typeof api.createChecklist>[0]) => void;
}) {
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [templateError, setTemplateError] = useState("");
  const [name, setName] = useState("");
  const [firstTask, setFirstTask] = useState("");
  const template = templates.find((item) => item.id === templateId);

  useEffect(() => {
    void api
      .checklistTemplates()
      .then(setTemplates)
      .catch(() =>
        setTemplateError(
          "템플릿을 불러올 수 없습니다. 직접 작성은 계속할 수 있어요.",
        ),
      );
  }, []);

  return (
    <form
      className="quick-checklist-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim() || (!template && !firstTask.trim())) return;
        onCreate({
          name: name.trim(),
          firstTask: firstTask.trim() || undefined,
          templateId: template?.id,
        });
      }}
    >
      <label className="field">
        <span>시작 방법</span>
        <select
          value={templateId}
          disabled={busy}
          onChange={(event) => {
            const id = event.target.value;
            const next = templates.find((item) => item.id === id);
            if (!name.trim() || name === template?.title)
              setName(next?.title ?? "");
            setTemplateId(id);
          }}
        >
          <option value="">직접 작성</option>
          {templates.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      </label>
      {templateError && (
        <p className="help" role="status">
          {templateError}
        </p>
      )}
      <label className="field">
        <span>체크리스트 이름</span>
        <input
          id="quick-checklist-name"
          required
          maxLength={100}
          value={name}
          placeholder="예시 · 주말에 할 일"
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      {template && (
        <div className="scenario-preview">
          <b>템플릿에 있는 할 일</b>
          <ul>
            {template.tasks.map((task) => (
              <li key={task}>{task}</li>
            ))}
          </ul>
        </div>
      )}
      <label className="field">
        <span>{template ? "추가할 할 일 (선택)" : "첫 할 일"}</span>
        <input
          required={!template}
          maxLength={200}
          value={firstTask}
          placeholder="예시 · 세탁하기"
          disabled={busy}
          onChange={(event) => setFirstTask(event.target.value)}
        />
      </label>
      <button
        className="button primary"
        disabled={busy || !name.trim() || (!template && !firstTask.trim())}
      >
        <Plus size={17} /> 체크리스트 만들기
      </button>
    </form>
  );
}
