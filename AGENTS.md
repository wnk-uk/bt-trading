<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# BT (bitcoin trading) — 에이전트용 프로젝트 컨텍스트

> 다른 PC/세션에서 이어 작업할 때 먼저 읽을 것. 진행 상황은 `ROADMAP.md`, 검증 기준과 결과 기록은 `VALIDATION.md`.
> 최종 정리: 2026-11-29

## 컨텍스트 관리 (모든 PC 공통 · 필수)
- 이 저장소의 문서만이 프로젝트 컨텍스트의 단일 출처다. 어느 PC·세션이든 작업 시작 전에 **`git pull` → `AGENTS.md` → `ROADMAP.md` → `VALIDATION.md`** 순서로 읽는다.
- 개인 메모리·로컬 메모 등 PC별 저장소에 프로젝트 결정·진행 상황을 남기지 않는다. 남길 것은 전부 아래 문서에 쓴다.
  - `AGENTS.md`: 목표, 사용자 원칙, 구조, 운영, 현재 상태 요약 (바뀌면 즉시 고침)
  - `ROADMAP.md`: 할 일·완료 항목 (날짜 포함)
  - `VALIDATION.md`: 검증 기준, 시도 횟수, 결과
- 작업을 마칠 때마다 위 문서의 날짜·상태를 갱신하고 **커밋·푸시**해서 다른 PC가 같은 내용을 읽게 한다.
- 실행 환경: Node 24 (`.nvmrc`, `package.json` engines). Node 22.18 미만에서는 `.mts` 스크립트와 Next.js 16이 실행되지 않는다.

## 목표
- 업비트 원화마켓 **전체 종목**, **일봉** 기준 자동매매. stock-scope(`github.com/wnk-uk/stock-scope`)의 검증 원칙을 코인에 옮김.
- 자동매매 전에 **가상매매(과거 + 실시간)로 승률을 일정 기간 이상 수치화**해서 기법이 맞는지 먼저 확인한다. `VALIDATION.md` 기준을 통과하기 전에는 실주문 금지.

