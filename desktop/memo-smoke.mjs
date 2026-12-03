import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { screen } from "electron";

function rendererActions() {
  const evaluate = async (window, code) => {
    try {
      return await window.webContents.executeJavaScript(code);
    } catch (error) {
      throw new Error(`Renderer check failed: ${code}`, { cause: error });
    }
  };
  const waitFor = async (condition, label) => {
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw new Error(`메모 창 검사 시간 초과: ${label}`);
  };
  const visible = (window, expression, label) =>
    waitFor(() => evaluate(window, expression), label);
  const clickWhenReady = (window, find, label) =>
    visible(
      window,
      `(() => {
      const element = ${find};
      if (!element || element.disabled) return false;
      element.click();
      return true;
    })()`,
      label,
    );
  const click = (window, selector) =>
    clickWhenReady(
      window,
      `document.querySelector(${JSON.stringify(selector)})`,
      selector,
    );
  const findButton = (window, text) =>
    clickWhenReady(
      window,
      `Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes(${JSON.stringify(text)}))`,
      text,
    );

  return { evaluate, waitFor, visible, clickWhenReady, click, findButton };
}

export async function quickChecklistSmokeTest({ mainWindow, restarted }) {
  const { evaluate, visible, click, findButton } = rendererActions();
  const quickName = "주말 체크리스트 검사";
  const quickTasks =
    "Array.from(document.querySelectorAll('.task-main b')).map(item => item.textContent)";
  const fillQuickInput = (selector, value) =>
    evaluate(
      mainWindow,
      `(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`,
    );
  await click(mainWindow, ".brand");
  if (restarted) {
    await findButton(mainWindow, quickName);
    await visible(
      mainWindow,
      `${quickTasks}.join(',') === '장바구니 챙기기'`,
      "재시작 후 간편 체크리스트",
    );
  } else {
    await findButton(mainWindow, "새 체크리스트");
    await visible(
      mainWindow,
      "document.activeElement?.id === 'quick-checklist-name'",
      "빠른 생성 입력 포커스",
    );
    await fillQuickInput("#quick-checklist-name", quickName);
    await fillQuickInput(
      ".quick-checklist-form input[maxlength='200']",
      "장보기",
    );
    await findButton(mainWindow, "체크리스트 만들기");
    await visible(
      mainWindow,
      `document.querySelector('h1')?.textContent === ${JSON.stringify(quickName)}`,
      "생성 후 체크리스트 열기",
    );
    await fillQuickInput(".quick-task-add input", "우유 사기");
    await evaluate(
      mainWindow,
      "document.querySelector('.quick-task-add').requestSubmit()",
    );
    await visible(
      mainWindow,
      `${quickTasks}.length === 2`,
      "목록에 할 일 추가",
    );
    await click(mainWindow, ".task-check");
    await visible(
      mainWindow,
      "document.querySelector('.task-check.done') !== null",
      "간편 할 일 완료",
    );
    await fillQuickInput(
      ".task-detail input[maxlength='200']",
      "장바구니 챙기기",
    );
    await findButton(mainWindow, "할 일 저장");
    await visible(
      mainWindow,
      `(${quickTasks})[0] === '장바구니 챙기기' && document.querySelector('.task-check.done') !== null`,
      "이름 수정 뒤 완료 유지",
    );
    await findButton(mainWindow, "우유 사기");
    await findButton(mainWindow, "할 일 삭제");
    await click(mainWindow, ".modal .button.danger");
    await visible(mainWindow, `${quickTasks}.length === 1`, "간편 할 일 삭제");
  }
  assert.equal(
    await evaluate(
      mainWindow,
      "document.querySelector('.task-check.done') !== null",
    ),
    true,
  );
}

