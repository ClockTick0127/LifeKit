# LifeKit 개발 지침

- 일반 기능 개발과 검증은 로컬에서 진행한다. 브라우저 UI는 `npm run dev`, 데스크톱 동작은 `npm run desktop:dev` 또는 `npm run desktop:build` 후 `npm run desktop:smoke -- --local --memo`로 확인한다.
- Windows EXE 패키징은 사용자가 명시적으로 요청했을 때만 진행한다. 요청을 받은 뒤 로컬 검증을 마치고 `npm run desktop:dist` 또는 동등한 패키징 명령을 실행한다.
- 사용자에게 보이는 변경과 버전별 EXE 이력은 [docs/changelog.md](docs/changelog.md)에 기록한다.
- 사용자가 **코드 검토** 또는 **코드 리뷰**를 요청하면 [docs/SKILL.md](docs/SKILL.md)를 읽고 해당 지침을 적용한다.
- 커밋과 푸시는 사용자가 직접 진행한다. 사용자가 특정 작업을 명시적으로 지시한 경우에만 해당 커밋 또는 푸시를 수행한다.
