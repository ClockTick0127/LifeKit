import { randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  validateAnswers,
  validatePack,
  validateQuickChecklistPack,
  RunTaskEditsSchema,
} from "@lifekit/core";
import { z } from "zod";
import type { Store } from "./store.js";

const applicationId = 0x4c4b424b; // LKBK
const formatVersion = 3;
export const backupExtension = "lifekit-backup";
export const backupExtensionErrorCode = "BACKUP_INVALID_EXTENSION";

const recordSchema = z.object({
  recordId: z.uuid(),
  pack: z.unknown(),
  status: z.enum(["draft", "published"]),
  documentId: z.uuid().nullable(),
  method: z.string(),
  createdAt: z.iso.datetime(),
});
const runSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(100),
  kind: z.literal("quick-checklist").optional(),
  pack: z.unknown(),
  answers: z.unknown(),
  taskEdits: RunTaskEditsSchema.optional(),
  progress: z.record(
    z.string(),
    z.object({
      done: z.boolean(),
      completedAt: z.iso.datetime().optional(),
      note: z.string().max(4000).optional(),
      dueDate: z.iso.date().optional(),
    }),
  ),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
const pagesSchema = z.array(
  z.object({ page: z.number().int().positive(), text: z.string() }),
);
const tables = ["documents", "packs", "runs"];
const selectPacks =
  "SELECT record_id, pack_id, version, body FROM packs ORDER BY rowid";
const selectRuns = "SELECT id, body FROM runs ORDER BY rowid";

function parseStoredJson(value: SQLOutputValue): unknown {
  return JSON.parse(z.string().parse(value));
}

function parsePackRecord(body: SQLOutputValue) {
  const record = recordSchema.parse(parseStoredJson(body));
  return { ...record, pack: validatePack(record.pack) };
}

function parseRun(body: SQLOutputValue) {
  const run = runSchema.parse(parseStoredJson(body));
  const pack =
    run.kind === "quick-checklist"
      ? validateQuickChecklistPack(run.pack)
      : validatePack(run.pack);
  return { ...run, pack, answers: validateAnswers(pack, run.answers) };
}

function removeTemporaryDirectory(directory: string) {
  try {
    rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    console.warn("Backup temporary directory could not be removed:", error);
  }
}

export function createBackup(store: Store, destination: string) {
  if (path.extname(destination).toLowerCase() !== `.${backupExtension}`)
    throw Object.assign(
      new Error(`백업 파일 확장자는 .${backupExtension}이어야 합니다.`),
      { code: backupExtensionErrorCode },
    );
  // Stage on the destination volume so a failed export leaves any old file intact.
  const directory = mkdtempSync(
    path.join(path.dirname(destination), ".lifekit-backup-"),
  );
  const snapshotPath = path.join(directory, "snapshot.sqlite");
  try {
    // VACUUM INTO takes a consistent snapshot including committed WAL contents.
    store.db.prepare("VACUUM INTO ?").run(snapshotPath);
    const snapshot = new DatabaseSync(snapshotPath);
    try {
      snapshot.exec(
        `PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${formatVersion};`,
      );
    } finally {
      snapshot.close();
    }
    const file = openSync(snapshotPath, "r+");
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(snapshotPath, destination);
  } finally {
    removeTemporaryDirectory(directory);
  }
}

function inspectBackup(db: DatabaseSync) {
  db.exec("PRAGMA trusted_schema = OFF");
  if (
    db.prepare("PRAGMA application_id").get()?.application_id !== applicationId
  )
    throw new Error("LifeKit 백업 파일을 선택해 주세요.");
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (version !== 1 && version !== 2 && version !== formatVersion)
    throw new Error("이 버전에서 지원하지 않는 백업 형식입니다.");
  try {
    const schema = db.prepare("PRAGMA table_list").all();
    if (
      !tables.every((name) =>
        schema.some(
          (table) =>
            table.schema === "main" &&
            table.name === name &&
            table.type === "table" &&
            table.wr === 0,
        ),
      )
    )
      throw new Error("Missing or incompatible backup tables");
    const integrity = db.prepare("PRAGMA integrity_check(1)").get();
    if (integrity?.integrity_check !== "ok")
      throw new Error("SQLite integrity check failed");

    const documentIds = new Set<string>();
    let pdfs = 0;
    for (const row of db
      .prepare(
        `SELECT id, name, pages, typeof(pdf) AS pdf_type,
      length(pdf) AS pdf_size, substr(pdf, 1, 1024) AS pdf_header FROM documents ORDER BY rowid`,
      )
      .iterate()) {
      const id = z.uuid().parse(row.id);
      if (documentIds.has(id)) throw new Error("Duplicate document ID");
      z.string().parse(row.name);
      pagesSchema.parse(parseStoredJson(row.pages));
      documentIds.add(id);
      if (row.pdf_type !== "null") {
        if (
          row.pdf_type !== "blob" ||
          Number(row.pdf_size) > 10 * 1024 * 1024 ||
          !(row.pdf_header instanceof Uint8Array) ||
          !Buffer.from(row.pdf_header).includes("%PDF-")
        )
          throw new Error("Invalid stored PDF");
        pdfs++;
      }
    }

    const guides = new Set<string>();
    const recordIds = new Set<string>();
    const versions = new Map<string, "draft" | "published">();
    for (const row of db.prepare(selectPacks).iterate()) {
      const record = parsePackRecord(row.body);
      const { pack } = record;
      const versionKey = `${pack.id}:${pack.version}`;
      if (
        row.record_id !== record.recordId ||
        row.pack_id !== pack.id ||
        row.version !== pack.version ||
        recordIds.has(record.recordId) ||
        versions.has(versionKey) ||
        (record.documentId && !documentIds.has(record.documentId))
      )
        throw new Error("Invalid guide record");
      guides.add(pack.id);
      recordIds.add(record.recordId);
      versions.set(versionKey, record.status);
    }

    const runIds = new Set<string>();
    for (const row of db.prepare(selectRuns).iterate()) {
      const run = parseRun(row.body);
      const { pack, taskEdits } = run;
      const taskIds = new Set(pack.tasks.map((task) => task.id));
      if (taskEdits) {
        const { added, titles, deleted } = taskEdits;
        const deletedIds = new Set(deleted);
        const addedIds = new Set(added.map((task) => task.id));
        if (
          version < 3 ||
          run.kind === "quick-checklist" ||
          deletedIds.size !== deleted.length ||
          addedIds.size !== added.length ||
          deleted.some((id) => !taskIds.has(id)) ||
          Object.keys(titles).some(
            (id) => !taskIds.has(id) || deletedIds.has(id),
          ) ||
          added.some((task) => taskIds.has(task.id))
        )
          throw new Error("Invalid run task edits");
        for (const id of deleted) taskIds.delete(id);
        for (const id of addedIds) taskIds.add(id);
      }
      if (
        row.id !== run.id ||
        runIds.has(run.id) ||
        (run.kind === "quick-checklist"
          ? version === 1 ||
            pack.id !== "checklist-" + run.id ||
            pack.version !== 1
          : versions.get(`${pack.id}:${pack.version}`) !== "published") ||
        Object.keys(run.progress).some((id) => !taskIds.has(id))
      )
        throw new Error("Invalid run record");
      runIds.add(run.id);
    }
    return {
      guides: guides.size,
      versions: versions.size,
      runs: runIds.size,
      pdfs,
    };
  } catch (error) {
    throw new Error(
      "백업 파일이 손상되었거나 가이드·진행 기록의 형식이 올바르지 않습니다.",
      { cause: error },
    );
  }
}

