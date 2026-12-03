import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  buildPlan,
  validatePack,
  type PackRecord,
  type Run,
} from "@lifekit/core";
import { createBackup, prepareRestore } from "../src/backup.js";
import { openStore } from "../src/store.js";
import { scenarioTemplates } from "../src/templates.js";

function workspace() {
  const root = mkdtempSync(path.join(os.tmpdir(), "lifekit-backup-test-"));
  const sourcePath = path.join(root, "source");
  const destinationPath = path.join(root, "destination");
  const source = openStore(sourcePath);
  const destination = openStore(destinationPath);
  const backupPath = path.join(root, "상황 기록.lifekit-backup");
  return {
    root,
    sourcePath,
    destinationPath,
    source,
    destination,
    backupPath,
    dispose() {
      source.db.close();
      if (destination.db.isOpen) destination.db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("WAL에 저장된 가이드 버전, 실행 기록과 PDF를 다른 저장 위치에 복원하고 다시 열 수 있다", () => {
  const ws = workspace();
  const { source, destination, backupPath, destinationPath } = ws;
  const configPath = path.join(destinationPath, ".env");
  const settingsPath = path.join(destinationPath, "desktop-settings.json");
  try {
    const oldPacks = destination.packs();
    writeFileSync(configPath, "AI_API_KEY=test-local-value\n");
    writeFileSync(settingsPath, '{"closeBehavior":"tray"}');
    // Build a valid PDF fixture with an empty page tree.
    const catalog = "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n";
    const pageTree = "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n";
    const header = "%PDF-1.4\n";
    const objects = header + catalog + pageTree;
    const pdf = Buffer.from(
      `${objects}xref\n0 3\n0000000000 65535 f \n0000000009 00000 n \n${String(header.length + catalog.length).padStart(10, "0")} 00000 n \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${objects.length}\n%%EOF\n`,
    );
    const pages = [{ page: 1, text: "원문 안내" }];
    const documentId = source.saveDocument("안내.pdf", pages, pdf);
    const timestamp = "2026-11-29T00:10:00.000Z";
    const record: PackRecord = {
      recordId: randomUUID(),
      pack: validatePack({
        schemaVersion: 1,
        id: "backup-guide",
        version: 1,
        title: "나의 가이드",
        questions: [],
        tasks: [
          {
            id: "first",
            title: "첫 작업",
            sources: [{ page: 1, quote: "원문 안내" }],
          },
        ],
      }),
      status: "published",
      documentId,
      method: "수동 초안",
      createdAt: timestamp,
    };
    source.savePack(record);
    source.savePack({
      ...record,
      recordId: randomUUID(),
      pack: { ...record.pack, version: 2 },
      status: "draft",
    });
    const run: Run = {
      id: randomUUID(),
      name: "11월 진행",
      pack: record.pack,
      answers: {},
      progress: {
        first: {
          done: true,
          completedAt: timestamp,
          note: "파일 확인",
          dueDate: "2026-12-01",
        },
      },
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    source.saveRun(run);
    assert.ok(existsSync(path.join(ws.sourcePath, "lifekit.sqlite-wal")));
    createBackup(source, backupPath);
    assert.equal(existsSync(`${backupPath}-wal`), false);
    assert.equal(existsSync(`${backupPath}-shm`), false);
    const snapshot = new DatabaseSync(backupPath);
    try {
      snapshot.exec("PRAGMA user_version = 1");
      snapshot
        .prepare(
          "UPDATE documents SET pages = json_set(pages, '$[0].extra', 1) WHERE id = ?",
        )
        .run(documentId);
      snapshot
        .prepare(
          `UPDATE packs SET body = json_remove(json_set(body, '$.extra', 1), '$.pack.tasks[0].when')
        WHERE record_id = ?`,
        )
        .run(record.recordId);
      snapshot
        .prepare(
          `UPDATE runs SET body = json_remove(json_set(body, '$.answers.extra', 'ignored'),
        '$.pack.tasks[0].when', '$.pack.tasks[0].dependsOn') WHERE id = ?`,
        )
        .run(run.id);
    } finally {
      snapshot.close();
    }
    const prepared = prepareRestore(destination, backupPath, destinationPath);
    let recovery: string;
    try {
      assert.deepEqual(prepared.summary, {
        guides: 4,
        versions: 5,
        runs: 1,
        pdfs: 1,
      });
      assert.deepEqual(destination.packs(), oldPacks);
      // A later edit to the file selected in the dialog cannot change what was previewed.
      writeFileSync(backupPath, "changed after preview");
      recovery = prepared.restore();
    } finally {
      prepared.close();
    }
    assert.equal(destination.restoreGeneration, 1);
    assert.equal(
      readFileSync(configPath, "utf8"),
      "AI_API_KEY=test-local-value\n",
    );
    assert.equal(
      readFileSync(settingsPath, "utf8"),
      '{"closeBehavior":"tray"}',
    );
    destination.db.close();

    const reopened = openStore(destinationPath);
    try {
      assert.deepEqual(reopened.packs(), source.packs());
      const restoredRun = reopened.getRun(run.id);
      assert.ok(restoredRun);
      assert.deepEqual(restoredRun, run);
      assert.equal(
        buildPlan(
          restoredRun.pack,
          restoredRun.answers,
          restoredRun.progress,
        )[0].status,
        "done",
      );
      const document = reopened.document(documentId);
      assert.ok(document?.pdf);
      assert.equal(document.name, "안내.pdf");
      assert.deepEqual(document.pages, pages);
      assert.deepEqual(Buffer.from(document.pdf), pdf);
      // The automatic backup is itself a usable restore point for the original data.
      const undo = prepareRestore(reopened, recovery, destinationPath);
      try {
        undo.restore();
      } finally {
        undo.close();
      }
      assert.deepEqual(reopened.packs(), oldPacks);
      assert.deepEqual(reopened.runs(), []);
      assert.equal(reopened.document(documentId), undefined);
    } finally {
      reopened.db.close();
    }
  } finally {
    ws.dispose();
  }
});

test("손상, 지원하지 않는 형식과 잘못된 데이터는 복원 전에 거절한다", () => {
  const ws = workspace();
  const { root, source, destination, backupPath, destinationPath } = ws;
  const oldPacks = destination.packs();
  try {
    writeFileSync(backupPath, "not a database");
    assert.throws(
      () => prepareRestore(destination, backupPath, destinationPath),
      /손상|백업 형식/,
    );
    const ordinaryDb = path.join(root, "not-a-backup.lifekit-backup");
    const unmarked = new DatabaseSync(ordinaryDb);
    unmarked.exec("CREATE TABLE other (id INTEGER)");
    unmarked.close();
    assert.throws(
      () => prepareRestore(destination, ordinaryDb, destinationPath),
      /LifeKit 백업/,
    );

    createBackup(source, backupPath);
    const futurePath = path.join(root, "future.lifekit-backup");
    copyFileSync(backupPath, futurePath);
    const future = new DatabaseSync(futurePath);
    future.exec("PRAGMA user_version = 99");
    future.close();
    assert.throws(
      () => prepareRestore(destination, futurePath, destinationPath),
      /지원하지 않는/,
    );

    const incompatiblePath = path.join(root, "without-rowid.lifekit-backup");
    copyFileSync(backupPath, incompatiblePath);
    const incompatible = new DatabaseSync(incompatiblePath);
    try {
      incompatible.exec(`DROP TABLE runs;
        CREATE TABLE runs(id TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;`);
    } finally {
      incompatible.close();
    }
    assert.throws(
      () => prepareRestore(destination, incompatiblePath, destinationPath),
      /형식이 올바르지 않습니다/,
    );

    const invalid = new DatabaseSync(backupPath);
    invalid.exec("UPDATE packs SET body = 'not JSON'");
    invalid.close();
    assert.throws(
      () => prepareRestore(destination, backupPath, destinationPath),
      /형식이 올바르지 않습니다/,
    );
    assert.deepEqual(destination.packs(), oldPacks);
    assert.equal(existsSync(path.join(destinationPath, "backups")), false);
  } finally {
    ws.dispose();
  }
});

test("백업에 빠진 기본 가이드는 복원 시 추가되고 재시작 후에도 그대로 유지된다", () => {
  const ws = workspace();
  const { source, destination, backupPath, destinationPath } = ws;
  const missing = scenarioTemplates[0];
  try {
    source.db.prepare("DELETE FROM packs WHERE pack_id = ?").run(missing.id);
    createBackup(source, backupPath);
    const prepared = prepareRestore(destination, backupPath, destinationPath);
    try {
      assert.equal(prepared.summary.guides, source.packs().length);
      prepared.restore();
    } finally {
      prepared.close();
    }
    const restored = destination.packs();
    assert.equal(restored.length, source.packs().length + 1);
    assert.deepEqual(
      restored.find((record) => record.pack.id === missing.id)?.pack,
      missing,
    );
    assert.deepEqual(
      restored.filter((record) => record.pack.id !== missing.id),
      source.packs(),
    );

    destination.db.close();
    const reopened = openStore(destinationPath);
    try {
      assert.deepEqual(reopened.packs(), restored);
    } finally {
      reopened.db.close();
    }
  } finally {
    ws.dispose();
  }
});

test("안전 백업 저장 실패 또는 교체 도중 오류가 나면 기존 데이터를 유지한다", () => {
  const ws = workspace();
  const { source, destination, backupPath, destinationPath } = ws;
  try {
    const missingId = scenarioTemplates[0].id;
    source.db.prepare("DELETE FROM packs WHERE pack_id = ?").run(missingId);
    createBackup(source, backupPath);
    const oldPacks = destination.packs();
    const backups = path.join(destinationPath, "backups");
    const prepared = prepareRestore(destination, backupPath, destinationPath);
    try {
      writeFileSync(backups, "blocks recovery directory");
      assert.throws(
        () => prepared.restore(),
        /자동 백업을 저장하지 못했습니다/,
      );
      assert.deepEqual(destination.packs(), oldPacks);
      rmSync(backups);

      destination.db
        .exec(`CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON packs
        WHEN NEW.pack_id = '${missingId}'
        BEGIN SELECT RAISE(ABORT, 'simulated restore failure'); END;`);
      assert.throws(() => prepared.restore(), /simulated restore failure/);
      assert.deepEqual(destination.packs(), oldPacks);
      assert.equal(destination.restoreGeneration, 0);
    } finally {
      prepared.close();
    }
  } finally {
    ws.dispose();
  }
});
