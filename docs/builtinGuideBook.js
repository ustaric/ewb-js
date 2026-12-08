/**
 * EWB-JS 엔진 기능 데모 페이지용 내장 인터랙티브 안내 문서
 * - 외부 파일이나 저작권 데이터 없이도 다단/세로/미디어 스냅/검색/CFI/진단 기능을 즉시 확인 가능
 * 파일 경로: docs/builtinGuideBook.js
 */

const GUIDE_CHAPTERS = [
    {
        id: 'guide-intro',
        href: 'guide-1-intro.html',
        title: '1. EWB-JS 엔진 소개 & 빠른 조작',
        html: `<!DOCTYPE html>
<html lang="ko">
<head><meta charset="utf-8"><title>EWB-JS 엔진 소개</title></head>
<body>
  <h1>EWB-JS 엔진 테스트 페이지</h1>
  <p>이 문서는 외부 파일 없이도 <strong>EWB-JS 코어 엔진</strong>의 조판, 챕터 전환, 테마, CFI, 검색, 온디맨드 진단 기능을 바로 검증할 수 있도록 내장된 안내서입니다.</p>
  <h2>핵심 확인 포인트</h2>
  <ul>
    <li><strong>0ms 테마 전환</strong>: 상단 <em>조판·테마</em> 패널에서 테마 프리셋을 바꾸면 재조판 없이 색상만 즉시 바뀝니다.</li>
    <li><strong>단일 / 트리플 슬롯</strong>: <code>slotMode: 'triple'</code>에서는 앞뒤 챕터가 유휴 시간에 미리 조판되어 챕터 경계를 0ms로 넘깁니다.</li>
    <li><strong>로컬 EPUB / TXT 테스트</strong>: 상단 <em>EPUB / TXT 열기</em> 버튼을 누르거나 화면에 파일을 끌어다 놓으세요. 모든 처리는 브라우저 메모리에서만 실행됩니다.</li>
  </ul>
  <blockquote>키보드 좌/우 화살표(← / →), PageUp / PageDown 또는 하단 내비게이션 버튼으로 다음 챕터까지 넘겨 보세요.</blockquote>
</body>
</html>`
    },
    {
        id: 'guide-layout',
        href: 'guide-2-layout.html',
        title: '2. 다단 조판 · 표 · 테마 계층 테스트',
        html: `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>다단 조판 및 테마 테스트</title>
  <style>
    table { width: 100%; border-collapse: collapse; margin: 1em 0; }
    th, td { border: 1px solid #94a3b8; padding: 6px 8px; text-align: left; }
    pre { padding: 10px; border: 1px solid #cbd5e1; border-radius: 6px; overflow-x: auto; }
  </style>
</head>
<body>
  <h2>2. 다단(Paginated) & 세로 스냅(Scrolled) 조판 검증</h2>
  <p>EWB-JS는 가용 뷰포트 높이를 짝수 정수화된 1줄 높이(<code>exactLineHeightPx</code>)로 나누어 페이지 하단에 글자가 반쯤 잘리지 않도록 조판합니다. 세로 모드에서는 경계 걸침 줄을 감지해 다음 페이지로 스냅하거나 최하단 5줄 이내 교차 줄을 <code>clip-path</code>로 보호합니다.</p>
  <p>스타일 계층은 <code>#ewb-core-layout-style</code> → <code>#ewb-user-style</code> → <code>#ewb-theme-style</code> 순으로 적용되므로 글자 크기·줄간격 변경과 색상 테마 전환이 서로 충돌하지 않습니다.</p>
  <table>
    <thead>
      <tr><th>옵션 / API</th><th>동작 설명</th><th>기본값</th></tr>
    </thead>
    <tbody>
      <tr><td><code>flow</code></td><td>가로 다단(<code>paginated</code>) / 세로 스냅(<code>scrolled</code>)</td><td><code>paginated</code></td></tr>
      <tr><td><code>pageSpread</code></td><td><code>auto</code>(600px+ 2단), <code>single</code>, <code>double</code></td><td><code>auto</code></td></tr>
      <tr><td><code>slotMode</code></td><td><code>triple</code>(±1 사전 조판) / <code>single</code></td><td><code>triple</code></td></tr>
      <tr><td><code>mediaSnapMap</code></td><td>이미지 포함 챕터 사전 스냅 경계 계산</td><td><code>true</code></td></tr>
    </tbody>
  </table>
  <pre><code>await engine.open(file);
engine.setTheme({ backgroundColor: '#16181d', textColor: '#e5e7eb' });</code></pre>
  <p>다크 또는 세피아 테마로 변경해 표 텍스트, 인라인 코드, 블록 배경 투명화 및 링크 색상이 일관되게 적용되는지 확인해 보세요.</p>
</body>
</html>`
    },
    {
        id: 'guide-media',
        href: 'guide-3-media.html',
        title: '3. 미디어 감지 & 스냅 맵 테스트',
        html: `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>미디어 스냅 맵 테스트</title>
  <style>
    .diagram-box { margin: 12px 0; text-align: center; }
    figcaption { font-size: 0.88em; opacity: 0.8; margin-top: 6px; }
  </style>
</head>
<body>
  <h2>3. 이미지 · SVG 미디어 스냅 테스트</h2>
  <p>이 챕터에는 인라인 SVG 다이어그램이 포함되어 있습니다. <strong>진단·CFI</strong> 패널을 열면 <code>hasChapterMedia()</code>가 <code>true</code>로 감지되고, <code>scrolled</code> 모드에서 <code>getScrolledSnapMap()</code> 결과가 생성되는 것을 실시간으로 확인할 수 있습니다.</p>
  <figure class="diagram-box">
    <svg width="460" height="190" viewBox="0 0 460 190" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="EWB-JS 아키텍처 다이어그램">
      <rect x="4" y="4" width="452" height="182" rx="12" fill="#eff6ff" stroke="#3b82f6" stroke-width="2"/>
      <rect x="24" y="34" width="120" height="46" rx="8" fill="#2563eb"/>
      <text x="84" y="62" text-anchor="middle" fill="#ffffff" font-size="14" font-weight="700">EwbEngine</text>
      <rect x="170" y="34" width="120" height="46" rx="8" fill="#0f766e"/>
      <text x="230" y="62" text-anchor="middle" fill="#ffffff" font-size="14" font-weight="700">SlotController</text>
      <rect x="316" y="34" width="120" height="46" rx="8" fill="#7c3aed"/>
      <text x="376" y="62" text-anchor="middle" fill="#ffffff" font-size="14" font-weight="700">ChapterFrame</text>
      <line x1="144" y1="57" x2="170" y2="57" stroke="#334155" stroke-width="2"/>
      <line x1="290" y1="57" x2="316" y2="57" stroke="#334155" stroke-width="2"/>
      <rect x="24" y="108" width="194" height="48" rx="8" fill="#ffffff" stroke="#64748b" stroke-width="1.5"/>
      <text x="121" y="137" text-anchor="middle" fill="#0f172a" font-size="13">HookBus (12대 훅)</text>
      <rect x="242" y="108" width="194" height="48" rx="8" fill="#ffffff" stroke="#64748b" stroke-width="1.5"/>
      <text x="339" y="137" text-anchor="middle" fill="#0f172a" font-size="13">Paginator &amp; ViewportSnap</text>
    </svg>
    <figcaption>그림 1. EwbEngine 핵심 조판 파이프라인 (mediaSnapMap 테스트용 SVG)</figcaption>
  </figure>
  <p><code>scrolled</code> 모드로 전환한 뒤 다음 페이지/이전 페이지 버튼을 반복 클릭해 이미지 아래 텍스트가 상·하단 경계에서 잘리지 않고 대칭 스냅되는지 확인해 보세요.</p>
</body>
</html>`
    },
    {
        id: 'guide-diagnostics',
        href: 'guide-4-diagnostics.html',
        title: '4. 검색 · CFI · 진단 & 로컬 파일 안내',
        html: `<!DOCTYPE html>
<html lang="ko">
<head><meta charset="utf-8"><title>검색·CFI·진단 안내</title></head>
<body>
  <h2>4. 본문 검색 · EPUB CFI · 온디맨드 진단</h2>
  <p>상단 <strong>검색</strong> 패널에 <code>EWB_ENGINE_DEMO</code> 또는 <code>ViewportSnap</code> 같은 단어를 입력하면 비-Blob 원시 HTML 기반으로 전체 챕터를 검색하고, 검색 결과를 클릭해 해당 챕터로 즉시 이동합니다.</p>
  <p><strong>진단·CFI</strong> 패널에서는 현재 화면 첫 줄~끝 줄 범위의 표준 <code>epubcfi(...)</code> 좌표를 복사하거나 다른 페이지에서 해당 CFI로 바로 복원할 수 있으며, <code>suspend()</code> / <code>resume()</code> 동작과 활성 타이머·Blob URL 개수(<code>getDiagnosticsSnapshot()</code>)도 실시간으로 점검할 수 있습니다.</p>
  <h3>로컬 EPUB / TXT 테스트 안내</h3>
  <ol>
    <li>보유 중인 <code>.epub</code> 파일이나 <code>.txt</code> 소설 파일을 화면에 드래그 앤 드롭하세요.</li>
    <li>TXT 파일은 UTF-8 및 구형 EUC-KR 인코딩을 자동 판별하며, 큰 파일은 챕터 단위로 분할되어 EPUB과 동일한 슬롯/검색/CFI 기능을 제공합니다.</li>
    <li>DRM 보호 EPUB 파일(<code>rights.xml</code> / 암호화된 <code>encryption.xml</code>)은 보안 규격에 따라 열람이 차단됩니다.</li>
  </ol>
</body>
</html>`
    }
];