## 사용자 원칙 (확정)
- **승률이 최우선.** 승 = 수수료·슬리피지 포함 순수익 > 0 (1원이라도 벌면 승).
- **BTC는 비교 기준(벤치마크)일 뿐**, 매매 대상의 중심이 아니다.
- **비용은 모든 계산에 포함.**
- **초보자도 읽히게** (2026-11-29): 화면 문구는 쉬운 말 우선(살 때/팔 때 등), 전문 용어는 `lib/glossary.mts`에 뜻을 넣고 `app/components/Term.tsx`로 표시. 새 용어를 화면에 쓰면 사전에도 추가.
- **도구·데이터는 무료만 사용** (2026-11-29): 유료 API 키·유료 플랜 쓰지 않음. CoinGecko는 키 없는 공개 MCP/API(호출 제한 있음), context7는 무료 한도 안에서. 유료가 필요해 보이면 먼저 사용자에게 묻는다.
- 실시간 가상매매 통과 기준: 기법(변형)별 **시작 후 28일 이상 + 청산 30건 이상**.
- 거래대금 낮은 종목은 피하고, **시총 낮은 종목은 비중을 적게.**
- **과거 매매(과거 가상매매·시뮬레이션)는 회귀분석(백테스트)용 데이터**다 (2026-11-29). 앞으로 어떻게 매매할지는 차트 신호 단위로 다방면 검토 → **금액·비중 설정** → 그 기준에 따라 자동매매 순서로 간다 (금액·비중은 사용자가 정함, 그 전엔 실주문 금지).
- 기법은 **차트 기준**으로 설명한다: "어떤 선·가격·캔들 모양에서 진입/청산"으로. 차트 분석 기법별 설명·예시·과거 결과는 차트 가이드에 둔다. 기법마다 **시나리오 그림**(이상적인 모양, ①②③ 순서 설명)과 **실제 예시 차트**를 함께 보여주고, 판정에 쓴 구간(박스·되돌림 구간)은 차트에 색칠해 표시한다.
- 화면 메뉴 (2026-11-30 확정, 큰 메뉴에 마우스를 올리면 하위 메뉴 드롭다운): **트레이딩**(투자자 선별 `/trading` = 수익·승률 순위 · 원형 탁자 `/trading/roundtable` · 선별 투자자 관리 `/trading/selected` · 매매 기법 목록 `/trading/techniques` · 설정 `/trading/config`) · **매매 히스토리**(`/history`, 실제 돈으로 체결된 거래만) · **통계**(2026-11-30 현행화, 투자자 리그 실시간 체결만: 요약 `/stats` = 전체 체결·승률·손익, 날짜·판 이유·매도 방식·매수 신호(과거 기법 성적과 비교)·매수 시각별 / 체결 기록 `/stats/records` = 모든 투자자 체결 목록, 결과·날짜·종목·투자자 필터; `lib/leaguestats.mts`. 예전 일봉 기법 통계는 내림, `/trade`는 예전 링크용으로만 남음) · **차트 가이드**(차트 신호 `/guide` · 용어 사전 `/guide/terms`). 스크리너·종목 차트 화면은 두지 않는다. 헤더 오른쪽 "운영 모니터"(좁은 폭에선 숨김)와 모든 화면 하단 링크 = `/monitor`(arena 운영 모니터, 2026-12-06 — bt와 같은 Next.js·토큰·공용 조각으로 만들고, 데이터는 브라우저가 arena API `127.0.0.1:8080/api/monitor`·`/stream`(SSE)에서 직접 받음. 그래서 이 PC에서만 보임). 사용자 화면은 arena 이전 후에도 이 Next.js를 그대로 쓴다(2026-12-06 결정 — 데이터만 arena API로 바꿈). 통계는 한 줄에 하나씩 핵심 수치만. 모호한 "구분·기법" 표기 금지.
- 메인 PC는 잠자기 없음 — 스케줄 설계에 슬립/웨이크 고려 불필요.
- 사용자와는 한국어로 소통.

