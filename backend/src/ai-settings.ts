import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";

export const defaultAIBaseURL = "https://api.openai.com/v1";
export const aiSettingsFilename = ".env.ai-settings.json";
export type AIConfig = { baseURL: string; model: string; apiKey: string };

function usableBaseURL(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    !/^https?:\/\//i.test(value) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#")
  )
    return null;
  return url;
}

const aiConfigSchema = z.strictObject({
  baseURL: z.string().trim().min(1).max(2048),
  model: z
    .string()
    .trim()
    .max(256)
    .regex(/^[^\u0000-\u001f\u007f]*$/u),
  apiKey: z
    .string()
    .trim()
    .max(4096)
    .regex(/^[\x21-\x7e]*$/u),
});

export function hasAIKey(value: string, key: string) {
  // Short placeholders may also appear in ordinary model names and text.
  return (
    key !== "" && (value === key || (key.length >= 8 && value.includes(key)))
  );
}

function checkPublicFields(config: AIConfig, url: URL, key: string) {
  if (
    hasAIKey(config.baseURL, key) ||
    hasAIKey(url.href, key) ||
    hasAIKey(config.model, key)
  )
    throw new Error("API 키는 키 입력란에만 입력하세요.");
}

export function aiEndpoint(config: AIConfig, storedKey = config.apiKey) {
  const url = usableBaseURL(config.baseURL);
  if (!url)
    throw new Error(
      "HTTP 또는 HTTPS API 주소를 입력하세요. 주소에는 인증 정보, 쿼리, #을 넣을 수 없습니다.",
    );
  checkPublicFields(config, url, config.apiKey);
  if (storedKey !== config.apiKey) checkPublicFields(config, url, storedKey);
  return url;
}

function normalizeConfig(config: AIConfig, storedKey = config.apiKey) {
  const url = aiEndpoint(config, storedKey);
  return { ...config, baseURL: url.href.replace(/\/+$/, "") };
}

export function createAISettings(initial: AIConfig, file?: string) {
  let current = { ...initial, baseURL: initial.baseURL || defaultAIBaseURL };
  let loadWarning: string | null = null;
  if (file) {
    try {
      current = normalizeConfig(
        aiConfigSchema.parse(JSON.parse(readFileSync(file, "utf8"))),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        current = { baseURL: defaultAIBaseURL, model: "", apiKey: "" };
        loadWarning =
          "저장된 AI 설정을 읽을 수 없습니다. 설정을 다시 입력하고 저장하세요.";
      }
    }
  }

  function settingsFor(input: unknown) {
    const parsed = aiConfigSchema.partial({ apiKey: true }).safeParse(input);
    if (!parsed.success)
      throw new Error("API 주소, 모델 이름, 키의 형식과 길이를 확인하세요.");
    const { baseURL, model, apiKey } = parsed.data;
    const origin = usableBaseURL(baseURL)?.origin;
    const storedOrigin = usableBaseURL(current.baseURL)?.origin;
    return normalizeConfig(
      {
        baseURL,
        model,
        apiKey:
          apiKey ?? (origin && origin === storedOrigin ? current.apiKey : ""),
      },
      current.apiKey,
    );
  }

  return {
    get current() {
      return current;
    },
    get publicView() {
      const url = usableBaseURL(current.baseURL);
      const safeAddress =
        url &&
        !hasAIKey(current.baseURL, current.apiKey) &&
        !hasAIKey(url.href, current.apiKey);
      return {
        baseURL: safeAddress ? current.baseURL : "",
        model: hasAIKey(current.model, current.apiKey) ? "" : current.model,
        hasApiKey: Boolean(current.apiKey),
        loadWarning,
      };
    },
    settingsFor,
    save(config: AIConfig) {
      if (!file) throw new Error("AI 설정을 저장할 수 없습니다.");
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify(config), {
          flag: "wx",
          mode: 0o600,
        });
        renameSync(temporary, file);
      } catch {
        try {
          rmSync(temporary, { force: true });
        } catch {}
        throw new Error(
          "AI 설정을 저장하지 못했습니다. 설정 폴더의 쓰기 권한을 확인하세요.",
        );
      }
      current = config;
      loadWarning = null;
    },
  };
}
