import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { screen } from "electron";

export async function memoSmokeTest({
  mainWindow,
  memoWindows,
  baseURL,
  userData,
  getTray,
  restarted,
}) {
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
  await click(memo, 'input[type="checkbox"]');
  await visible(
    memo,
    "document.querySelector('input').checked && !document.querySelector('input').disabled",
    "메모 저장 완료",
  );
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
    "isolated preload and frameless collapsed window",
    "expand and collapse with display boundary clamping",
    "checkbox save and prerequisite locks",
    "bidirectional main and memo progress synchronization",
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