## 구조
- Next.js 16.4.6 (App Router) + `node:sqlite` + Node가 직접 실행하는 `.mts` 스크립트 (stock-scope와 동일 스택).
- `lib/` — 공용 로직. `strategy.mts`(규칙·비용·슬리피지 단일 출처), `exits.mts`(익절/손절 변형 `TPSL_VARIANTS`), `accum.mts`, `paper.mts`(실시간 가상매매), `sizing.mts`(투입액), `mcap.mts`(CoinGecko 시총), `explain.mts`(진입·청산 이유 문장), `history.mts`, `signals.mts`(차트 신호 34개 정의 + 신호 후 결과 집계, 기준선 = 아무 날이나 샀을 때), `investors.mts`(가상 투자자 리그: 매매 기법 목록·판단 방식·100만 원 계좌·등록부·세대 교체·매일 순위), `real.mts`(선별한 투자자·실제 체결 기록), `live.mts`(실시간 매매 엔진: 마감 처리·장중 익절/손절·DB 기록으로 실시간 계좌), `roundtable.mts`(원형 탁자: 매일 보고·규칙 기반 피드백), `context.mts`(투자자 context: 판단 방식·규칙·계좌·보유·고른 기법과 근거·자기 기준 후보 순위·최근 거래·계보·원형 탁자 — 사람·AI 공용, `GET /api/investors/:id/context` JSON, 화면은 순위·상세의 `context` 버튼 팝업), `glossary.mts`(용어 사전), `scenarios.mts`(차트 가이드 시나리오 그림용 가상 캔들 — 실제 판정 규칙으로 신호가 뜨는지 `test:signals`가 확인), `db.mts`.
- `app/` — 위 메뉴 + `/trading/[id]` 투자자 상세(쓰는 기법, 실시간·과거 100만 원 계좌, 평가액 흐름, 거래 내역, 선별하기), `/guide/[key]` 신호 상세, `/trade` 거래 상세(차트 포함). `/`는 `/trading`으로, `/investors`·`/stats/investors`·`/paper`·`/coin/[market]`·`/techniques`는 예전 링크 호환용 리다이렉트만. 선별은 서버 액션(`app/trading/actions.ts`).
- UI: Tailwind 4 + **shadcn/ui** (`components/ui/`, `components.json`, `lib/utils.ts`의 `cn`). 색은 하드코딩(zinc·emerald 등) 대신 `app/globals.css` 토큰만 쓴다 — `bg-card`·`text-muted-foreground`·`border-border` 등 + 매매 의미 색 `text-up`(수익·상승 = **빨강**)·`text-down`(손실·하락 = **파랑**, 국내 관례 — 캔들도 양봉 빨강·음봉 파랑)·`text-info`(실시간·보유·진입 = 청록)·`text-warn`(가설·경고)과 `*-soft` 배경. 차트 색도 가능하면 `var(--up)` 등 토큰. 다크 모드는 시스템 설정을 따름. 글꼴은 IBM Plex Sans KR 한 가족. 승률은 `WinScale`(기준선 점선·50% 실선 눈금)로 보여주고, 통계 상단은 신호별 검증 승률 분포(`WinStrip`). 공용 조각은 `app/components/ui.tsx`(`Chip`, `Panel`, `Stat`, `WinScale`, 상태 배지), 상단 메뉴 `app/components/Nav.tsx`. 차트 글자는 `CandleChart`의 `FS`(viewBox 단위)로 조절.
- 화면 캐시(`lib/techniques.mts` `ensure`, `lib/signals.mts`)는 `collect`가 전 종목 수집을 마칠 때 남기는 `paper_meta.data_version`으로 무효화한다 (없으면 `MAX(rowid)`). 차트의 이동평균 색은 `CandleChart`의 `SMA_COLOR`·`SmaLegend` 한 곳에서.
- 화면 수정 후에는 브라우저로 실제 화면을 보고 확인한다 (좁은 폭 포함). 표는 가로 스크롤 없이 읽히게, 보조 글씨도 12px 이상.
- 실시간 가상매매 **기록 로직**(`lib/paper.mts`, `npm run paper`, `daily`)은 유지한다 — 결과는 히스토리의 '실시간' 필터와 통계의 '실시간' 열로 본다.
- `scripts/` — 수집·시뮬레이션·연구·테스트 (`package.json` scripts 참고).
- `arena/` — **Java 스택 이전 작업** (2026-12-01 결정: bt를 Java 21 · Spring Boot · JADE · MyBatis · PostgreSQL · Spring AI · Ollama로 이전, Upbit 원화 유지). 설계 `arena/CLAUDE.md`·`arena/docs/`, Phase 0 결과 `arena/docs/PHASE0_REPORT.md`. 도구는 관리자 권한 없이 `C:\dev\tools`(JDK 21·Gradle·Ollama 포터블), DB는 Docker `arena-pg`. 실행: `arena/app`에서 `./gradlew bootRun --args='--arena.collector.enabled=true'` = 매시 1시간봉 수집 + 5분마다 1분봉 수집(`candle_1m`, 첫 실행은 과거 1년 받기 약 24시간) + 운영 모니터 API `127.0.0.1:8080/api/monitor`(스냅샷)·`/api/monitor/stream`(SSE 3초) — 화면은 bt `/monitor`, 8080 첫 화면은 그쪽 안내만, CORS는 `localhost:3000`·`127.0.0.1:3000`의 GET만(`MonitorCors`). 매시 수집 뒤 하루 한 번 매매 기법 성적표(`technique_stat`, bt 기법 목록 2,108개) 다시 계산. 투자자는 1명 = JADE 에이전트 1개(`arena.agent`, 플랫폼 포트 127.0.0.1:1099만), 돈 계산·기록은 엔진이 원장으로. `--arena.investors.enabled=true`를 더 주면 실시간 리그(`LiveLeague`: 매시 수집 뒤 마감 처리 + 5초마다 익절·손절 가격 확인, 가상 체결만; 운영 모니터(`/monitor`)의 "투자자 리그" 패널에 마감·수익률·순위·체결이 실시간으로 보임). arena 리그는 **원형 탁자로 학습**한다(2026-12-06 사용자 결정, bt 리그의 "판단에 반영 안 함"과 다름): 매일 UTC 날짜가 바뀐 뒤 첫 마감(보통 KST 09시)에 `RoundTable`이 보고(`roundtable_report`) + 1위·바로 위 순위가 뒤 투자자에게 상세 피드백(`roundtable_feedback`: 계좌·끝난 거래·낙폭·현금 비중·보유·오늘 매매·내 1순위 기법의 네 기준 순위·판단 차이·제안 1개와 리그 전체 근거)을 남기고, `Learning`(규칙, 무료·재현 가능)이 판단을 바꾼다 — 투자자별 시작(또는 마지막 변경) 7일 뒤부터, 같은 제안을 3일 이상 받았고 오늘도 리그 전체 수익(최근 7일)으로 0.5%p 이상·양쪽 10명 이상 앞설 때 하루 1항목, 다른 투자자와 같은 판단이 되면 안 함. 7일 뒤 리그 중간값 대비 수익이 바뀌기 전보다 나빠졌으면 되돌림(`investor_learning`: learn/keep/revert). 대조군 없이 전원 학습(사용자 선택). 바뀐 판단은 JADE 에이전트에 큐로 전달되고 다음 마감에 기법을 다시 고름(`investor.judged_at` 이전 고르기는 안 씀). **분봉 판단 축**(2026-12-08 사용자 결정, bt에 없는 arena 첫 확장): `entry` 매수 시점(now 마감 직후 바로 / dip 마감가 −1% 지정가로 50분 기다림 / breakout +0.5% 넘으면 삼, 50분 안에 안 오면 취소 — `investor_entry`) · `trail` 이익 지키기(no / yes = 산 값보다 +3% 넘은 뒤 그 뒤 최고가에서 −3%면 매도). 규칙은 `PriceRules` 하나로 5초 현재가·1분봉·재현(1시간봉)이 같이 씀. 판단 키는 bt 17축 그대로 + 기본값(now·no)이 아닐 때만 `|entry=dip|trail=yes`가 붙음(그래서 gen0 = bt 그대로). 실시간 리그 204명은 V6에서 entry = 번호 mod 3, trail = 3명씩 번갈아로 나눔(전원 학습이라 선택마다 비교할 투자자가 있어야 해서; 다른 축·`judged_at`은 그대로). **익절·손절은 1분봉으로도 확인**(2026-12-07 비교에서 5초 확인이 잠깐 찍은 목표가를 놓친 것 발견): 1분봉 수집(5분마다) 직후 `LiveLeague.minuteCheck`가 보유마다 마지막 확인 뒤 분봉을 순서대로 봄(손절 먼저, 시가 갭은 시가, 익절은 목표가 지정가). 그래서 매도가 찍힌 뒤 몇 분 늦게 기록될 수 있음. 테스트는 JADE 포트 1199(`arena.jade.port`)를 써서 실시간 리그가 켜져 있어도 돌릴 수 있음. 1회성 명령(bt 캔들 가져오기 `--import-bt`, 기법 성적 다시 계산 `--technique-stats`, bt 실제 마감과 투자자 규칙 비교 `--verify-bt-close=파일` — 파일은 `node arena/tools/close-fixture.mts <봉>`)은 `--spring.main.web-application-type=none`을 함께 준다. 이전 완료 전까지 기존 Next.js 리그가 운영 기준.

