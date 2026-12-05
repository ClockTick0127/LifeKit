import express from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { existsSync } from "node:fs";
import { z } from "zod";
import {
  validatePack,
  validateQuickChecklistPack,
  validateAnswers,
  buildPlan,
  invalidateFrom,
  migrateProgress,
  diffPacks,
  runPack,
  type Run,
  type RunView,
} from "@lifekit/core";
import type { Store } from "./store.js";
import { checklistTemplates, scenarioTemplates } from "./templates.js";
import {
  CompatibleAIAdapter,
  extractPDF,
  manualDraft,
  validateSources,
} from "./ai.js";
import {
  aiSettingsFilename,
  createAISettings,
  type AIConfig,
} from "./ai-settings.js";

const checklistTitle = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\r\n]+$/);
const checklistTaskTitle = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\r\n]+$/);
const checklistTask = (title: string) => ({
  id: "task-" + randomUUID(),
  title,
  section: "할 일",
});
const editGuideTasks = (run: Run) =>
  (run.taskEdits ??= { added: [], titles: {}, deleted: [] });

export function createApp(
  store: Store,
  config: AIConfig,
  frontendPath?: string,
  runtime: {
    desktop?: boolean;
    dataDirectory?: string;
    aiSettingsPath?: string;
  } = {},
) {
  const app = express();
  const aiSettings = createAISettings(config, runtime.aiSettingsPath);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const host = (req.headers.host ?? "").split(":")[0];
    if (!["127.0.0.1", "localhost"].includes(host)) {
      res.status(403).json({ error: "로컬 주소에서만 접근할 수 있습니다." });
      return;
    }
    const origin = req.headers.origin;
    if (origin) {
      let allowed = false;
      try {
        const url = new URL(origin);
        allowed =
          ["127.0.0.1", "localhost"].includes(url.hostname) &&
          url.protocol === "http:" &&
          (runtime.desktop
            ? [String(req.socket.localPort)]
            : ["5173", process.env.PORT || "4310", String(req.socket.localPort)]
          ).includes(url.port);
      } catch {}
      if (!allowed) {
        res.status(403).json({ error: "허용되지 않은 요청 출처입니다." });
        return;
      }
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.locals.restoreGeneration = store.restoreGeneration;
    next();
  });
  const settings = express.Router();
  settings.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  settings.use(express.json({ limit: "24kb" }));
  settings.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const tooLarge = (error as { type?: string }).type === "entity.too.large";
      res
        .status(tooLarge ? 413 : 400)
        .json({ error: "AI 설정 요청의 형식과 길이를 확인하세요." });
    },
  );
  settings.get("/", (_req, res) => res.json(aiSettings.publicView));
  settings.put("/", (req, res) => {
    aiSettings.save(aiSettings.settingsFor(req.body));
    res.json(aiSettings.publicView);
  });
  settings.post("/test", async (req, res) => {
    await new CompatibleAIAdapter(
      aiSettings.settingsFor(req.body),
    ).testConnection();
    res.json({ ok: true });
  });
  app.use("/api/ai-settings", settings);
  app.use(express.json({ limit: "2mb" }));
  const checkRestoreGeneration = (res: express.Response) => {
    if (res.locals.restoreGeneration !== store.restoreGeneration)
      throw new Error("데이터가 복원되었습니다. 작업을 다시 시작해 주세요.");
  };
  app.use("/api", (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD")
      checkRestoreGeneration(res);
    next();
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 2 },
  });
  const packRecord = (id: string) => {
    const record = store.getPack(id);
    if (!record) throw new Error("가이드를 찾을 수 없습니다.");
    return record;
  };
  const runRecord = (id: string) => {
    const run = store.getRun(id);
    if (!run) throw new Error("진행 기록을 찾을 수 없습니다.");
    return run;
  };
  const view = (run: Run): RunView => {
    const plan = buildPlan(runPack(run), run.answers, run.progress);
    const total = plan.length;
    const completed = plan.filter((t) => t.status === "done").length;
    return {
      ...run,
      plan,
      completed,
      total,
      percent:
        total === 0 &&
        (run.kind === "quick-checklist" || run.taskEdits?.deleted.length)
          ? 0
          : completed === total
            ? 100
            : Math.min(99, Math.round((completed / total) * 100)),
    };
  };
  const saveRunView = (run: Run) => {
    run.updatedAt = new Date().toISOString();
    store.saveRun(run);
    return view(run);
  };
  app.get("/api/health", (_req, res) => {
    const { model } = aiSettings.publicView;
    res.json({
      ok: true,
      storage: "SQLite",
      localOnly: true,
      aiConfigured: Boolean(model),
      model: model || null,
      desktop: Boolean(runtime.desktop),
      dataLocation: runtime.dataDirectory || "backend/data",
      configurationLocation:
        runtime.aiSettingsPath || `backend/${aiSettingsFilename}`,
    });
  });
  app.get("/api/packs", (_req, res) => res.json(store.packs()));
  app.get("/api/scenario-templates", (_req, res) =>
    res.json(scenarioTemplates),
  );
  app.post("/api/packs", (req, res) => {
    const parsed = validatePack(req.body);
    const record = {
      recordId: randomUUID(),
      pack: {
        ...parsed,
        id: `scenario-${randomUUID().slice(0, 8)}`,
        version: 1,
      },
      status: "draft" as const,
      documentId: null,
      method: "직접 작성",
      createdAt: new Date().toISOString(),
    };
    store.savePack(record);
    res.status(201).json(record);
  });
  app.get("/api/packs/:id", (req, res) => res.json(packRecord(req.params.id)));
  app.get("/api/documents/:id", (req, res) => {
    const doc = store.document(req.params.id);
    if (!doc) {
      res.status(404).json({ error: "문서가 없습니다." });
      return;
    }
    res.json({
      id: doc.id,
      name: doc.name,
      pages: doc.pages,
      hasPDF: !!doc.pdf,
    });
  });
  app.get("/api/documents/:id/pdf", (req, res) => {
    const doc = store.document(req.params.id);
    if (!doc?.pdf) {
      res.status(404).json({ error: "PDF가 없습니다." });
      return;
    }
    res.type("application/pdf").send(Buffer.from(doc.pdf));
  });
  app.post("/api/documents", upload.single("file"), async (req, res) => {
    if (!req.file) throw new Error("PDF 파일을 선택하세요.");
    const title = z
      .string()
      .trim()
      .min(1)
      .max(200)
      .parse(req.body.title || "새로운 문서 가이드");
    const mode = z.enum(["manual", "ai"]).parse(req.body.mode || "manual");
    const activeAIConfig = aiSettings.current;
    if (mode === "ai" && !activeAIConfig.model)
      throw new Error("설정 및 데이터에서 AI 모델을 입력하고 저장하세요.");
    const pages = await extractPDF(req.file.buffer);
    const pack =
      mode === "ai"
        ? await new CompatibleAIAdapter(activeAIConfig).generate(pages, title)
        : manualDraft(pages, title);
    checkRestoreGeneration(res);
    const record = store.transaction(() => {
      // Multipart headers default to Latin-1, while browsers send UTF-8 names.
      const originalName = req.file!.originalname;
      const decodedName = /^[\u0000-\u00ff]*$/.test(originalName)
        ? Buffer.from(originalName, "latin1").toString("utf8")
        : originalName;
      const documentId = store.saveDocument(
        decodedName.includes("\ufffd") ? originalName : decodedName,
        pages,
        req.file!.buffer,
      );
      const record = {
        recordId: randomUUID(),
        pack,
        status: "draft" as const,
        documentId,
        method: mode === "ai" ? `AI · ${activeAIConfig.model}` : "수동 초안",
        createdAt: new Date().toISOString(),
      };
      store.savePack(record);
      return record;
    });
    res.status(201).json(record);
  });
  app.post("/api/packs/import", (req, res) => {
    const parsed = validatePack(req.body);
    const existing = store.packs().filter((r) => r.pack.id === parsed.id);
    const pack = {
      ...parsed,
      version: Math.max(0, ...existing.map((r) => r.pack.version)) + 1,
    };
    const record = {
      recordId: randomUUID(),
      pack,
      status: "draft" as const,
      documentId: null,
      method: "JSON 가져오기",
      createdAt: new Date().toISOString(),
    };
    store.savePack(record);
    res.status(201).json(record);
  });
  app.put("/api/packs/:id", (req, res) => {
    const record = packRecord(req.params.id);
    if (record.status !== "draft")
      throw new Error("배포된 가이드는 새 버전을 만들어 수정하세요.");
    const pack = validatePack(req.body);
    if (pack.id !== record.pack.id || pack.version !== record.pack.version)
      throw new Error("가이드 ID와 버전은 변경할 수 없습니다.");
    const next = { ...record, pack };
    store.savePack(next);
    res.json(next);
  });
  app.post("/api/packs/:id/publish", (req, res) => {
    const record = packRecord(req.params.id);
    validatePack(record.pack);
    if (record.documentId)
      validateSources(record.pack, store.document(record.documentId)!.pages);
    const next = { ...record, status: "published" as const };
    store.savePack(next);
    res.json(next);
  });
  app.post("/api/packs/:id/revise", (req, res) => {
    const record = packRecord(req.params.id);
    const version =
      Math.max(
        ...store
          .packs()
          .filter((r) => r.pack.id === record.pack.id)
          .map((r) => r.pack.version),
      ) + 1;
    const next = {
      ...record,
      recordId: randomUUID(),
      status: "draft" as const,
      pack: { ...record.pack, version },
      createdAt: new Date().toISOString(),
    };
    store.savePack(next);
    res.status(201).json(next);
  });
  app.get("/api/runs", (_req, res) => res.json(store.runs().map(view)));
  app.get("/api/runs/checklist-templates", (_req, res) =>
    res.json(checklistTemplates),
  );
  app.post("/api/runs/checklist", (req, res) => {
    const { name, firstTask, templateId } = z
      .object({
        name: checklistTitle,
        firstTask: checklistTaskTitle.optional(),
        templateId: z.string().max(80).optional(),
      })
      .parse(req.body);
    const template = checklistTemplates.find((item) => item.id === templateId);
    if (templateId !== undefined && !template)
      throw new Error("생활 템플릿을 찾을 수 없습니다.");
    const titles = [...(template?.tasks ?? [])];
    if (firstTask) titles.push(firstTask);
    if (!titles.length) throw new Error("첫 할 일을 입력하세요.");
    const id = randomUUID();
    const now = new Date().toISOString();
    const run: Run = {
      id,
      name,
      kind: "quick-checklist",
      pack: validateQuickChecklistPack({
        schemaVersion: 1,
        id: "checklist-" + id,
        version: 1,
        title: name,
        category: template?.category ?? "체크리스트",
        executionMode: "checklist",
        questions: [],
        tasks: titles.map(checklistTask),
      }),
      answers: {},
      progress: {},
      createdAt: now,
      updatedAt: now,
    };
    store.saveRun(run);
    res.status(201).json(view(run));
  });
  app.post("/api/runs", (req, res) => {
    const body = z
      .object({
        recordId: z.string(),
        name: z.string().trim().min(1).max(100),
        answers: z.unknown(),
      })
      .parse(req.body);
    const record = packRecord(body.recordId);
    if (record.status !== "published")
      throw new Error("검토 후 배포된 가이드만 시작할 수 있습니다.");
    const answers = validateAnswers(record.pack, body.answers),
      now = new Date().toISOString();
    const run = {
      id: randomUUID(),
      name: body.name,
      pack: record.pack,
      answers,
      progress: {},
      createdAt: now,
      updatedAt: now,
    };
    store.saveRun(run);
    res.status(201).json(view(run));
  });
  app.get("/api/runs/:id", (req, res) =>
    res.json(view(runRecord(req.params.id))),
  );
  app.post("/api/runs/:id/tasks", (req, res) => {
    const run = runRecord(req.params.id);
    const { title } = z.object({ title: checklistTaskTitle }).parse(req.body);
    const task = checklistTask(title);
    if (run.kind === "quick-checklist") {
      run.pack = validateQuickChecklistPack({
        ...run.pack,
        tasks: [...run.pack.tasks, task],
      });
    } else {
      const added = editGuideTasks(run).added;
      if (added.length >= 200)
        throw new Error(
          "한 실행에 할 일을 최대 200개까지 직접 추가할 수 있습니다.",
        );
      added.push({ id: task.id, title });
    }
    res.status(201).json(saveRunView(run));
  });
  app.patch("/api/runs/:id/tasks/:taskId", (req, res) => {
    const body = z
      .object({
        title: checklistTaskTitle.optional(),
        done: z.boolean().optional(),
        note: z.string().max(4000).optional(),
        dueDate: z.iso.date().nullable().optional(),
      })
      .parse(req.body);
    const run = runRecord(req.params.id),
      taskId = req.params.taskId;
    const pack = runPack(run);
    const task = buildPlan(pack, run.answers, run.progress).find(
      (t) => t.id === taskId,
    );
    if (!task) throw new Error("이 절차에 해당하는 작업이 없습니다.");
    if (body.done && task.status === "blocked")
      throw new Error("선행 작업을 먼저 완료하세요.");
    const { title } = body;
    if (title !== undefined && title !== task.title) {
      if (run.kind === "quick-checklist") {
        run.pack.tasks = run.pack.tasks.map((item) =>
          item.id === taskId ? { ...item, title } : item,
        );
      } else {
        const edits = editGuideTasks(run);
        const added = edits.added.find((item) => item.id === taskId);
        if (added) added.title = title;
        else if (
          run.pack.tasks.find((item) => item.id === taskId)?.title === title
        )
          delete edits.titles[taskId];
        else edits.titles[taskId] = title;
      }
    }
    if (
      body.done !== undefined ||
      body.note !== undefined ||
      body.dueDate !== undefined
    ) {
      if (body.done === false)
        run.progress = invalidateFrom(pack, [taskId], run.progress);
      const previous = run.progress[taskId] ?? { done: false };
      run.progress[taskId] = {
        ...previous,
        ...(body.done !== undefined
          ? {
              done: body.done,
              completedAt: body.done
                ? previous.completedAt || new Date().toISOString()
                : undefined,
            }
          : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
        ...(body.dueDate !== undefined
          ? { dueDate: body.dueDate ?? undefined }
          : {}),
      };
    }
    res.json(saveRunView(run));
  });
  app.delete("/api/runs/:id/tasks/:taskId", (req, res) => {
    const run = runRecord(req.params.id);
    const { taskId } = req.params;
    if (
      !buildPlan(runPack(run), run.answers).some((task) => task.id === taskId)
    )
      throw new Error("삭제할 할 일을 찾을 수 없습니다.");
    if (run.kind === "quick-checklist") {
      run.pack.tasks = run.pack.tasks.filter((task) => task.id !== taskId);
    } else {
      const edits = editGuideTasks(run);
      if (run.pack.tasks.some((task) => task.id === taskId)) {
        edits.deleted.push(taskId);
        delete edits.titles[taskId];
      } else {
        edits.added = edits.added.filter((task) => task.id !== taskId);
      }
    }
    delete run.progress[taskId];
    res.json(saveRunView(run));
  });
  app.get("/api/runs/:id/upgrade", (req, res) => {
    const run = runRecord(req.params.id);
    const next = store
      .packs()
      .filter(
        (r) =>
          r.status === "published" &&
          r.pack.id === run.pack.id &&
          r.pack.version > run.pack.version,
      )
      .sort((a, b) => b.pack.version - a.pack.version)[0];
    res.json(
      next ? { record: next, diff: diffPacks(run.pack, next.pack) } : null,
    );
  });
  app.post("/api/runs/:id/upgrade", (req, res) => {
    const run = runRecord(req.params.id),
      record = packRecord(z.string().parse(req.body.recordId));
    if (
      record.status !== "published" ||
      record.pack.id !== run.pack.id ||
      record.pack.version <= run.pack.version
    )
      throw new Error("적용 가능한 새 버전이 아닙니다.");
    const answers = validateAnswers(
      record.pack,
      req.body.answers ?? run.answers,
    );
    const next: Run = {
      ...run,
      pack: record.pack,
      answers,
    };
    if (run.taskEdits) {
      const ids = new Set(record.pack.tasks.map((task) => task.id));
      if (run.taskEdits.added.some((task) => ids.has(task.id)))
        throw new Error("새 가이드와 직접 추가한 할 일의 ID가 겹칩니다.");
      next.taskEdits = {
        ...run.taskEdits,
        titles: Object.fromEntries(
          Object.entries(run.taskEdits.titles).filter(([id]) => ids.has(id)),
        ),
        deleted: run.taskEdits.deleted.filter((id) => ids.has(id)),
      };
    }
    const updatedPack = runPack(next);
    const changedTaskIds = diffPacks(run.pack, next.pack).changed.map(
      (task) => task.id,
    );
    next.progress = invalidateFrom(
      updatedPack,
      changedTaskIds,
      migrateProgress(runPack(run), updatedPack, run.progress, answers),
    );
    res.json(saveRunView(next));
  });
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "API 경로를 찾을 수 없습니다." }),
  );
  if (frontendPath && existsSync(path.join(frontendPath, "index.html"))) {
    app.use(express.static(frontendPath));
    app.get("/{*path}", (_req, res) =>
      res.sendFile(path.join(frontendPath, "index.html")),
    );
  }
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      const message =
        error instanceof z.ZodError
          ? error.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("\n")
          : error instanceof Error
            ? error.message
            : "요청 처리에 실패했습니다.";
      const status = error instanceof multer.MulterError ? 413 : 400;
      res.status(status).json({ error: message });
    },
  );
  return app;
}
