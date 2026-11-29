# Windows 데스크톱 구조

React 프론트와 Express 백엔드는 기존 폴더에 그대로 둡니다. Electron의 main 프로세스는 `backend/src/runtime.ts`를 번들한 모듈을 호출해 SQLite와 루프백 API를 시작하고, 그 주소를 격리된 앱 창에 표시합니다. 사용자에게 터미널이나 포트 설정을 요구하지 않습니다.

```text
LifeKit.exe (Electron / 자체 Node 런타임)
  ├─ desktop/main.mjs: 앱 창, 단일 실행, 메뉴, 종료 처리
  ├─ desktop/memo-window.mjs: 실행별 작은 메모 창과 크기·고정 제어
  ├─ desktop/preload.cjs: 격리된 창 조작 인터페이스
  ├─ desktop-dist/backend.mjs: Express + Core + 저장 로직 번들
  ├─ node_modules/pdfjs-dist: PDF 분석과 worker
  └─ frontend/dist: React 화면과 정적 리소스

%APPDATA%/LifeKit/
  ├─ .env: AI 제공자 설정
  ├─ desktop-settings.json: 메인 창 닫기 동작 설정
  └─ data/lifekit.sqlite: 문서·가이드·진행 기록
```

루프백 서버는 포트 0으로 실행해 비어 있는 포트를 할당받습니다. API의 Origin 검사는 실제 서버 포트를 사용합니다. 앱 창은 Node integration을 사용하지 않고 context isolation·sandbox·webSecurity를 활성화합니다. 불필요한 권한 요청과 외부 페이지 이동은 허용하지 않습니다. 별도의 IPC 파일 접근 API는 노출하지 않습니다. 연결된 원본 PDF는 격리된 별도 문서 창에서 엽니다.

사용자 설정 파일은 설치 리소스의 예제를 첫 실행 때만 복사합니다. 다음 실행부터는 기존 파일을 보존합니다. 종료 시 HTTP 연결과 SQLite를 닫아 기록을 유지합니다.

`electron-builder.json`은 사용자 계정 설치형 NSIS와 설치 없는 portable 타깃을 정의합니다. N-API 기반 PDF 보조 라이브러리는 런타임 의존성으로 포함하며 `.node` 파일은 패키저가 asar 밖에 배치합니다. 빌드 결과와 테스트 데이터는 Git에서 제외합니다.

## 작은 메모 창

실행 화면의 **메모 창으로 띄우기**는 동일한 로컬 서버를 사용하는 별도 Electron 창을 엽니다. 처음에는 300×96 크기로 제목과 진행률을 표시하고, 펼치면 360×520 크기에서 체크리스트를 표시합니다. 크기는 화면 작업 영역을 넘지 않도록 보정합니다. 메모는 프레임 없이 표시하며 상단 드래그 영역, 접기·펼치기, 항상 위에 표시, 닫기를 제공합니다.

`preload.cjs`는 메모 열기·크기 변경·고정·닫기·큰 창으로 이동하는 제한된 동작만 노출합니다. 메인 프로세스는 IPC를 보낸 창과 최상위 프레임의 출처를 검사하고, 일반 창의 메모 제어 요청과 메모 창의 새 창 생성 요청을 거절합니다. 파일 시스템 접근과 임의 IPC 호출은 노출하지 않습니다. PDF 창에는 preload를 주입하지 않습니다.

체크리스트 UI는 `frontend/src/Memo.tsx`와 `memo.css`에 있습니다. 진행 변경은 기존 API와 규칙 엔진으로 저장하고, `BroadcastChannel`로 같은 앱의 다른 창에 갱신을 알립니다. 창에 포커스가 돌아올 때도 진행을 다시 읽습니다. 각 실행에는 메모를 하나만 열고, 다른 실행은 독립 창으로 관리합니다.

**설정 및 데이터**의 메인 창 닫기 설정은 `desktop/settings.mjs`가 관리합니다. 트레이 모드에서 창을 닫으면 체크리스트는 계속 표시되고 LifeKit 트레이 아이콘에서 메인 창을 복원할 수 있습니다. 앱 메뉴나 트레이의 종료 항목은 SQLite를 닫고 프로세스를 종료합니다.

`npm run desktop:build` 후 `npm run desktop:smoke -- --local --memo`를 실행하면 패키징 전에 체크리스트와 트레이 동작을 확인할 수 있습니다. 검사 데이터와 화면 캡처는 `test-results/desktop-*`에 저장합니다.

## 전체 백업과 복원

`npm run desktop:dev`로 실행한 로컬 개발 앱의 **설정 및 데이터 → 로컬 저장소 → 전체 백업과 복원**에서 사용할 수 있습니다.

1. **전체 백업 저장**을 눌러 `.lifekit-backup` 파일의 위치를 선택합니다. 가이드·초안·버전, 실행과 진행 기록, 추출한 문서 내용과 PDF 원본이 함께 저장됩니다.
2. 다른 PC의 로컬 개발 앱에서 같은 파일을 **백업에서 복원**으로 선택하면 파일을 검사한 뒤 가이드·버전·실행·PDF 개수를 표시합니다.
3. **자동 백업 후 복원**을 선택하면 현재 데이터를 `%APPDATA%\LifeKit\data\backups` 아래에 먼저 저장하고 전체 데이터를 교체합니다. 복원 뒤 이전 상태로 돌아가려면 성공 화면에 표시된 자동 백업 파일을 같은 메뉴에서 선택합니다.

백업에는 AI 설정 파일과 데스크톱 앱 설정을 포함하지 않습니다. 복원 후 설정 화면이 갱신되고 이전 데이터로 열어 둔 체크리스트와 문서 창은 닫힙니다.

백업은 SQLite의 `VACUUM INTO`로 일관된 파일을 만들고 형식 버전을 기록합니다. 복원은 선택한 파일의 임시 사본에서 SQLite 무결성, 형식 버전과 데이터 참조를 검사한 뒤 한 트랜잭션에서 저장소의 레코드를 교체합니다. 파일 선택과 확인은 Electron의 메인 프로세스에서 처리합니다.