## 체결·비용 가정
- t일 종가로 신호 → **t+1 시가 체결**. 수수료 편도 0.05%.
- 슬리피지 편도: 20일 평균 거래대금 ≥200억 0.1%, ≥5억 0.3%, <5억 0.5% (업비트 호가 실측 기반).
- 익절/손절: 일봉 고가·저가로 판정, 시가가 이미 손절가 아래·익절가 위면(갭) **시가 체결**(2026-11-29부터 갭 익절 포함), 그 외 같은 날 둘 다 닿으면 **손절 우선**, 30일 경과 시 정리. 실제 장중 도달 순서는 `scripts/watch.mts`(웹소켓, 모의)가 별도 기록.
- 투입액(`lib/sizing.mts`): 기본 100만 × 거래대금 가중 × 시총 가중(실시간만), 상한 = 거래대금의 0.5%.

## 현재 상태 (2026-11-29)
- 실시간 가상매매 변형: `regime`/`noregime`(추세), `ext10`, `bo-tpsl`(매집 후 돌파 + 익절10/손절20), `bo-tight`(박스돌파 + 익절20/손절5, 2026-11-29 가설 추가).
- 차트 신호 연구 1차 (2026-11-29, `/guide`·`/stats`): 10일 보유 기준 추세·돌파 계열(박스권 상단 돌파, 60일 신고가, 20일선 눌림, 정배열, 골든크로스 20/50)은 기준선보다 승률이 높고, 반전 계열(망치형, RSI 과매도, 볼린저 하단, MACD 0선 아래, 상승 장악형)은 기준선보다 낮음. 단 어느 신호도 비용 후 승률 50%를 넘지 못함.
- 가상 투자자 리그 (2026-11-29 시작, 2026-11-30 원칙 확정): **투자자에게 정해진 매매 규칙은 없다.** 투자자 = 판단 방식 17가지 축(2026-11-30 확장, 조합 약 265만): 고르기 — 지표(승률/거래당/수익 플러스 중 승률)·기간(전체/3개월/1개월/1주)·최소 거래(30/100)·매도 방식 선호·BTC 조건·기법 수(1/3)·주기(매일/매주)·최근 성적 가중·꺾이는 기법 제외·자기 손해 기법 제외(7일) / 매수 — 거래대금(100억+/50억 미만)·24시간 15%+ 급등 제외·시간대(낮/밤)·BTC 24시간 −3% 시 쉼·확인 신호(다른 신호 3시간 내)·최대 보유(3/5/10)·계좌 −10% 시 쉼. 각자 그 시점까지 끝난 거래의 성적(`technique_stats_v2.weekly`)만 보고 매매 기법 목록 2,108개(차트 신호 34 × 매도 31 × BTC 조건 2)에서 골라 100만 원(동시 최대 5종목, 종목당 평가액 1/5)으로 매매. 1세대 204명 = 판단 조합 768개 중 고정 시드로 뽑음. 매매 시작일(설정 `/trading/config`, `paper_meta.league_start`, 오늘 이후만) 이후 새 시세로만 — 과거 성적은 판단 자료·참고. 매일 수익 순위·승률 순위 기록(`league_daily`). 28일마다 실시간 계좌 수익률 하위 절반 교체, 첫 선발 2026-12-26. 사용자가 투자자를 선별(`selections`)하면 나중에 실제 돈으로 따라 함 — 실주문은 최종 후보 통과 + 금액·비중 결정 전에는 연결하지 않음(`real_trades`는 비어 있음). 투자자는 LLM 에이전트가 아니라 규칙 코드(무료 원칙). 매일 원형 탁자: 각자 계좌·보유·오늘 매매 공유 + 수익 1위·바로 위 순위에게 자기 기준으로 피드백(규칙 문장, 판단에 반영 안 함). 매매 시작일 2026-11-30.
- **리그는 1시간봉 기준** (2026-11-30 사용자: 하루 한 번 매수로는 데이터가 안 쌓임). `candles_1h`(UTC 'yyyy-mm-ddTHH:00Z', 1년 보관, `npm run collect:1h`), `lib/universe1h.mts`(지표는 일봉 코드 그대로 봉 단위: 20일선 → 20시간선, 유동성은 최근 24시간 거래대금 합, BTC 280일선 조건은 전날 일봉). 기법 매도: 보유 3/6/12/24/48시간 · 익절 2~12% × 손절 1~8%(최대 72시간) · 20시간선 이탈. 판단 기간: 보관한 전 기간/3개월/1개월/1주, 다시 고르기 매일/매주. 엔진은 매시 정각 마감 처리, 기법 성적은 하루 한 번 다시 계산. 일봉 화면(통계·차트 가이드·기존 기법)은 그대로.
- 결론 요약: 현재 기법들은 2025~26(특히 2026) 구간에서 비용 후 기대값이 음수. 손절 조정·BTC 국면 필터로는 해결 안 됨 → 다음 과제는 "2026년 돌파 실패 원인 분석", "새 비용 기준 파라미터 재선정" (`ROADMAP.md`).
- 승률 80%대 설정(익절 작게/손절 넓게)은 가능하지만 기대값이 0 근처·음수라 채택하지 않음.