export function prepareRestore(
  store: Store,
  source: string,
  dataDirectory: string,
) {
  const directory = mkdtempSync(path.join(dataDirectory, ".lifekit-restore-"));
  const snapshotPath = path.join(directory, "snapshot.sqlite");
  let snapshot: DatabaseSync | undefined;
  const close = () => {
    const database = snapshot;
    snapshot = undefined;
    try {
      database?.close();
    } catch (error) {
      console.warn("Backup snapshot could not be closed:", error);
    }
    removeTemporaryDirectory(directory);
  };
  try {
    // Work from a private copy so changing the selected file after preview cannot alter the restore.
    if (!statSync(source).isFile())
      throw new Error("백업 파일을 선택해 주세요.");
    copyFileSync(source, snapshotPath);
    snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
    const summary = inspectBackup(snapshot);
    return {
      summary,
      close,
      restore() {
        if (!snapshot) throw new Error("백업 파일을 다시 선택해 주세요.");
        const backup = snapshot;
        const recoveryDirectory = path.join(dataDirectory, "backups");
        const recoveryPath = path.join(
          recoveryDirectory,
          `before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.${backupExtension}`,
        );
        try {
          mkdirSync(recoveryDirectory, { recursive: true });
          createBackup(store, recoveryPath);
        } catch (error) {
          throw new Error(
            "복원 전 자동 백업을 저장하지 못했습니다. 데이터 폴더의 권한과 남은 공간을 확인해 주세요.",
            { cause: error },
          );
        }

        // Replace only known data in a single transaction. The live SQLite file and schema stay in place.
        store.transaction(() => {
          store.db.exec(
            "DELETE FROM runs; DELETE FROM packs; DELETE FROM documents;",
          );
          // Read the validated snapshot in row order and normalize JSON as each row is copied.
          const insertDocument = store.db.prepare(
            "INSERT INTO documents (id, name, pages, pdf) VALUES (?, ?, ?, ?)",
          );
          for (const { id, name, pages, pdf } of backup
            .prepare(
              "SELECT id, name, pages, pdf FROM documents ORDER BY rowid",
            )
            .iterate()) {
            const normalizedPages = pagesSchema.parse(parseStoredJson(pages));
            insertDocument.run(id, name, JSON.stringify(normalizedPages), pdf);
          }
          const insertPack = store.db.prepare(
            "INSERT INTO packs (record_id, pack_id, version, body) VALUES (?, ?, ?, ?)",
          );
          for (const { record_id, pack_id, version, body } of backup
            .prepare(selectPacks)
            .iterate()) {
            insertPack.run(
              record_id,
              pack_id,
              version,
              JSON.stringify(parsePackRecord(body)),
            );
          }
          const insertRun = store.db.prepare(
            "INSERT INTO runs (id, body) VALUES (?, ?)",
          );
          for (const { id, body } of backup.prepare(selectRuns).iterate()) {
            insertRun.run(id, JSON.stringify(parseRun(body)));
          }
          store.ensureBuiltInPacks();
        });
        store.markRestored();
        return recoveryPath;
      },
    };
  } catch (error) {
    close();
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_SQLITE_ERROR"
    )
      throw new Error(
        "백업 파일을 읽을 수 없습니다. 파일이 손상되었거나 LifeKit 백업 형식이 아닙니다.",
        { cause: error },
      );
    throw error;
  }
}
