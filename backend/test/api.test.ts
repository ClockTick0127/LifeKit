import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createServer, request } from "node:http";
import { openStore } from "../src/store.js";
import { createApp } from "../src/app.js";
import { CompatibleAIAdapter, extractPDF } from "../src/ai.js";
import { aiSettingsFilename } from "../src/ai-settings.js";
import type { PackRecord, RunView } from "@lifekit/core";

function pdfFixture() {
  const stream =
    "BT /F1 12 Tf 50 750 Td (Register account before orientation.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let result = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(result));
    result += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const start = Buffer.byteLength(result);
  result += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(result);
}

test("로컬 API: 생성, 잠금, 저장, 버전 변경, 재시작 후 복원", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "lifekit-api-"));
  const store = openStore(directory);
  const server = createApp(store, {
    baseURL: "",
    model: "",
    apiKey: "",
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const req = async (url: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${base}/api${url}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  try {
    const records = (await req("/packs")).data as PackRecord[];
    const initial = records.find(
      (record) => record.pack.id === "freshman-onboarding",
    )!;
    assert.equal((await req("/health")).data.aiConfigured, false);
    const created = await req("/runs", "POST", {
      recordId: initial.recordId,
      name: "내 가이드",
      answers: { housing: "dorm", international: false, scholarship: false },
    });
    assert.equal(created.status, 201);
    const run = created.data as RunView;
    assert.ok(!run.plan.some((t) => t.id === "rental"));
    assert.ok(!run.plan.some((t) => t.id === "international-office"));
    assert.equal(
      (await req(`/runs/${run.id}/tasks/tuition`, "PATCH", { done: true }))
        .status,
      400,
    );
    assert.equal(
      (await req(`/runs/${run.id}/tasks/portal`, "PATCH", { done: true })).data
        .completed,
      1,
    );
    const second = await req(`/runs/${run.id}/tasks/tuition`, "PATCH", {
      done: true,
      note: "영수증 저장",
      dueDate: "2026-10-30",
    });
    assert.equal(second.data.completed, 2);
    const canceled = await req(`/runs/${run.id}/tasks/portal`, "PATCH", {
      done: false,
    });
    assert.equal(canceled.data.completed, 0);
    assert.equal(canceled.data.progress.tuition.note, "영수증 저장");
    await req(`/runs/${run.id}/tasks/portal`, "PATCH", { done: true });
    await req(`/runs/${run.id}/tasks/tuition`, "PATCH", { done: true });
    assert.equal(
      (await req(`/packs/${initial.recordId}`, "PUT", initial.pack)).status,
      400,
    );
    const revision = (await req(`/packs/${initial.recordId}/revise`, "POST"))
      .data as PackRecord;
    const changed = {
      ...revision.pack,
      tasks: revision.pack.tasks.map((t) =>
        t.id === "tuition" ? { ...t, title: "등록 결과 다시 확인" } : t,
      ),
    };
    assert.equal(
      (await req(`/packs/${revision.recordId}`, "PUT", changed)).status,
      200,
    );
    assert.equal(
      (await req(`/packs/${revision.recordId}/publish`, "POST")).status,
      200,
    );
    assert.equal((await req(`/runs/${run.id}`)).data.pack.version, 1);
    const diff = (await req(`/runs/${run.id}/upgrade`)).data;
    assert.equal(diff.diff.changed[0].id, "tuition");
    const updated = (
      await req(`/runs/${run.id}/upgrade`, "POST", {
        recordId: revision.recordId,
      })
    ).data as RunView;
    assert.equal(updated.pack.version, 2);
    assert.equal(updated.progress.portal.done, true);
    assert.equal(updated.progress.tuition.done, false);
    const invalidQuote = {
      ...changed,
      tasks: changed.tasks.map((t) => ({
        ...t,
        sources: [{ page: 1, quote: "존재하지 않는 인용" }],
      })),
    };
    const revision3 = (await req(`/packs/${revision.recordId}/revise`, "POST"))
      .data as PackRecord;
    await req(`/packs/${revision3.recordId}`, "PUT", {
      ...invalidQuote,
      version: 3,
    });
    assert.equal(
      (await req(`/packs/${revision3.recordId}/publish`, "POST")).status,
      400,
    );
    const foreign = await fetch(`${base}/api/runs`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(foreign.status, 403);
    const forged = await new Promise<number | undefined>((resolve, reject) => {
      const requestHandle = request(
        `${base}/api/health`,
        { headers: { Host: "evil.example" } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      requestHandle.on("error", reject);
      requestHandle.end();
    });
    assert.equal(forged, 403);
    assert.equal(
      (
        await req("/runs", "POST", {
          recordId: initial.recordId,
          name: "실패",
          answers: {},
        })
      ).status,
      400,
    );
    const backup = openStore(directory);
    assert.equal(backup.getRun(run.id)?.pack.version, 2);
    assert.equal(backup.getRun(run.id)?.progress.tuition.note, "영수증 저장");
    backup.db.close();
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve())),
    );
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("실제 PDF 추출부터 수동 초안 검토와 배포까지", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "lifekit-pdf-"));
  const store = openStore(directory);
  const server = createApp(store, {
    baseURL: "",
    model: "",
    apiKey: "",
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  try {
    const bytes = pdfFixture();
    const pages = await extractPDF(bytes);
    assert.match(pages[0].text, /Register account/);
    const form = new FormData();
    form.append(
      "file",
      new Blob([bytes], { type: "application/pdf" }),
      "입학안내.pdf",
    );
    form.append("title", "PDF 테스트");
    form.append("mode", "manual");
    const uploaded = await fetch(`${base}/documents`, {
      method: "POST",
      body: form,
    });
    assert.equal(uploaded.status, 201);
    const record = (await uploaded.json()) as PackRecord;
    assert.equal(record.method, "수동 초안");
    assert.equal(record.pack.tasks[0].sources[0].page, 1);
    const sourceDocument = await fetch(
      `${base}/documents/${record.documentId}`,
    );
    assert.equal((await sourceDocument.json()).name, "입학안내.pdf");
    const pdf = await fetch(`${base}/documents/${record.documentId}/pdf`);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal((await pdf.arrayBuffer()).byteLength, bytes.length);
    const publish = await fetch(`${base}/packs/${record.recordId}/publish`, {
      method: "POST",
    });
    assert.equal(publish.status, 200);
    const malformed = new FormData();
    malformed.append("file", new Blob(["fake pdf"]), "bad.pdf");
    const invalid = await fetch(`${base}/documents`, {
      method: "POST",
      body: malformed,
    });
    assert.equal(invalid.status, 400);
    await assert.rejects(() => extractPDF(Buffer.from("not a pdf")), /PDF/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("AI Adapter가 호환 API를 호출하고 원문 근거를 검증한다", async () => {
  let valid = true;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(JSON.parse(body).model, "test-model");
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                schemaVersion: 1,
                id: "generated",
                version: 1,
                title: "생성 가이드",
                questions: [],
                tasks: [
                  {
                    id: "register",
                    title: "계정 생성",
                    sources: [
                      {
                        page: 1,
                        quote: valid ? "Register account" : "Invented quote",
                      },
                    ],
                  },
                ],
              }),
            },
          },
        ],
      }),
    );
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const adapter = new CompatibleAIAdapter({
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      model: "test-model",
      apiKey: "",
    });
    const pages = [{ page: 1, text: "Register account before orientation." }];
    const pack = await adapter.generate(pages, "test");
    assert.equal(pack.tasks[0].title, "계정 생성");
    valid = false;
    await assert.rejects(() => adapter.generate(pages, "test"), /원문과 일치/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("AI 설정은 미리 연결을 확인하고 즉시 적용하며 키를 응답이나 생성 결과에 노출하지 않는다", async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "lifekit-ai-settings-"));
  const store = openStore(directory);
  const servers: ReturnType<typeof createServer>[] = [];
  t.after(async () => {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
    );
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const aiSettingsPath = path.join(directory, aiSettingsFilename);
  const secret = "fixture-private-api-key";
  const calls: {
    authorization?: string;
    url?: string;
    model: string;
    messages: unknown;
  }[] = [];
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { model, messages } = JSON.parse(body);
    calls.push({
      authorization: req.headers.authorization,
      url: req.url,
      model,
      messages,
    });
    if (model === "denied") {
      res.writeHead(401).end(`Provider echoed ${req.headers.authorization}`);
      return;
    }
    if (model === "redirect") {
      res.writeHead(307, { Location: "/destination" }).end();
      return;
    }
    const content =
      messages.length === 1
        ? { ok: true }
        : {
            schemaVersion: 1,
            id: "generated",
            version: 1,
            title: model === "echo" ? `Unexpected ${secret}` : "AI 생성 결과",
            questions: [],
            tasks: [
              {
                id: "register",
                title: "계정 생성",
                sources: [{ page: 1, quote: "Register account" }],
              },
            ],
          };
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(content) } }],
      }),
    );
  }).listen(0, "127.0.0.1");
  servers.push(provider);
  await new Promise<void>((resolve) => provider.once("listening", resolve));
  const port = (provider.address() as AddressInfo).port;
  const baseURL = `http://127.0.0.1:${port}/v1`;
  const startApp = async () => {
    const server = createApp(
      store,
      { baseURL, model: "legacy", apiKey: "" },
      undefined,
      { aiSettingsPath },
    ).listen(0, "127.0.0.1");
    servers.push(server);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  };
  const api = await startApp();
  const requestJSON = async (
    route: string,
    method = "GET",
    body?: unknown,
    root = api,
  ) => {
    const response = await fetch(`${root}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const content = await response.text();
    assert.equal(
      content.includes(secret),
      false,
      `${method} ${route} exposed the API key`,
    );
    return {
      status: response.status,
      data: JSON.parse(content),
      cache: response.headers.get("cache-control"),
    };
  };
  const route = "/ai-settings";
  const draft = { baseURL, model: "configured", apiKey: secret };
  assert.equal((await requestJSON(route)).data.model, "legacy");
  assert.equal(
    (await requestJSON(`${route}/test`, "POST", draft)).data.ok,
    true,
  );
  assert.deepEqual(calls[0], {
    authorization: `Bearer ${secret}`,
    url: "/v1/chat/completions",
    model: "configured",
    messages: [
      {
        role: "user",
        content: 'Reply with this JSON object only: {"ok":true}',
      },
    ],
  });
  assert.equal(existsSync(aiSettingsPath), false);
  assert.equal((await requestJSON("/health")).data.model, "legacy");

  const saved = await requestJSON(route, "PUT", draft);
  assert.equal(saved.status, 200);
  assert.equal(saved.cache, "no-store");
  assert.deepEqual(saved.data, {
    baseURL,
    model: "configured",
    hasApiKey: true,
    loadWarning: null,
  });
  assert.equal((await requestJSON("/health")).data.model, "configured");
  assert.equal(
    (await requestJSON(route, "GET", undefined, await startApp())).data
      .hasApiKey,
    true,
  );

  const denied = await requestJSON(`${route}/test`, "POST", {
    baseURL,
    model: "denied",
  });
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /HTTP 401/);
  assert.equal(calls.at(-1)?.authorization, `Bearer ${secret}`);
  const redirected = await requestJSON(`${route}/test`, "POST", {
    baseURL,
    model: "redirect",
  });
  assert.match(redirected.data.error, /HTTP 307/);
  assert.equal(
    calls.some((call) => call.url === "/destination"),
    false,
  );
  const keyless = await requestJSON(`${route}/test`, "POST", {
    baseURL: `http://localhost:${port}/v1`,
    model: "keyless",
  });
  assert.equal(keyless.status, 200);
  assert.equal(calls.at(-1)?.authorization, undefined);
  assert.equal(
    (await requestJSON(route, "PUT", `{"apiKey":"${secret}",?}`)).status,
    400,
  );
  assert.equal(
    (
      await requestJSON(route, "PUT", {
        ...draft,
        baseURL: `${baseURL}?token=${secret}`,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await requestJSON(route, "PUT", {
        baseURL,
        model: `invalid-${secret}`,
        apiKey: "replacement-fixture-key",
      })
    ).status,
    400,
  );

  const upload = async () => {
    const form = new FormData();
    form.append(
      "file",
      new Blob([pdfFixture()], { type: "application/pdf" }),
      "sample.pdf",
    );
    form.append("mode", "ai");
    return fetch(`${api}/documents`, { method: "POST", body: form });
  };
  const generated = await upload();
  assert.equal(generated.status, 201);
  assert.equal((await generated.json()).method, "AI · configured");
  assert.equal(calls.at(-1)?.authorization, `Bearer ${secret}`);
  await requestJSON(route, "PUT", { baseURL, model: "echo" });
  const echoed = await upload();
  assert.equal(echoed.status, 400);
  const error = (await echoed.json()).error;
  assert.equal(error.includes(secret), false);
  assert.match(error, /인증 정보/);
  assert.equal(
    (await requestJSON("/packs")).data.some(
      (item: PackRecord) => item.method === "AI · echo",
    ),
    false,
  );

  const beforeFailure = `${aiSettingsPath}.previous`;
  renameSync(aiSettingsPath, beforeFailure);
  mkdirSync(aiSettingsPath);
  assert.equal(
    (await requestJSON(route, "PUT", { baseURL, model: "new" })).status,
    400,
  );
  assert.equal((await requestJSON("/health")).data.model, "echo");
  rmdirSync(aiSettingsPath);
  renameSync(beforeFailure, aiSettingsPath);

  const cleared = await requestJSON(route, "PUT", {
    baseURL,
    model: "",
    apiKey: "",
  });
  assert.equal(cleared.data.hasApiKey, false);
  assert.equal((await requestJSON("/health")).data.aiConfigured, false);
  const restarted = await requestJSON(
    route,
    "GET",
    undefined,
    await startApp(),
  );
  assert.equal(restarted.data.model, "");
  assert.equal(restarted.data.hasApiKey, false);
});
