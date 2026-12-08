# EWB-JS (Modern HTML5 EPUB Web Engine)

표준 HTML5 DOM, CSS Multi-column, Shadow-free 독립 iframe 격리 및 3-슬롯(Triple Slot) 0ms 챕터 전환을 제공하는 모듈형 웹 EPUB 뷰어 코어 엔진입니다.

코어 엔진(`EwbEngine`)은 순수 파싱·조판·페이지/챕터 전환만 담당하며, 테마·단축키·번역·TTS·자동 스크롤·진단 같은 모든 애플리케이션 기능은 `HookBus`와 `EngineContext`를 통해 외부 플러그인(`Mod`)으로 조립해 사용합니다. (`EwbEngine`과 `ChapterFrame` 내부 구현은 공개 계약을 그대로 유지한 채 각각 `core/engine/*` · `core/frame/*` ESM 컴포넌트 파사드로 구조화되어 있으며, 단방향 의존성으로 조립됩니다.)

---


## 라이브 데모 (GitHub Pages 테스트 페이지)

별도 빌드나 서버 없이 브라우저 메모리에서 `ewb-js` 코어 기능을 바로 체험할 수 있는 테스트 페이지를 제공합니다.

- **데모 바로가기**: (https://ustaric.github.io/ewb-js/docs/)
- **주요 확인 기능**:
  - **내장 안내 문서**: 외부 파일 없이도 다단 조판, 표, 인라인 SVG 미디어 감지(`hasChapterMedia()`), `scrolled` 스냅 맵(`getScrolledSnapMap()`), 본문 검색(`search()`), EPUB CFI 이동을 즉시 테스트할 수 있습니다.
  - **로컬 EPUB / TXT 업로드**: `.epub` 파일과 `.txt` 파일(`UTF-8` / `EUC-KR` 자동 판별 및 챕터 자동 분할)을 드래그 앤 드롭으로 열람할 수 있으며, 모든 파싱은 브라우저 내부에서만 처리됩니다.
  - **실시간 조판 · 테마 · 진단 확인**: `paginated` / `scrolled` 전환, `triple` / `single` 슬롯, `setTheme()` + `onThemeChange` 전체 UI 테마 동기화, `suspend()` / `resume()` 및 온디맨드 진단 스냅샷(`getDiagnosticsSnapshot()`)을 실시간으로 확인할 수 있습니다.

로컬에서 테스트 페이지를 직접 실행하려면 저장소 루트에서 정적 HTTP 서버를 띄운 뒤 `/docs/` 경로로 접속하세요.

    npx serve .
    # 또는
    python -m http.server 8080
    # 브라우저 접속: http://localhost:8080/docs/

## 주요 특징

- **독립 iframe 격리 렌더링 (`ChapterFrame`)**: 각 챕터(Spine)를 독립 iframe으로 마운트해 챕터 간 CSS 오염을 막고 표준 EPUB CFI 무결성을 유지합니다. 프롤로그/루트 `<html>` 태그 기반 XHTML 판별(`detectXhtmlDocument`)과 `parsererror` 감지 시 `text/html` 1회 자가 폴백, `abort` 시 대기 중 로드의 즉시 해제, 백그라운드 탭 `requestAnimationFrame` 타임아웃 상한(120ms), 지연 이미지 `Spacer`/스냅 맵 재동기화(60ms 디바운스), 옵션 객체 `null` 안전 정규화 및 읽기 전용 조판 스냅샷 조회(`getLayoutSnapshot()`)를 내장합니다.
- **단일 / 트리플 슬롯 전환 & 경합 방어 (`SlotController`)**: `slotMode: 'triple'`(현재 ± 1 챕터 유휴 사전 조판으로 0ms 전환)과 경량 `'single'` 모드를 생성자나 런타임(`setSlotMode()`)에서 자유롭게 전환할 수 있으며, 프리로드 실패 프레임 즉시 회수·`FAILED` 프레임 재사용 차단·승격 중 프레임(`_promotingFrame`) 보호·`_transitionToken` 기반 동시 전환 락 방어·`_sessionToken`/`_preloadToken` 세대 검증·마운트 중 대기 슬롯 설정 동기화(`setPendingLayoutOptions()`)를 내장합니다. 또한 `EwbEngine.suspend()` / `resume()`(`EngineState.SUSPENDED`)과 연동되어 절전 전환 시 프리로드 파이프라인을 즉시 중단(`pausePreload()`)하고 대기 슬롯(`prevFrame`, `nextFrame`)을 일괄 해제하며 재개 시 복원(`resumePreload()`)합니다.
- **짝수 베이스라인 조판 & 한 줄 스냅 (`ViewportSnap`, `PaginatorLayout`)**:
  - `paginated` 모드: 1단/2단(`auto`, `single`, `double`) CSS Multi-column 조판(2단 물리 최소폭 `240 + gap` 미달 시 1단 자동 일치), 2단 마지막 페이지 홀수 컬럼 여백 보정 및 미세 가로 오버플로우 허용(`microTolerance` 4~24px)·DOM 최대 스크롤 한계(`domMaxScroll`) 기반 `atEnd` 데드락 방지
  - `scrolled` 모드: 가용 높이 기반 정수 줄 높이 스냅, `overscroll-behavior: contain` 네이티브 스크롤 격리, 상단 소형 빈 줄 스킵(`skipLeadingBlankLines`), 하단 걸침 줄 `clip-path` 마스킹(이미지 상단 화면 하단 마스킹 및 표 셀 등 반 줄 어긋난 교차 줄 최하단 5줄 이내 동시 마스킹·위쪽 온전한 줄 보호 포함), 이미지 포함 챕터 마운트/프리로드 시 사전 페이지 경계 맵(`mediaSnapMap`, 기본 `true`) 산출로 이미지 2페이지 걸침 연속 흐름을 허용하면서 상·하단 글자 잘림 차단 및 대칭 `prev/next` 스냅, `prevPage` 시 상단 이미지 구간 `topOffset` 오차 방어, 텍스트 및 비텍스트 말미 요소(`hr`, `audio[controls]`, `iframe`, `object`, `embed`) 실측 기반 정수배 End Spacer 마감, 네이티브 스크롤 140ms 정착 동기화(`onNativeScrollEnd`), UTF-16 서로게이트 경계 보호 및 `display: contents` 래퍼 라인 수집 지원
- **스타일·테마 3계층 분리**: 코어 레이아웃(`#ewb-core-layout-style`), 사용자 타이포그래피(`#ewb-user-style`), 색상 테마(`#ewb-theme-style`)가 분리되어 `setTheme()` 호출 시 재조판 없이 0ms 색상 전환이 가능합니다. `getThemeCss()`는 테이블·코드·루비 등 폭넓은 인라인 요소 색상 상속과 블록 배경 투명화를 제공하며 `.tts-reading-highlight` 및 `.ewb-recovery-placeholder` 배경은 보호합니다.
- **입력 출처(`source`) 전파 계약**: 이동·스크롤·재조판 API가 선택적 `source` 식별자(`'keyboard'`, `'mouseWheel'`, `'touchTap'`, `'touchScroll'`, `'nativeTouch'`, `'gamepad'`, `'autoScroll'`, `'tts'` 등)를 수용해 엔진 추적 로그와 `relocate` / `onRelocate` payload에 `trigger` + `source`를 일관 전달합니다. `scrollByPixels()`는 고빈도 연속 스크롤 부하를 줄이기 위한 선택적 `silentRelocate` 옵션도 지원합니다.
- **온디맨드 진단 계측 계약 (`diagnostics`, `getDiagnosticsSnapshot`)**: `diagnostics: false`(기본) 시 오버헤드 0%를 유지하면서, 디버그/진단 모드 시 `setDiagnosticsEnabled(true)`로 전환해 프레임 마운트 4구간 타이밍(`onFrameReady.timings`), 재조판 소요시간(`onRelayout.durationMs`), 구간별 타이밍(`timings`: `lastOpenMs`, `lastParseMs`, `lastRelayoutMs`, `lastGoToMs`), 슬롯 토큰 경합 카운터(`staleSessionDrops`, `stalePreloadAborts`, `transitionLockSkips`, `preloadFailCount`), 활성 Blob/타이머/`iframe`/리스너 개수를 즉시 실측·조회할 수 있는 진단 스냅샷과 `'diagnostics'` 이벤트를 제공합니다.
- **Mod/Plugin 확장 아키텍처 (`HookBus`, `EngineContext`)**: 12개 라이프사이클 훅(`priority` 정렬 및 인터셉트 지원), `registerApi()` / `getApi()` / `listApis()` 공용 API 레지스트리, `engine.use(mod)` / `engine.unuse(modOrName)` 수명주기 관리, `createChapterFrame()` 추적형 프레임 팩토리 및 순수 기준 비교 계측(`getLayoutSnapshot()`, `measurePureBaseline()`)을 제공합니다.
- **EPUB 2.0 / 3.0 표준 파싱, 리소스 보안 정책 & 자동 GC (`ZipReader`, `EpubParser`, `ResourceResolver`)**: `fflate` 기반 ZIP 해제(`unzip` 비동기 우선 + `unzipSync` 동기 폴백, 커스텀 `customUnzip` 주입 및 UTF-8/UTF-16 BOM 디코딩 지원), `container.xml` → `OPF` → `Nav`/`NCX` 파싱(EPUB 3 네임스페이스·중첩 `<ol>` 및 NCX 부모 `<navLabel>` 우선 탐색 포함), HTML5 폴백 시 `html[xmlns]` 정리, DRM 및 손상 `encryption.xml` 구분(`DRM_PROTECTED` / `MALFORMED_ENCRYPTION_XML`), CSS `@import`/`url()`·`srcset`(`data:` URI 내부 쉼표 보존)·SVG 참조(`image`/`use`/`feImage`)의 재귀 Blob 치환, 위험 스킴(`javascript:`, `vbscript:`, 위험 `data:`, `<embed>`/`<object>` 내 `data:image/svg+xml`) 상시 차단, 선택적 외부 URL 차단(`blockExternalUrls`)·누락 리소스 안전 정리(`handleMissingResources`)·미해결 알림(`onUnresolvedResource`, `<style>`/`[style]` 통계 포함), 비-Blob 검색용 원시 HTML 로드(`loadChapterRawHtml()`), `ResourceResolver.getStats()`를 통한 실시간 Blob URL 캐시 통계 확인 및 `destroy()` 시 일괄 `URL.revokeObjectURL()` 정리를 수행합니다.
- **표준 EPUB CFI 코덱 (`CfiCodec`)**: 단일 점 CFI, 2분할/3분할 범위 CFI 인코딩·디코딩(대괄호·`^` 이스케이프 및 `:offset[;s=b]`·`@x:y` 어서션 호환), `[id]` 힌트 기반 DOM Range 복원, `ELEMENT_NODE` 경계 정규화, 엔진/조판 주입 노드 제외 및 연속 형제 텍스트 노드 누적 오프셋 보정, 시작점 비교 메서드 및 독립 헬퍼(`compareStart`, `isSameStart`, `compareCfiStart`, `isSameCfiStart`)를 지원합니다.
- **Foliate 호환 브릿지 (`FoliateCompatView`)**: 기존 `foliate-view` 호출 코드에서 점진적으로 전환할 수 있도록 `flow`/`max-column-count`/`margin`/`max-inline-size` 속성, `configure()` 초기 옵션 주입 및 `disconnectedCallback()` 자동 정리까지 지원하는 `<ewb-compat-view>` Web Component 어댑터를 기본 내장합니다.

---

## 요구 사항 및 의존성

- **브라우저 환경**: ES Modules, `DOMParser`, `Blob`, `ResizeObserver`, CSS Multi-column을 지원하는 모던 브라우저
- **필수 외부 패키지**: `fflate` (ZIP 압축 해제용 — `ZipReader.js`에서 `unzip`, `unzipSync` 사용)

    npm install fflate

---

## 디렉터리 구조

    ewb-js/
    ├── index.js                  # 공식 공개 진입점 (createEpubEngine 및 핵심 부품 Export)
    ├── package.json              # 패키지 및 프로젝트 설정
    ├── API.md                    # 상세 API 및 플러그인 레퍼런스
    ├── AGENTS.md                 # AI 에이전트 개발 프로토콜 및 아키텍처 규범
    ├── readme.md                 # 사용설명서
    ├── core/
    │   ├── EwbEngine.js          # 엔진 오케스트레이터 & 공개 API (ESM Component Facade)
    │   ├── SlotController.js     # single / triple 슬롯 및 0ms 챕터 전환
    │   ├── ChapterFrame.js       # 단일 챕터 iframe 수명주기 & 조판 (ESM Component Facade)
    │   ├── HookBus.js            # 12대 라이프사이클 훅 중계소
    │   ├── EngineContext.js      # Mod용 공식 API 집합소 & registerApi 레지스트리
    │   ├── engine/
    │   │   ├── engineThemeUtils.js             # 테마 정규화, 테마 CSS 및 레이아웃 옵션 정규화
    │   │   ├── engineBookNavigationHelper.js   # href 해석, TOC 스파인 역추적 및 본문 검색
    │   │   ├── engineCoreHooks.js              # 기본 코어 5대 HookBus 핸들러 등록기 (Priority 999)
    │   │   ├── engineDiagnosticsHelper.js      # 엔진 온디맨드 진단 스냅샷 조합기
    │   │   └── engineNavigationController.js   # 이동, 스크롤, 현재 위치/CFI 및 relocate 컨트롤러
    │   └── frame/
    │       ├── frameDomUtils.js                # 대기 타이밍, XHTML 판별, 스타일/iframe 속성 유틸
    │       ├── frameClipAndMetrics.js          # scrolled 하단 마스킹 및 텍스트 잘림·문단 계측
    │       ├── frameEventBinder.js             # 내부 앵커 클릭 및 네이티브 스크롤 정착 컨트롤러
    │       └── frameResourceLoader.js          # iframe URL 로드 및 웹폰트/지연 이미지 대기 로더
    ├── layout/
    │   ├── PaginatorLayout.js    # 다단(paginated) & 세로(scrolled) 조판 엔진
    │   ├── ViewportSnap.js       # 짝수 줄높이 연산 및 가시 라인 스냅
    │   └── CfiCodec.js           # EPUB CFI 인코더 / 디코더 / Range 복원기
    ├── parser/
    │   ├── EpubParser.js         # EPUB 2.0 / 3.0 패키지 & 목차 파서
    │   ├── ResourceResolver.js   # Blob URL 해석 및 CSS @import/url() 치환
    │   └── ZipReader.js          # fflate 기반 ZIP 리더 (커스텀 unzip 주입 지원)
    ├── bridge/
    │   └── FoliateCompatView.js  # <ewb-compat-view> 호환 Web Component 어댑터
    └── utils/
        ├── Logger.js             # 4대 컨텍스트 추적 로거 (EngineLogger)
        └── LayoutTraceReporter.js # 순수 조판 스냅샷 & 그룹 추적 리포터

---

## 아키텍처 및 ESM 컴포넌트 파사드 구조

`EwbEngine`과 `ChapterFrame`은 외부 공개 계약(Public API)과 기존 경로를 100% 유지하면서 내부 구현을 역할별 단방향 ESM 컴포넌트로 분리한 **ESM Component Facade** 구조를 따릅니다.

    Host App / External UI
        ↓  (createEpubEngine / new EwbEngine)
    index.js (공식 진입점)
        ↓
    EwbEngine.js (ESM Facade) ──▶ core/engine/* (ThemeUtils · BookNav · CoreHooks · Diagnostics · Navigation)
        ├── HookBus.js & EngineContext.js (12대 훅 · registerApi 확장 창구)
        ├── EpubParser.js ──▶ ZipReader.js / ResourceResolver.js
        ├── CfiCodec.js
        └── SlotController.js (single / triple 슬롯)
                ↓
            ChapterFrame.js (ESM Facade) ──▶ core/frame/* (DomUtils · ClipAndMetrics · EventBinder · ResourceLoader)
                ↓
            PaginatorLayout.js & ViewportSnap.js

### 공식 공개 진입점(`index.js`) Export 목록

개별 부품을 조합해 사용하거나 커스텀 뷰어 파이프라인을 구성할 때 `ewb-js/index.js`에서 필요한 심볼을 직접 import할 수 있습니다.

    import {
        // Core Engine & Lifecycle
        EwbEngine,
        EngineState,
        ChapterFrame,
        FrameState,
        SlotController,
        HookBus,
        EngineContext,
        createEpubEngine,

        // Parser & Resources
        ZipReader,
        ResourceResolver,
        EpubParser,

        // Layout, ViewportSnap & CFI
        CfiCodec,
        PaginatorLayout,
        calculateExactLineHeight,
        calculateLayoutMetrics,
        collectVisibleTextLines,
        getFirstVisibleLine,
        getLastVisibleLine,
        calculateScrolledLineSnapDelta,

        // Logger
        EngineLogger,
        createLogger
    } from './ewb-js/index.js';

참고로 CFI 시작점 비교 순수 헬퍼(`compareCfiStart`, `isSameCfiStart`)와 호환 Web Component(`FoliateCompatView`, `registerCompatElement`)는 각각 `./ewb-js/layout/CfiCodec.js`, `./ewb-js/bridge/FoliateCompatView.js`에서 직접 import합니다.

---

## 빠른 시작

### 1. HTML 컨테이너 준비

마운트할 컨테이너 엘리먼트에 명시적인 너비와 높이를 지정합니다.

    <div id="viewer-host" style="width: 100vw; height: 100vh;"></div>

### 2. 기본 엔진 초기화 및 EPUB 열기

    import { EwbEngine } from './ewb-js/index.js';

    const engine = new EwbEngine({
        container: document.getElementById('viewer-host'),
        slotMode: 'triple',
        flow: 'paginated',
        pageSpread: 'auto',
        transition: 'instant',
        autoResize: true,
        fontSize: 16,
        lineHeight: 1.5,
        margins: { top: 32, bottom: 32, left: 40, right: 40 },
        theme: {
            backgroundColor: '#ffffff',
            textColor: '#1a1a1a',
            linkColor: '#0066cc',
            selectionColor: '#b4d5fe'
        }
    });

    engine.on('relocate', ({ detail }) => {
        console.log(
            `챕터 ${detail.spineIndex + 1} | ${detail.page + 1}/${detail.totalPages}p | ${(detail.fraction * 100).toFixed(1)}% | [${detail.trigger}:${detail.source}]`
        );
    });

    // File, Blob, ArrayBuffer 또는 사전 파싱된 Book 객체 지원
    await engine.open(epubFile, { initialLocation: 0 });

### 3. 간편 팩토리(`createEpubEngine`)로 Mod 일괄 장착

    import { createEpubEngine } from './ewb-js/index.js';

    const engine = createEpubEngine({
        container: document.getElementById('viewer-host'),
        flow: 'scrolled',
        mods: [myNormalizerMod, myInputMod]
    });

    await engine.open(epubFile);

### 4. 외부 리소스 차단 · 누락 리소스 안전 정리 적용 (`EpubParser` + `ResourceResolver`)

    import { EwbEngine, EpubParser } from './ewb-js/index.js';

    const parser = new EpubParser({
        resolverOptions: {
            blockExternalUrls: true,
            handleMissingResources: true,
            onUnresolvedResource: ({ kind, rawRef, chapterZipPath }) => {
                console.warn('[리소스 알림]', kind, rawRef, chapterZipPath);
            }
        }
    });

    const engine = new EwbEngine({
        container: document.getElementById('viewer-host'),
        parser
    });

    await engine.open(epubFile);

---

## 주요 생성자 옵션

- `container` (`HTMLElement`, 필수): 뷰어 iframe이 마운트될 DOM 컨테이너
- `slotMode` (`'triple' | 'single'`, 기본값 `'triple'`): 앞/뒤 챕터 사전 대기(`triple`) 또는 단일 슬롯(`single`)
- `flow` (`'paginated' | 'scrolled'`, 기본값 `'paginated'`): 가로 다단 또는 세로 스크롤
- `pageSpread` (`'auto' | 'single' | 'double'`, 기본값 `'auto'`): 가로 화면 다단 열 수 (`auto`는 600px 이상 가로화면에서 2단)
- `transition` (`'instant' | 'smooth'`, 기본값 `'instant'`): 페이지 이동 스크롤 방식
- `skipLeadingBlankLines` (`boolean`, 기본값 `false`): `scrolled` 모드 페이지 이동 시 상단 소형 빈 줄(2.5줄 이하) 자동 스킵 여부
- `mediaSnapMap` (`boolean`, 기본값 `true`): `scrolled` 모드에서 이미지 포함 챕터 마운트/프리로드 완료 시 사전 페이지 경계 스냅 맵(`buildScrolledSnapMap`) 계산 활성 여부 (`false` 지정 시 기존 동적 스냅 경로 사용)
- `autoResize` (`boolean`, 기본값 `true`): 컨테이너 `ResizeObserver`의 150ms 디바운스 자동 `relayout()` 활성 여부 (외부 뷰포트 관리자를 사용할 때는 `false`로 설정 가능)
- `diagnostics` (`boolean`, 기본값 `false`): 온디맨드 진단 계측 활성 여부 (`true` 시 `open`/`relayout` 구간 소요시간 측정, 슬롯 경합 카운터 집계 및 `'diagnostics'` 이벤트 발행)
- `fontSize` (`number`, 기본값 `16`): 기본 글자 크기 (`px`)
- `lineHeight` (`number`, 기본값 `1.4`): 기본 줄간격 배수
- `margins` (`{ top, bottom, left, right }`, 기본값 `{ top: 40, bottom: 40, left: 48, right: 48 }`): 4방향 여백 (`px`, `marginTop`/`marginBottom`/`marginLeft`/`marginRight` 개별 키도 동일하게 지원)
- `columnGap` (`number`, 기본값 `40`): 다단 간격 (`px`)
- `backgroundColor` (`string`, 기본값 `'transparent'`): 기본 프레임·외곽 배경색
- `theme` (`Object | null`, 기본값 `null`): `{ backgroundColor, textColor, linkColor, selectionColor }`
- `userCss` (`string`, 기본값 `''`): 폰트 패밀리, 자간, 문단 간격 등 사용자 CSS
- `logger` (`EngineLogger | Object | null`, 기본값 `null`): `createLogger(...)` 인스턴스 또는 로거 설정
- `parser` / `cfiCodec`: 커스텀 EPUB 파서(`resolverOptions`·`resolverFactory`·`customUnzip` 포함 가능) 또는 CFI 코덱 주입 (선택)

`engine.open(source, options)` 호출 시에는 `initialLocation` (숫자 스파인 인덱스, CFI, `href#id`, `{ spineIndex, anchor }`, 기본값 `0`)과 `autoMount` (`boolean`, 기본값 `true` — `false` 시 파싱 완료 후 `EngineState.READY` 상태로 대기)을 전달할 수 있습니다.

---

## 스타일 · 테마 · 여백 우선순위 규칙

`ChapterFrame`의 `<head>`에는 아래 3개 `<style>` 태그가 순서대로 주입됩니다.

1. `#ewb-core-layout-style`: `PaginatorLayout`의 `html`/`body` 조판 크기, 다단, `fontSize`/`lineHeight`
2. `#ewb-user-style`: `setUserCss(css)`로 주입하는 글꼴(`font-family`), 문단 간격, 자간, 들여쓰기
3. `#ewb-theme-style`: `setTheme(theme)`로 주입하는 `backgroundColor`, `textColor`, `linkColor`, `selectionColor`

### 권장 사용 패턴

- **글자 크기 및 줄간격 변경**: `engine.setLayoutOptions({ fontSize: 18, lineHeight: 1.6 })`를 사용하세요. `userCss` 안에 `body { font-size: ... !important; line-height: ... !important; }`를 넣으면 `#ewb-user-style`이 뒤쪽에 있어 `setLayoutOptions()` 변경을 덮어씁니다. (레이아웃 옵션과 `userCss`를 동시에 갱신할 때는 `engine.setLayoutOptions({ ..., userCss })`로 1회 `relayout()`에 통합할 수 있습니다.)
- **테마 변경**: `setUserCss()`를 다시 호출하지 말고 `engine.setTheme(...)`를 사용하세요. 폰트·문단 설정은 유지한 채 본문과 여백 배경색만 0ms로 즉시 전환됩니다.

---

## 주요 제어 API

### 페이지 · 챕터 · 위치 이동

    // 다음 / 이전 페이지 (챕터 경계 도달 시 다음/이전 챕터로 자동 전환, source 생략 가능)
    await engine.nextPage({ source: 'keyboard' });
    await engine.prevPage({ source: 'touchTap' });

    // 챕터 단위 이동 (기본값: 'start', 마지막 페이지 진입 시 'end')
    await engine.nextChapter({ position: 'start', source: 'tts' });
    await engine.prevChapter({ position: 'end', source: 'api' });

    // 특정 위치 이동 (스파인 인덱스, EPUB CFI, href#id, { spineIndex, anchor })
    await engine.goTo(3);
    await engine.goTo('epubcfi(/6/8!/4/2/1:12)', { source: 'bookmark' });
    await engine.goTo('Text/chapter2.xhtml#sec-1');

    // 현재 챕터 내 페이지 / 끝점 / DOM 타겟 / 픽셀 / 줄 이동
    engine.goToPage(0, 'instant');
    engine.goToEnd();
    engine.scrollToTarget(targetRangeOrEl, 'instant', { source: 'search' });
    engine.scrollByPixels(120, 'instant', { source: 'mouseWheel' });
    engine.scrollByPixels(2, { behavior: 'instant', source: 'autoScroll', silentRelocate: true });
    engine.scrollByLines(3, 'smooth', { source: 'keyboard' });

### 레이아웃 · 여백 · 스타일 동적 변경

    engine.setLayoutOptions({
        flow: 'paginated',
        pageSpread: 'double',
        fontSize: 18,
        lineHeight: 1.6,
        margins: { top: 40, bottom: 40, left: 48, right: 48 }
    });

    engine.setTheme({
        backgroundColor: '#121212',
        textColor: '#e0e0e0',
        linkColor: '#60a5fa',
        selectionColor: '#1e3a8a'
    });

    engine.setUserCss('p { text-indent: 1em; margin-bottom: 12px; }');

### 본문 검색 · 위치 조회 · 온디맨드 진단 & 자원 정리

    // 전체 도서 비동기 검색 (비-Blob 원시 HTML 기반 · 챕터 내 다중 매칭 지원)
    for await (const hit of engine.search('검색어')) {
        console.log(hit.spineIndex, hit.cfi, hit.excerpt);
    }

    // 챕터 HTML 로드 (기본: Blob 치환 완료 HTML / 검색 등 비-Blob 원시 HTML)
    const resolvedHtml = await engine.loadChapterHtml(0);
    const rawHtml = await engine.loadChapterRawHtml(0);

    // 현재 위치, 뷰포트 메트릭스, 잘림 실측치, 미디어 포함 여부 및 scrolled 스냅 맵 조회
    const loc = engine.getCurrentLocation();
    const metrics = engine.getViewportMetrics();
    const clip = engine.getClippingMetrics();
    const hasMedia = engine.hasChapterMedia();
    const snapMap = engine.getScrolledSnapMap();

    // 온디맨드 진단 모드 전환 및 내부 리소스·타이머·Blob 스냅샷 실시간 조회
    engine.setDiagnosticsEnabled(true);
    const diagSnapshot = engine.getDiagnosticsSnapshot();
    console.log('활성 타이머 수:', diagSnapshot.activeTimerCount);
    console.log('활성 Blob URL 수:', diagSnapshot.activeBlobUrlCount);

    // 절전(SUSPENDED) 전환 시 인접 프리로드 중단·대기 슬롯 해제 및 복귀 재개
    engine.suspend();
    engine.resume();

    // 뷰어 종료 시 모든 슬롯·Mod·Blob URL·Observer 일괄 정리
    engine.destroy();

### 엔진 상태 머신 · 이벤트 · CFI · 프레임 조회

    // 엔진 상태 (EngineState): 'IDLE' | 'OPENING' | 'READY' | 'ACTIVE' | 'SUSPENDED' | 'DESTROYED'
    const offLoad = engine.on('load', ({ detail }) => console.log('로드:', detail.spineIndex));
    const offChapter = engine.on('chapterChange', ({ detail }) => console.log('챕터 전환:', detail.direction, detail.spineIndex));
    const offState = engine.on('stateChange', ({ detail }) => console.log(detail.prev, '->', detail.next));
    const offDiag = engine.on('diagnostics', ({ detail }) => console.log('진단 이벤트:', detail));

    // 도서 메타·목차·섹션·스타일 스냅샷 조회
    const meta = engine.getBookMeta();
    const toc = engine.getToc();
    const sections = engine.getSections();
    const layoutOpts = engine.getLayoutOptions();
    const margins = engine.getMargins();
    const theme = engine.getTheme();

    // 활성·대기 슬롯 프레임 조회 및 순회
    const activeDoc = engine.getActiveDocument();
    const { prev, current, next } = engine.getFrames();
    engine.forEachFrame((frame, role) => console.log(role, frame.spineIndex));

    // 표준 EPUB CFI 인코딩 · 디코딩 · Range 복원 및 시작점 비교
    const cfi = engine.encodeCfi(loc.spineIndex, domRange);
    const parsedCfi = engine.decodeCfi(cfi);
    const restoredRange = engine.resolveCfi(cfi);

    // 장착된 Mod 동적 해제 및 이벤트 구독 해제
    engine.unuse('sample-normalizer-mod');
    offLoad();
    offChapter();
    offState();
    offDiag();

---

## 플러그인(Mod) 개발 가이드

코어 파일을 직접 수정하지 않고 `engine.use(mod)`를 통해 기능을 확장할 수 있습니다. 함수형 `(ctx) => teardown?` 또는 `{ name, setup(ctx), teardown? }` 형태(동기/비동기 `setup` 모두 지원)를 지원하며 `engine.unuse(modOrName)` 또는 `ctx.unuse(modOrName)`로 언제든 해제할 수 있습니다.

    const SampleMod = {
        name: 'sample-normalizer-mod',
        setup(ctx) {
            const offTransform = ctx.onHook('onTransformHtml', (html, meta) => {
                return html;
            }, { priority: 50 });

            const offReady = ctx.onHook('onFrameReady', ({ spineIndex, doc, timings }) => {
                const firstLine = ctx.getFirstVisibleLine();
                console.log('준비 완료:', spineIndex, firstLine?.text, timings?.totalMountMs);
            });

            ctx.registerApi('sample', {
                getStatus: () => ctx.getState(),
                getSnapshot: () => ctx.getDiagnosticsSnapshot(),
                getLayout: () => ctx.getLayoutSnapshot(),
                measurePure: (idx) => ctx.measurePureBaseline(idx)
            });

            return () => {
                offTransform();
                offReady();
            };
        }
    };

    engine.use(SampleMod);

`EngineContext`는 이 밖에도 공용 API 조회(`getApi`, `listApis`), 가시 라인·잘림 계측(`getVisibleLines`, `getFirstVisibleLine`, `getLastVisibleLine`, `getClippingMetrics`), 순수 기준 비교(`getLayoutSnapshot`, `measurePureBaseline`), 추적형 독립 프레임 팩토리(`createChapterFrame`), 모드 전용 로거(`createLogger`), 도서 검색(`search`), CFI 코덱(`encodeCfi`, `decodeCfi`, `resolveCfi`) 등 전체 제어 API를 공식 인터페이스로 개방합니다.

### 제공되는 12대 라이프사이클 훅 (`HookBus`)

- `onAfterParse` (비동기 브로드캐스트): `{ book, engine }` — 파싱 완료 직후 1회
- `onTransformHtml` (비동기 순차 변환): `(html, { spineIndex, href, frame?, id? }) => string` — HTML 마운트/파서 로드 전 정제 파이프라인
- `onFrameMount` (비동기 브로드캐스트): `{ spineIndex, href, doc, frame }` — iframe DOM 획득 직후, 1차 조판 전 (코어 기본 핸들러 `priority: 999`가 테마 CSS 자동 주입)
- `onFrameReady` (비동기 브로드캐스트): `{ spineIndex, href, doc, frame, pagination, timings? }` — 웹폰트·이미지·Spacer 완료 후 (`diagnostics: true` 시 마운트 4구간 타이밍 포함, 코어 기본 핸들러 `priority: 999`가 미디어 여부 캐싱)
- `onBoundaryReached` (비동기 인터셉트): `{ direction, currentIndex, targetIndex, currentFrame }` — `{ handled: true }` 반환 시 기본 챕터 전환 중단(전환 메서드 `null` 반환으로 거짓 전환 이벤트 차단)
- `onLinkClick` (동기 인터셉트): `{ spineIndex, chapterHref, href, anchor, isExternal, event, doc, frame }` — `<a href>` 및 `<area href>` 대상, 프로토콜 상대(`//`)·`sms:`·`ftp:` 포함, 코어 기본 핸들러는 `priority: 999`
- `onNativeScrollEnd` (동기 브로드캐스트): `{ spineIndex, frame }` — `scrolled` 모드 네이티브 스크롤 정착(140ms) 후 1회 발행 (코어 기본 핸들러 `priority: 999`가 `trigger: 'nativeScroll'`, `source: 'nativeTouch'`로 `relocate` 발행)
- `onRelocate` (동기 브로드캐스트): `{ ...location, trigger, source }` — 이동·스크롤 정착·재조판마다 실행
- `onRelayout` (동기 브로드캐스트): `{ spineIndex, metrics, layoutOptions, durationMs? }` — `relayout()` 직후 실행 (`diagnostics: true` 시 소요시간 포함)
- `onThemeChange` (동기 브로드캐스트): `{ theme, themeCss }` — `setTheme()` 호출 시 실행
- `onFrameDestroy` (동기 브로드캐스트): `{ spineIndex, href, doc, frame }` — 프레임 해제 직전 실행 (코어 기본 핸들러 `priority: 999`가 외부 추적 프레임 GC 수행)
- `onDestroy` (동기 브로드캐스트): `{ engine }` — `engine.destroy()` 호출 시 실행

---

## 로거(`EngineLogger`) 연동

외부 앱의 로깅 시스템(`debugManager` 등)을 코어 수정 없이 주입할 수 있습니다. `LayoutTraceReporter`는 로거의 debug 출력이 비활성화된 경우 조판 스냅샷 측정을 일절 생략하는 0ms 바이패스를 유지하며, 활성화 시 활성 프레임 리포트(펼친 그룹)와 백그라운드 프리로드 로그(접힌 그룹)를 분리 출력합니다.

    import { EwbEngine, createLogger } from './ewb-js/index.js';

    const logger = createLogger({
        namespace: 'EWB',
        defaultChannel: 'ewb',
        adapter: myAppDebugManager,
        level: 'debug',
        channelMode: 'auto',
        historyLimit: 0
    });

    const engine = new EwbEngine({
        container: document.getElementById('viewer-host'),
        logger
    });

---

## Foliate 호환 브릿지 (`FoliateCompatView`)

기존 `foliate-view` 기반 앱에서 `open()`, `init()`, `goTo()`, `next()`, `prev()`, `goRight()`, `goLeft()`, `setStyles()`, `getLocation()`, `search()`, `close()`, `renderer.*` 인터페이스를 유지한 채 `EwbEngine`으로 전환하려면 `FoliateCompatView`를 사용합니다. (`flow`, `max-column-count`, `margin`, `max-inline-size` 속성, `configure(options)` 사전 옵션 주입 및 DOM 제거 시 `disconnectedCallback()` 자동 `close()` 지원)

    import './ewb-js/bridge/FoliateCompatView.js';

    const view = document.createElement('ewb-compat-view');
    view.configure({ slotMode: 'triple', logger: myLogger });
    view.setAttribute('flow', 'paginated');
    document.getElementById('viewer-host').appendChild(view);

    view.addEventListener('relocate', (e) => {
        console.log(e.detail.cfi, e.detail.location);
    });

    await view.open(epubFile);
    await view.init({ lastLocation: 0 });

---

## 외부 리소스 및 라이선스 참고

- 본 엔진의 ZIP 아카이브 해제는 [`fflate`](https://github.com/101arrowz/fflate) (MIT License)에 의존합니다.
- 더 자세한 메서드 시그니처와 반환 스키마는 함께 포함된 `API.md`를 참고하세요.


---

## Acknowledgements

EWB-JS는 [Foliate.js](https://github.com/johnfactotum/foliate-js)를 기반으로 EPUB 뷰어를 개발하고 활용하는 과정에서 얻은 경험과 아이디어를 참고하여 구상되었습니다.

기존 Foliate.js 기반 뷰어를 개발하면서 확인한 렌더링 동작 방식과 확장 과정에서의 요구사항은 새로운 엔진을 설계하는 데 참고가 되었습니다.

EWB-JS의 핵심 아키텍처와 내부 구현은 별도로 설계하고 작성했으며, 기존 Foliate.js 기반 애플리케이션과의 점진적인 전환을 지원하기 위해 `FoliateCompatView` 호환 어댑터를 제공합니다.

Foliate.js 프로젝트와 기여자들에게 감사드립니다.

Foliate.js는 MIT License로 배포되는 별도의 오픈소스 프로젝트입니다.


---

## AI Development Disclosure

EWB-JS는 개발자의 아이디어와 요구사항을 바탕으로 AI 에이전트와 협업하여 개발한 프로젝트입니다.

AI는 사전에 정의된 개발 규칙과 프로젝트 운영 지침에 따라 아키텍처 설계, 코드 작성, 코드 분석, 오류 진단, 해결 방안 제시, 잠재적 위험 분석 및 테스트 등 개발 전반의 실질적인 작업을 담당했습니다.

개발자는 프로젝트의 목표와 개발 원칙을 정의하고, AI의 분석 결과와 수정 제안을 검토하여 주요 기술적 의사결정 및 변경 사항을 승인했습니다. 특히 사전 협의와 승인 없이는 기존 코드나 합의되지 않은 동작을 임의로 변경하지 않도록 승인 기반 개발 절차를 적용했습니다.

AI의 분석 및 구현 역량과 개발자의 기획·감독·의사결정을 결합한 AI 협업 개발 프로젝트입니다.