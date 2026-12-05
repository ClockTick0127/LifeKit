import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Pack, PackRecord, RunView } from "@lifekit/core";
import { openStore } from "../src/store.js";
import { createApp } from "../src/app.js";
import { createBackup, prepareRestore } from "../src/backup.js";

async function withAPI(
  run: (
    request: (
      route: string,
      method?: string,
      body?: unknown,
    ) => Promise<{ status: number; data: any }>,
    directory: string,
  ) => Promise<void>,
) {
  const directory = mkdtempSync(path.join(tmpdir(), "lifekit-scenarios-"));
  const store = openStore(directory);
  const server = createApp(store, {
    baseURL: "http://127.0.0.1:1",
    model: "",
    apiKey: "",
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const request = async (route: string, method = "GET", body?: unknown) => {
    const response = await fetch(base + route, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  try {
    await run(request, directory);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.db.close();
    // Only remove the uniquely created test directory inside the named OS temp directory.
    const resolved = path.resolve(directory),
      root = path.resolve(tmpdir());
    assert.equal(path.dirname(resolved), root);
    assert.ok(path.basename(resolved).startsWith("lifekit-scenarios-"));
    rmSync(resolved, { recursive: true, force: true });
  }
}

test("간편 체크리스트를 바로 사용하고 제목 변경·삭제 뒤 기록을 백업에서 복원한다", async () =>
  withAPI(async (request, directory) => {
    const templates = await request("/runs/checklist-templates");
    assert.deepEqual(
      templates.data.map((item: { title: string }) => item.title),
      ["장보기", "집 청소", "여행 준비물"],
    );
    assert.equal(
      (await request("/runs/checklist", "POST", { name: "장보기" })).status,
      400,
    );
    const created = await request("/runs/checklist", "POST", {
      name: " 장보기 ",
      firstTask: " 사과 사기 ",
    });
    assert.equal(created.status, 201);
    const run = created.data as RunView;
    assert.equal(run.name, "장보기");
    assert.equal(run.kind, "quick-checklist");
    assert.equal(run.plan[0].title, "사과 사기");
    const tasks = `/runs/${run.id}/tasks`;
    const first = `${tasks}/${run.plan[0].id}`;
    const progress = { done: true, dueDate: "2026-12-10", note: "두 개" };
    const checked = await request(first, "PATCH", progress);
    assert.equal(checked.status, 200);
    const added = await request(tasks, "POST", { title: "우유 사기" });
    assert.equal(added.status, 201);
    const second = `${tasks}/${added.data.plan[1].id}`;
    const renamed = await request(first, "PATCH", { title: "빨간 사과 사기" });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.data.progress, checked.data.progress);
    assert.equal(renamed.data.plan[0].title, "빨간 사과 사기");

    const removed = await request(second, "DELETE");
    assert.equal(removed.status, 200);
    assert.equal(removed.data.total, 1);
    const templateInput = { name: "장보기 템플릿", templateId: "groceries" };
    const fromTemplate = await request(
      "/runs/checklist",
      "POST",
      templateInput,
    );
    const another = await request("/runs/checklist", "POST", templateInput);
    assert.equal(fromTemplate.status, 201);
    assert.equal(another.status, 201);
    assert.notEqual(fromTemplate.data.plan[0].id, another.data.plan[0].id);
    await request(
      `/runs/${fromTemplate.data.id}/tasks/${fromTemplate.data.plan[0].id}`,
      "PATCH",
      { done: true },
    );
    assert.equal((await request(`/runs/${another.data.id}`)).data.completed, 0);
    for (const task of another.data.plan) {
      assert.equal(
        (await request(`/runs/${another.data.id}/tasks/${task.id}`, "DELETE"))
          .status,
        200,
      );
    }

    const restarted = openStore(directory);
    const restored = openStore(path.join(directory, "restored"));
    try {
      assert.deepEqual(
        restarted.getRun(run.id)?.progress,
        checked.data.progress,
      );
      const file = path.join(directory, "checklists.lifekit-backup");
      createBackup(restarted, file);
      const oldBackup = new DatabaseSync(file);
      oldBackup.exec("PRAGMA user_version = 2");
      oldBackup.close();
      const backup = prepareRestore(
        restored,
        file,
        path.join(directory, "restored"),
      );
      try {
        assert.equal(backup.summary.runs, 3);
        backup.restore();
        assert.deepEqual(restored.getRun(run.id), restarted.getRun(run.id));
        assert.deepEqual(restored.getRun(another.data.id)?.pack.tasks, []);
        assert.deepEqual(restored.getRun(another.data.id)?.progress, {});
      } finally {
        backup.close();
      }
    } finally {
      restored.db.close();
      restarted.db.close();
    }
  }));

test("간편 체크리스트의 마지막 할 일까지 완료해야 진행률이 100%가 된다", async () =>
  withAPI(async (request) => {
    const created = await request("/runs/checklist", "POST", {
      name: "긴 체크리스트",
      firstTask: "할 일 1",
    });
    assert.equal(created.status, 201);
    let run = created.data as RunView;
    const route = `/runs/${run.id}/tasks`;
    for (let number = 2; number <= 200; number++) {
      const added = await request(route, "POST", { title: `할 일 ${number}` });
      assert.equal(added.status, 201);
      run = added.data;
    }

    const [remainingTask, ...tasksToComplete] = run.plan;
    for (const task of tasksToComplete) {
      const checked = await request(`${route}/${task.id}`, "PATCH", {
        done: true,
      });
      assert.equal(checked.status, 200);
      run = checked.data;
    }
    assert.equal(run.completed, 199);
    assert.equal(run.percent, 99);
    const completed = await request(`${route}/${remainingTask.id}`, "PATCH", {
      done: true,
    });
    assert.equal(completed.status, 200);
    assert.equal(completed.data.percent, 100);
  }));

test("가이드 실행을 편집해도 원본, 다른 실행, 남은 선행 작업이 유지된다", async () =>
  withAPI(async (request, directory) => {
    const created = await request("/packs", "POST", {
      schemaVersion: 1,
      id: "custom-guide",
      version: 1,
      title: "내 서버 실행",
      category: "개발",
      executionMode: "ordered",
      questions: [],
      tasks: [
        { id: "folder", title: "폴더 열기", dueDate: "2026-12-09" },
        { id: "backend", title: "백엔드 실행", dependsOn: ["folder"] },
        { id: "frontend", title: "프론트 실행", dependsOn: ["backend"] },
      ],
    });
    assert.equal(created.status, 201);
    const record = created.data as PackRecord;
    assert.equal(record.documentId, null);
    assert.equal(record.method, "직접 작성");
    assert.equal(record.pack.executionMode, "ordered");
    assert.ok(record.pack.tasks.every((task) => task.sources.length === 0));
    assert.equal(
      (
        await request("/runs", "POST", {
          recordId: record.recordId,
          name: "실행",
          answers: {},
        })
      ).status,
      400,
    );
    assert.equal(
      (await request(`/packs/${record.recordId}/publish`, "POST")).status,
      200,
    );
    const first = (
      await request("/runs", "POST", {
        recordId: record.recordId,
        name: "월요일 실행",
        answers: {},
      })
    ).data as RunView;
    assert.deepEqual(
      first.plan.map((task) => task.status),
      ["ready", "blocked", "blocked"],
    );
    assert.equal(
      (
        await request(`/runs/${first.id}/tasks/frontend`, "PATCH", {
          done: true,
        })
      ).status,
      400,
    );
    const runRoute = `/runs/${first.id}`;
    const tasksRoute = `${runRoute}/tasks`;
    const added = await request(tasksRoute, "POST", { title: "새 작업" });
    assert.equal(added.status, 201);
    const newTask = (added.data as RunView).plan.at(-1)!;
    assert.equal(newTask.title, "새 작업");
    assert.equal(newTask.status, "ready");
    const skipped = await request(`${tasksRoute}/backend`, "DELETE");
    assert.equal(skipped.status, 200);
    assert.deepEqual(skipped.data.plan[1].dependsOn, ["folder"]);
    assert.equal(skipped.data.plan[1].status, "blocked");

    const folder = `${tasksRoute}/folder`;
    const metadata = { note: "테스트용 폴더", dueDate: "2026-12-10" };
    const progressed = await request(folder, "PATCH", {
      ...metadata,
      done: true,
    });
    assert.equal(progressed.status, 200);
    const renamed = await request(folder, "PATCH", {
      title: "내 작업 폴더 열기",
    });
    assert.equal(renamed.status, 200);
    assert.deepEqual(
      renamed.data.progress.folder,
      progressed.data.progress.folder,
    );
    assert.equal(renamed.data.plan[0].title, "내 작업 폴더 열기");
    assert.equal(renamed.data.plan[1].status, "ready");
    await request(`${tasksRoute}/frontend`, "PATCH", { done: true });
    const reopened = await request(folder, "PATCH", {
      done: false,
      dueDate: null,
    });
    assert.equal(reopened.data.plan[1].status, "blocked");
    assert.equal(reopened.data.progress.folder.note, metadata.note);
    assert.equal(reopened.data.plan[0].effectiveDueDate, "2026-12-09");
    await request(folder, "PATCH", { done: true });
    await request(`${tasksRoute}/${newTask.id}`, "PATCH", {
      title: "내 검사",
      done: true,
    });
    const second = (
      await request("/runs", "POST", {
        recordId: record.recordId,
        name: "화요일 실행",
        answers: {},
      })
    ).data as RunView;
    assert.notEqual(first.id, second.id);
    assert.equal(second.completed, 0);
    assert.deepEqual(
      second.plan.map((task) => task.title),
      record.pack.tasks.map((task) => task.title),
    );
    const revision = (await request(`/packs/${record.recordId}/revise`, "POST"))
      .data as PackRecord;
    assert.equal(
      (await request(`/packs/${revision.recordId}/publish`, "POST")).status,
      200,
    );
    const updated = await request(`${runRoute}/upgrade`, "POST", {
      recordId: revision.recordId,
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.pack.version, 2);
    assert.equal(updated.data.completed, 2);
    assert.deepEqual(
      (updated.data as RunView).plan.map((task) => task.title),
      ["내 작업 폴더 열기", "프론트 실행", "내 검사"],
    );
    assert.equal(
      (await request(`${tasksRoute}/frontend`, "PATCH", { done: true })).status,
      200,
    );
    const renamedRevision = (
      await request(`/packs/${revision.recordId}/revise`, "POST")
    ).data as PackRecord;
    const renamedRevisionRoute = `/packs/${renamedRevision.recordId}`;
    assert.equal(
      (
        await request(renamedRevisionRoute, "PUT", {
          ...renamedRevision.pack,
          tasks: renamedRevision.pack.tasks.map((task) =>
            task.id === "folder" ? { ...task, title: "새 폴더로 이동" } : task,
          ),
        })
      ).status,
      200,
    );
    assert.equal(
      (await request(`${renamedRevisionRoute}/publish`, "POST")).status,
      200,
    );
    const rechecked = await request(`${runRoute}/upgrade`, "POST", {
      recordId: renamedRevision.recordId,
    });
    assert.equal(rechecked.status, 200);
    assert.equal(rechecked.data.plan[0].title, "내 작업 폴더 열기");
    assert.deepEqual(
      (rechecked.data as RunView).plan.map((task) => task.status),
      ["ready", "blocked", "done"],
    );
    assert.equal(rechecked.data.progress.folder.note, metadata.note);
    const restarted = openStore(directory);
    assert.equal(restarted.getRun(first.id)?.progress.folder.done, false);
    assert.equal(restarted.getRun(second.id)?.name, "화요일 실행");
    assert.equal(
      restarted.packs().filter((p) => p.pack.id === "development-server")
        .length,
      1,
    );
    assert.ok(restarted.getPack(record.recordId));
    const destination = path.join(directory, "restored-guide");
    const restored = openStore(destination);
    try {
      const backupPath = path.join(directory, "guide-edits.lifekit-backup");
      createBackup(restarted, backupPath);
      const backup = prepareRestore(restored, backupPath, destination);
      try {
        backup.restore();
        assert.deepEqual(restored.getRun(first.id), restarted.getRun(first.id));
      } finally {
        backup.close();
      }
    } finally {
      restored.db.close();
      restarted.db.close();
    }
  }));

test("지원 서류는 조건별 목록을 구성하고 원하는 순서로 제출 완료 처리한다", async () =>
  withAPI(async (request) => {
    const templates = (await request("/scenario-templates")).data as Pack[];
    const template = templates.find(
      (pack) => pack.id === "job-application-documents",
    )!;
    const created = (
      await request("/packs", "POST", { ...template, title: "A회사 제출 서류" })
    ).data as PackRecord;
    assert.notEqual(created.pack.id, template.id);
    await request(`/packs/${created.recordId}/publish`, "POST");
    const run = (
      await request("/runs", "POST", {
        recordId: created.recordId,
        name: "A회사 지원",
        answers: { "cover-letter": true, portfolio: true, certificates: false },
      })
    ).data as RunView;
    assert.equal(run.pack.executionMode, "checklist");
    assert.ok(!run.plan.some((task) => task.id === "certificates"));
    assert.ok(run.plan.every((task) => task.status === "ready"));
    const updated = (
      await request(`/runs/${run.id}/tasks/portfolio`, "PATCH", {
        done: true,
        note: "링크 제출 확인",
      })
    ).data as RunView;
    assert.equal(updated.completed, 1);
    assert.equal(
      updated.plan.find((task) => task.id === "resume")?.status,
      "ready",
    );
    assert.equal(
      updated.plan.find((task) => task.id === "portfolio")?.completionLabel,
      "제출",
    );
  }));

test("서버 실행 예제의 선택 작업을 제외해도 필수 준비 단계는 유지한다", async () =>
  withAPI(async (request) => {
    const records = (await request("/packs")).data as PackRecord[];
    const record = records.find(
      (item) => item.pack.id === "development-server",
    )!;
    const run = (
      await request("/runs", "POST", {
        recordId: record.recordId,
        name: "DB 없는 서버 실행",
        answers: { database: false },
      })
    ).data as RunView;
    assert.ok(!run.plan.some((task) => task.id === "database"));
    assert.equal(
      run.plan.find((task) => task.id === "backend")?.status,
      "blocked",
    );
    for (const id of ["workspace", "environment", "dependencies"])
      await request(`/runs/${run.id}/tasks/${id}`, "PATCH", { done: true });
    assert.equal(
      (await request(`/runs/${run.id}`)).data.plan.find(
        (task: any) => task.id === "backend",
      ).status,
      "ready",
    );
  }));
