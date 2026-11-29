import { useEffect, useState, type FormEvent } from "react";
import { Cable, LoaderCircle, Save, Sparkles } from "lucide-react";
import { api, type AISettingsView } from "./api";

function originOf(address: string) {
  try {
    return new URL(address).origin;
  } catch {
    return undefined;
  }
}

export default function AISettings({
  onSaved,
}: {
  onSaved: (model: string) => void;
}) {
  const [saved, setSaved] = useState<AISettingsView | null>(null);
  const [baseURL, setBaseURL] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState<"test" | "save" | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);

  function applyView(view: AISettingsView) {
    setSaved(view);
    setBaseURL(view.baseURL);
    setModel(view.model);
    setApiKey("");
    setRemoveKey(false);
  }

  useEffect(() => {
    const controller = new AbortController();
    api
      .aiSettings(controller.signal)
      .then(applyView)
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, [loadAttempt]);

  const storedOrigin = saved && originOf(saved.baseURL);
  const editedOrigin = originOf(baseURL);
  const canKeepKey = Boolean(
    saved?.hasApiKey && storedOrigin && storedOrigin === editedOrigin,
  );
  const edited =
    saved &&
    (baseURL !== saved.baseURL ||
      model !== saved.model ||
      apiKey.trim() !== "" ||
      (canKeepKey && removeKey));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !saved) return;
    const button = (event.nativeEvent as SubmitEvent).submitter;
    const testing =
      button instanceof HTMLButtonElement && button.value === "test";
    const input = {
      baseURL,
      model,
      apiKey: canKeepKey && removeKey ? "" : apiKey.trim() || undefined,
    };
    setFeedback(null);
    setPending(testing ? "test" : "save");
    try {
      if (testing) {
        await api.testAISettings(input);
        setFeedback({
          tone: "success",
          message: edited
            ? "연결에 성공했습니다. 설정을 저장하면 문서 분석에 적용됩니다."
            : "연결에 성공했습니다. 저장된 모델이 JSON 응답을 반환했습니다.",
        });
      } else {
        const next = await api.saveAISettings(input);
        applyView(next);
        onSaved(next.model);
        setFeedback({
          tone: "success",
          message: next.model
            ? "설정을 저장하고 문서 분석에 적용했습니다."
            : "설정을 저장했습니다. AI 문서 분석이 꺼졌습니다.",
        });
      }
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "AI 설정 요청에 실패했습니다.",
      });
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="panel ai-settings" aria-labelledby="ai-settings-title">
      <h2 id="ai-settings-title">
        <Sparkles size={20} />
        AI 문서 분석
      </h2>
      {loadError ? (
        <>
          <p className="ai-settings-error" role="alert">
            AI 설정을 불러오지 못했습니다.
          </p>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setLoadError(false);
              setLoadAttempt((attempt) => attempt + 1);
            }}
          >
            다시 불러오기
          </button>
        </>
      ) : !saved ? (
        <p role="status">AI 설정을 불러오는 중입니다.</p>
      ) : (
        <>
          <div className="info-row ai-settings-current">
            <span>적용 중인 모델</span>
            <b>{saved.model || "미설정"}</b>
          </div>
          {saved.loadWarning && (
            <p className="ai-settings-error" role="alert">
              {saved.loadWarning}
            </p>
          )}
          <form
            autoComplete="off"
            onSubmit={(event) => void submit(event)}
            onChange={() => setFeedback(null)}
          >
            <label className="field">
              <span>API 기본 주소</span>
              <input
                type="url"
                required
                maxLength={2048}
                value={baseURL}
                placeholder="https://api.openai.com/v1"
                disabled={Boolean(pending)}
                onChange={(event) => {
                  setBaseURL(event.currentTarget.value);
                  setRemoveKey(false);
                }}
              />
            </label>
            <label className="field">
              <span>모델 이름</span>
              <input
                type="text"
                maxLength={256}
                value={model}
                placeholder="제공자가 안내한 모델 이름"
                disabled={Boolean(pending)}
                onChange={(event) => setModel(event.currentTarget.value)}
              />
            </label>
            <label className="field">
              <span>API 키</span>
              <input
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={4096}
                value={apiKey}
                placeholder={
                  canKeepKey && !removeKey
                    ? "저장된 키 사용"
                    : "필요한 경우 입력"
                }
                aria-describedby="ai-key-help"
                disabled={Boolean(pending || (canKeepKey && removeKey))}
                onChange={(event) => setApiKey(event.currentTarget.value)}
              />
            </label>
            <p id="ai-key-help" className="help">
              {canKeepKey
                ? "키를 비워 두면 저장된 키를 사용합니다."
                : saved.hasApiKey
                  ? "다른 서버 주소에는 저장된 키를 사용하지 않습니다."
                  : "키가 필요 없는 로컬 모델은 비워 두세요."}
            </p>
            {canKeepKey && (
              <label className="ai-settings-remove-key">
                <input
                  type="checkbox"
                  checked={removeKey}
                  disabled={Boolean(pending)}
                  onChange={(event) => {
                    setRemoveKey(event.currentTarget.checked);
                    setApiKey("");
                  }}
                />
                저장된 키 삭제
              </label>
            )}
            <div className="button-group ai-settings-actions">
              <button
                className="button primary"
                type="submit"
                value="save"
                disabled={Boolean(pending)}
              >
                {pending === "save" ? (
                  <LoaderCircle size={16} className="spin" />
                ) : (
                  <Save size={16} />
                )}
                설정 저장
              </button>
              <button
                className="button secondary"
                type="submit"
                value="test"
                disabled={Boolean(pending) || !model.trim()}
              >
                {pending === "test" ? (
                  <LoaderCircle size={16} className="spin" />
                ) : (
                  <Cable size={16} />
                )}
                연결 테스트
              </button>
              {edited && (
                <span className="ai-settings-edited">
                  저장하지 않은 변경 사항
                </span>
              )}
            </div>
            {pending && (
              <p className="ai-settings-feedback" role="status">
                {pending === "test"
                  ? "모델에 테스트 요청을 보내고 있습니다."
                  : "설정을 저장하고 있습니다."}
              </p>
            )}
            {feedback && (
              <p
                className={`ai-settings-feedback ai-settings-${feedback.tone}`}
                role={feedback.tone === "error" ? "alert" : "status"}
              >
                {feedback.message}
              </p>
            )}
          </form>
          <p className="help ai-settings-help">
            연결 테스트는 짧은 JSON 요청을 보냅니다. PDF에서 AI 분석을 선택하면
            추출한 텍스트를 설정한 모델에 전송합니다. 모델을 비워 저장하면 AI
            분석을 끌 수 있습니다.
          </p>
        </>
      )}
    </section>
  );
}