## 운영 (메인 PC: Windows, `C:\dev\bt`)
- 매일 KST 09:10 `scripts/daily.bat` → `npm run daily` (collect → mcap → paper → league). 작업 스케줄러 `bt-daily`.
- 로그인 시 `node scripts/watch.mts` 상시 실행. 작업 스케줄러 `bt-watch`. 로그는 `logs/`.
- **실시간 매매 엔진** `npm run live` (로그인 시 작업 스케줄러 `bt-live` → `wscript scripts/hidden.vbs scripts/live.bat` 창 없이, 시간 제한 없음·실패 시 1분 후 재시작, 로그 `logs/live.log`): 매시 정각 직후 전 종목 1시간봉 수집 → (하루 한 번) 기법 성적 → 마감 처리(마감 기준 매도 · 주기가 된 투자자 기법 다시 고르기 · 업비트 현재가로 매수), KST 09시엔 원형 탁자. 장중 웹소켓 체결가로 익절·손절 즉시 기록, 현재가 1분·평가액 1시간마다 저장. 가상 체결만(주문 없음). 투자자 실시간 계좌는 이 기록(`league_trades`)으로 계산하고 일봉 가정은 과거 참고에만 쓴다.
- 웹 서버: `npx next build` 후 `npx next start -p 3100`.
- 업비트 일봉은 KST 09:00에 마감 — 그 전엔 전날 봉이 최신인 게 정상.

## 다른 환경에서 시작하기
0. Node 24 준비 (`nvm install` — `.nvmrc` 사용)
1. `npm install`
2. `npm run collect` — `data/bt.db` 생성 (git에 없음, 수 분 소요). 이어서 `npm run mcap`.
3. `npm run dev`
- **주의:** 실시간 가상매매 기록(`paper_trades`, `watch_events`, 변형별 시작일)은 메인 PC의 `data/bt.db`에만 있고 재생성 불가. 다른 환경의 DB는 과거 시뮬레이션·개발용으로만 쓰고, 실시간 가상매매 판정은 메인 PC 기준.

## 검증 명령
- `npm run test:strategy` (미래 데이터 누출), `npm run test:signals` (차트 신호 미래 데이터 누출), `npm run test:investors` (투자자 매매 = 기존 계산, 미래 누출 없음), `npm run test:paper` (실시간 = 과거 일치, 약 3.5분), `npm run test:explain` (설명 = 시뮬레이션 일치), `npx tsc --noEmit`.
- 규칙을 바꾸면 위 테스트를 돌리고 결과·시도 횟수를 `VALIDATION.md`에 기록.