export async function memoSmokeTest({
  mainWindow,
  memoWindows,
  baseURL,
  userData,
  getTray,
  restarted,
}) {
  const { evaluate, waitFor, visible, clickWhenReady, click, findButton } =
    rendererActions();
  await quickChecklistSmokeTest({ mainWindow, restarted });

  await visible(
    mainWindow,
    "document.querySelector('.run-nav') !== null",
    "메인 데이터 로드",
  );
  assert.equal(await evaluate(mainWindow, "typeof require"), "undefined");
  await findButton(mainWindow, "서버 순서 검사");
  await visible(
    mainWindow,
    "document.querySelector('h1')?.textContent === '서버 순서 검사'",
    "실행 상세",
  );
  await findButton(mainWindow, "메모 창으로 띄우기");
  await waitFor(() => memoWindows.size === 1, "메모 생성");
  const entry = [...memoWindows.values()][0];
  const memo = entry.window;
  await visible(
    memo,
    "document.querySelector('.memo-folded-heading strong')?.textContent === '서버 순서 검사'",
    "접힌 메모",
  );
  assert.equal(memo.getBounds().height, 96);
  assert.equal(memo.isAlwaysOnTop(), true);
  assert.equal(
    await evaluate(
      memo,
      "document.querySelector('.memo-drag span').textContent",
    ),
    "체크리스트",
  );
  assert.equal(await evaluate(memo, "typeof require"), "undefined");
  writeFileSync(
    path.join(userData, "memo-collapsed.png"),
    (await memo.capturePage()).toPNG(),
  );

  // Expanding a memo near a display edge must keep it inside that display.
  const area = screen.getDisplayMatching(memo.getBounds()).workArea;
  memo.setPosition(area.x + area.width - 300, area.y + area.height - 96);
  await click(memo, '[aria-label="체크리스트 펼치기"]');
  await visible(
    memo,
    "document.querySelector('.memo-shell')?.dataset.expanded === 'true' && document.querySelectorAll('input[type=checkbox]').length > 1",
    "메모 펼치기",
  );
  const expanded = memo.getBounds();
  assert.ok(expanded.x >= area.x && expanded.y >= area.y);
  assert.ok(expanded.x + expanded.width <= area.x + area.width);
  assert.ok(expanded.y + expanded.height <= area.y + area.height);
  assert.equal(
    await evaluate(
      memo,
      "document.querySelectorAll('input[type=checkbox]')[1].disabled",
    ),
    true,
  );

  // Use real renderer clicks to verify the API, dependency rules and both directions of sync.
  await click(memo, 'input[type="checkbox"]');
  await visible(
    memo,
    "document.querySelector('input').checked && !document.querySelectorAll('input')[1].disabled",
    "체크 저장과 다음 작업 잠금 해제",
  );
  await visible(
    mainWindow,
    "document.querySelectorAll('.task-check.done').length === 1",
    "메모에서 메인으로 동기화",
  );
  await click(mainWindow, ".task-check.done");
  await visible(
    memo,
    "!document.querySelector('input').checked && document.querySelectorAll('input')[1].disabled",
    "메인에서 메모로 동기화",
  );

  const request = async (route, method = "GET", body) => {
    const response = await fetch(`${baseURL}/api${route}`, {
      method,
      headers: { "Content-Type": "application/json", Origin: baseURL },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, `${route}: ${response.status}`);
    return response.json();
  };
  const currentRun = await request(`/runs/${entry.runId}`);
  const firstTaskId = currentRun.plan[0].id;
  const today = new Date();
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const dueToday = today.toLocaleDateString("sv-SE");
  const dueTomorrow = tomorrow.toLocaleDateString("sv-SE");
  const setDeadline = (id) =>
    request(`/runs/${id}/tasks/${firstTaskId}`, "PATCH", { dueDate: dueToday });
  await setDeadline(currentRun.id);
  const record = (await request("/packs")).find(
    ({ pack }) =>
      pack.id === currentRun.pack.id &&
      pack.version === currentRun.pack.version,
  );
  assert.ok(record);
  const repeatName = restarted ? "마감일 반복 재시작 검사" : "마감일 반복 검사";
  for (let i = 0; i < 2; i++) {
    const copy = await request("/runs", "POST", {
      recordId: record.recordId,
      name: repeatName,
      answers: currentRun.answers,
    });
    await setDeadline(copy.id);
  }

  await findButton(mainWindow, "오늘 할 일");
  await evaluate(mainWindow, "window.dispatchEvent(new Event('focus'))");
  const rows = (name) =>
    `[...document.querySelectorAll('.today-task')].filter(b => b.querySelector('small').textContent.startsWith(${JSON.stringify(name)}))`;
  const targetRow = `${rows(currentRun.name)}[0]`;
  const repeatRows = rows(repeatName);
  await visible(
    mainWindow,
    `${repeatRows}.length === 2`,
    "동일 이름 실행 표시",
  );
  const labels = await evaluate(
    mainWindow,
    `${repeatRows}.map(b => b.querySelector('small').textContent)`,
  );
  assert.match(labels[0], /1번째 실행/);
  assert.match(labels[1], /2번째 실행/);

  const holdRunsRead = async () => {
    await evaluate(
      mainWindow,
      `(() => {
      const fetchRuns = window.fetch;
      window.fetch = async (url, options) => {
        if (url !== '/api/runs') return fetchRuns(url, options);
        window.fetch = fetchRuns;
        const response = await fetchRuns(url, options);
        const data = await response.json();
        response.json = async () => data;
        await new Promise(resolve => { window.releaseRunsRead = resolve; });
        return response;
      };
      window.dispatchEvent(new Event('focus'));
    })()`,
    );
    await visible(
      mainWindow,
      "typeof window.releaseRunsRead === 'function'",
      "이전 실행 목록 응답 대기",
    );
  };
  const releaseRunsRead = () =>
    evaluate(
      mainWindow,
      `new Promise(resolve => {
    window.releaseRunsRead();
    delete window.releaseRunsRead;
    setTimeout(resolve, 100);
  })`,
    );

  await clickWhenReady(mainWindow, targetRow, "오늘 할 일에서 날짜 편집 열기");
  const dateInput = "document.querySelector('.task-detail input[type=date]')";
  await visible(
    mainWindow,
    `${dateInput}?.value === ${JSON.stringify(dueToday)}`,
    "기존 목표 날짜",
  );
  await holdRunsRead();
  await evaluate(
    mainWindow,
    `(() => {
    const input = ${dateInput};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(dueTomorrow)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`,
  );
  await findButton(mainWindow, "날짜·메모 저장");
  await waitFor(
    async () =>
      (await request(`/runs/${currentRun.id}`)).progress[firstTaskId]
        ?.dueDate === dueTomorrow,
    "목표 날짜 저장 확인",
  );
  await visible(
    mainWindow,
    "[...document.querySelectorAll('.task-detail button')].some(b => b.textContent.includes('날짜·메모 저장') && !b.disabled)",
    "날짜 저장 완료",
  );
  await releaseRunsRead();
  assert.equal(await evaluate(mainWindow, `${dateInput}.value`), dueTomorrow);
  await findButton(mainWindow, "오늘 할 일");
  await visible(
    mainWindow,
    `Boolean(${targetRow}?.closest('.today-group.upcoming'))`,
    "바뀐 날짜 분류",
  );

  await holdRunsRead();
  await click(memo, 'input[type="checkbox"]');
  await visible(
    memo,
    "document.querySelector('input').checked && !document.querySelector('input').disabled",
    "메모 저장 완료",
  );
  await visible(mainWindow, `!(${targetRow})`, "완료한 작업 숨김");
  await releaseRunsRead();
  assert.equal(await evaluate(mainWindow, `Boolean(${targetRow})`), false);
  await findButton(mainWindow, "서버 순서 검사");
  await click(memo, ".memo-task-text");
  await visible(
    memo,
    "document.querySelector('.memo-task-detail') !== null",
    "작업 안내 펼치기",
  );
  writeFileSync(
    path.join(userData, "memo-expanded.png"),
    (await memo.capturePage()).toPNG(),
  );

  await click(memo, '[aria-label="항상 위에 표시 해제"]');
  await waitFor(() => !memo.isAlwaysOnTop(), "항상 위 설정 해제");
  await click(memo, '[aria-label="항상 위에 표시"]');
  await waitFor(() => memo.isAlwaysOnTop(), "항상 위 설정 복구");
  await click(mainWindow, ".brand");
  await findButton(memo, "큰 창에서 보기");
  await visible(
    mainWindow,
    "document.querySelector('h1')?.textContent === '서버 순서 검사'",
    "큰 창에서 해당 실행 열기",
  );
  await findButton(mainWindow, "메모 창으로 띄우기");
  assert.equal(memoWindows.size, 1);

  // A reload must preserve the native expanded state, without showing the full app UI.
  memo.reload();
  await visible(
    memo,
    "document.querySelector('.memo-shell')?.dataset.expanded === 'true' && document.querySelector('input')?.checked",
    "새로고침 후 창·기록 복원",
  );
  await click(memo, '[aria-label="메모 접기"]');
  await visible(
    memo,
    "document.querySelector('.memo-shell')?.dataset.expanded === 'false'",
    "메모 접기",
  );
  assert.equal(memo.getBounds().height, 96);

  // Different executions have independent memo windows and progress.
  const runs = await fetch(`${baseURL}/api/runs`).then((r) => r.json());
  const other = runs.find((run) => run.name === "다른 지원 건 검사");
  await evaluate(
    mainWindow,
    `window.lifeKitDesktop.openMemo(${JSON.stringify(other.id)})`,
  );
  await waitFor(() => memoWindows.size === 2, "두 번째 실행 메모");
  const otherMemo = memoWindows.get(other.id).window;
  await visible(
    otherMemo,
    "document.querySelector('.memo-folded-heading strong')?.textContent === '다른 지원 건 검사'",
    "두 번째 메모 로드",
  );
  await click(otherMemo, '[aria-label="체크리스트 펼치기"]');
  await visible(
    otherMemo,
    "document.querySelector('input') !== null",
    "두 번째 체크리스트",
  );
  await click(otherMemo, 'input[type="checkbox"]');
  await visible(
    otherMemo,
    "document.querySelector('input').checked && !document.querySelector('input').disabled",
    "다른 실행 완료 저장",
  );
  assert.equal(
    (await fetch(`${baseURL}/api/runs/${entry.runId}`).then((r) => r.json()))
      .completed,
    1,
  );
  await click(otherMemo, '[aria-label="메모 닫기"]');
  await waitFor(() => memoWindows.size === 1, "메모 개별 닫기");
  await click(memo, '[aria-label="메모 닫기"]');
  await waitFor(() => memoWindows.size === 0, "모든 메모 닫기");
  assert.equal(mainWindow.isDestroyed(), false);
  await findButton(mainWindow, "메모 창으로 띄우기");
  await waitFor(() => memoWindows.size === 1, "닫은 메모 다시 열기");
  const reopened = [...memoWindows.values()][0].window;
  await visible(
    reopened,
    "document.querySelector('.memo-folded-heading > span')?.textContent.startsWith('1/')",
    "다시 연 메모 기록 유지",
  );

  // Test the actual close event without covering the user's desktop.
  mainWindow.setOpacity(0);
  reopened.setOpacity(0);
  mainWindow.showInactive();
  reopened.showInactive();
  await findButton(mainWindow, "설정 및 데이터");
  const select = "document.querySelector('.desktop-close-settings select')";
  const expectBehavior = (value) =>
    visible(
      mainWindow,
      `${select}?.value === '${value}' && !${select}.disabled`,
      "저장된 종료 설정",
    );
  const chooseBehavior = async (value) => {
    await evaluate(
      mainWindow,
      `{
      const input = ${select};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }`,
    );
    await expectBehavior(value);
  };
  await expectBehavior(restarted ? "tray" : "quit");
  if (!restarted) await chooseBehavior("tray");

  mainWindow.close();
  await waitFor(() => Boolean(getTray()), "시스템 트레이 아이콘 생성");
  assert.equal(mainWindow.isVisible(), false);
  assert.equal(reopened.isVisible(), true);
  await click(reopened, '[aria-label="체크리스트 펼치기"]');
  await visible(
    reopened,
    "document.querySelector('input')?.checked",
    "트레이 상태에서 체크리스트 사용",
  );
  getTray().emit("click");
  assert.equal(mainWindow.isVisible(), true);
  assert.equal(getTray(), undefined);

  if (restarted) await chooseBehavior("quit");
  else {
    mainWindow.close();
    await waitFor(() => Boolean(getTray()), "트레이 메뉴로 종료 준비");
  }

  return [
    "quick checklist creation, editing and persistence after restart",
    "isolated preload and frameless collapsed window",
    "expand and collapse with display boundary clamping",
    "checkbox save and prerequisite locks",
    "bidirectional main and memo progress synchronization",
    "latest deadline and checklist completion survive older runs responses",
    "repeated runs with the same name are distinguishable in Today",
    "task details and completed state",
    "always-on-top toggle",
    "open the same run in the main window",
    "reuse existing memo and preserve state on reload",
    "independent windows for separate runs",
    "close and reopen without losing saved progress",
    "default and persisted close behavior through the settings screen",
    "close to tray while keeping the checklist usable, then restore from tray",
    restarted ? "quit on main window close" : "quit from the tray menu",
  ];
}