/**
 * 내장 안내 문서를 EwbEngine용 사전 파싱 Book 객체로 생성합니다.
 * @returns {Object}
 */
export function createBuiltinGuideBook() {
    const sections = GUIDE_CHAPTERS.map((chapter, index) => {
        const loadHtml = async () => chapter.html;
        return {
            index,
            id: chapter.id,
            idref: chapter.id,
            href: chapter.href,
            mediaType: 'application/xhtml+xml',
            linear: true,
            cfiBase: `/6/${(index + 1) * 2}`,
            loadHtml,
            loadResolvedHtml: loadHtml,
            load: loadHtml,
            createURI: () => chapter.href
        };
    });

    const toc = GUIDE_CHAPTERS.map((chapter) => ({
        label: chapter.title,
        href: chapter.href,
        subitems: []
    }));

    return {
        isEwbBook: true,
        isBuiltinGuide: true,
        metadata: {
            title: 'EWB-JS 내장 안내 문서',
            author: 'EWB-JS Engine',
            language: 'ko',
            publisher: 'EWB-JS',
            description: 'EWB-JS 엔진 기능 테스트 및 안내용 내장 도서',
            identifier: 'ewb-builtin-guide',
            direction: 'ltr'
        },
        sections,
        toc,
        landmarks: [],
        coverHref: null,
        getCover: async () => null,
        resolveHref: (rawHref) => {
            if (!rawHref) return null;
            const [pathPart, anchor] = String(rawHref).split('#');
            const idx = sections.findIndex((s) => s.href === pathPart);
            if (idx < 0) return null;
            return { index: idx, anchor: anchor || null, href: sections[idx].href };
        },
        dispose: () => {}
    };
}