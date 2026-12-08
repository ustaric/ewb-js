/**
 * EWB-JS 엔진 테스트 & 데모 페이지 컨트롤러
 * - ewb-js 코어 수정 없이 공개 API + HookBus(KeyboardNavigationMod, HostThemeSyncMod) 조합으로 동작
 * - 내장 안내 문서 + 로컬 .epub / .txt 파일 업로드 및 진단/CFI/검색/전체 UI 테마 동기화 제공
 * 파일 경로: docs/app.js
 */

import { createTxtBookFromFile } from './txtBookAdapter.js';
import { createBuiltinGuideBook } from './builtinGuideBook.js';

const THEME_PRESETS = {
    light: {
        backgroundColor: '#ffffff',
        textColor: '#1f2937',
        linkColor: '#2563eb',
        selectionColor: '#bfdbfe'
    },
    sepia: {
        backgroundColor: '#f6eed9',
        textColor: '#433422',
        linkColor: '#9a5b13',
        selectionColor: '#e6d2a2'
    },
    dark: {
        backgroundColor: '#16181d',
        textColor: '#e5e7eb',
        linkColor: '#60a5fa',
        selectionColor: '#1e3a8a'
    },
    amoled: {
        backgroundColor: '#000000',
        textColor: '#d1d5db',
        linkColor: '#38bdf8',
        selectionColor: '#075985'
    },
    default: null
};

const MARGIN_PRESETS = {
    compact: { top: 16, bottom: 16, left: 20, right: 20 },
    normal: { top: 32, bottom: 32, left: 40, right: 40 },
    wide: { top: 48, bottom: 48, left: 64, right: 64 }
};

/**
 * 저장소 루트 구조(../index.js vs ../ewb-js/index.js)에 관계없이 진입점을 동적 로드합니다.
 * @returns {Promise<Object>}
 */
async function loadEwbExports() {
    for (const candidate of ['../index.js', '../ewb-js/index.js']) {
        try {
            const mod = await import(candidate);
            if (mod?.EwbEngine && mod?.EpubParser) {
                return mod;
            }
        } catch (err) {
            // 다음 후보 경로 시도
        }
    }
    throw new Error('ewb-js 진입점(../index.js 또는 ../ewb-js/index.js)을 찾지 못했습니다.');
}

/**
 * 전달된 EwbEngine 테마 객체와 호스트 UI(상/하단 메뉴·사이드 패널) 색상을 동기화합니다.
 * @param {Object|null} theme
 */
function applyHostThemeUi(theme) {
    const root = document.documentElement;
    const inlineProps = ['--ui-bg', '--ui-surface', '--ui-text', '--ui-accent', '--ui-viewer-fallback'];
    for (const prop of inlineProps) {
        root.style.removeProperty(prop);
    }

    if (!theme || typeof theme !== 'object') {
        root.removeAttribute('data-theme');
        return;
    }

    const bgLower = String(theme.backgroundColor || '').trim().toLowerCase();
    const matchedKey = Object.keys(THEME_PRESETS).find((key) => {
        const preset = THEME_PRESETS[key];
        return preset && preset.backgroundColor.toLowerCase() === bgLower;
    });

    if (matchedKey === 'light') {
        root.removeAttribute('data-theme');
        return;
    }

    if (matchedKey) {
        root.setAttribute('data-theme', matchedKey);
        return;
    }

    // 프리셋에 없는 사용자 지정 테마가 engine.setTheme()로 들어온 경우 폴백 동기화
    root.removeAttribute('data-theme');
    if (theme.backgroundColor) {
        root.style.setProperty('--ui-bg', theme.backgroundColor);
        root.style.setProperty('--ui-surface', theme.backgroundColor);
        root.style.setProperty('--ui-viewer-fallback', theme.backgroundColor);
    }
    if (theme.textColor) {
        root.style.setProperty('--ui-text', theme.textColor);
    }
    if (theme.linkColor) {
        root.style.setProperty('--ui-accent', theme.linkColor);
    }
}

/**
 * 엔진 onThemeChange 훅을 수신해 호스트 메뉴 UI를 자동 동기화하는 데모용 Mod
 */
const HostThemeSyncMod = {
    name: 'demo-host-theme-sync',
    setup(ctx) {
        const offTheme = ctx.onHook('onThemeChange', ({ theme }) => {
            applyHostThemeUi(theme);
        });

        return () => {
            offTheme();
            applyHostThemeUi(null);
        };
    }
};

/**
 * iframe 내부 키보드 방향키/PageUp/PageDown 입력을 연결하는 데모용 Mod
 */
const KeyboardNavigationMod = {
    name: 'demo-keyboard-nav',
    setup(ctx) {
        const controllers = new WeakMap();

        const offMount = ctx.onHook('onFrameMount', ({ doc }) => {
            const ac = new AbortController();
            controllers.set(doc, ac);
            doc.addEventListener('keydown', (event) => {
                if (event.ctrlKey || event.metaKey || event.altKey) return;
                if (event.key === 'ArrowRight' || event.key === 'PageDown') {
                    event.preventDefault();
                    ctx.nextPage({ source: 'keyboard' });
                } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
                    event.preventDefault();
                    ctx.prevPage({ source: 'keyboard' });
                }
            }, { signal: ac.signal });
        });

        const offDestroy = ctx.onHook('onFrameDestroy', ({ doc }) => {
            controllers.get(doc)?.abort();
            controllers.delete(doc);
        });

        return () => {
            offMount();
            offDestroy();
        };
    }
};

const dom = {
    fileInput: document.getElementById('file-input'),
    btnOpenFile: document.getElementById('btn-open-file'),
    btnOpenGuide: document.getElementById('btn-open-guide'),
    bookTitle: document.getElementById('book-title'),
    bookBadge: document.getElementById('book-badge'),
    panelButtons: Array.from(document.querySelectorAll('[data-panel]')),
    sidePanel: document.getElementById('side-panel'),
    panelTitle: document.getElementById('panel-title'),
    btnClosePanel: document.getElementById('btn-close-panel'),
    panels: {
        toc: document.getElementById('panel-toc'),
        search: document.getElementById('panel-search'),
        settings: document.getElementById('panel-settings'),
        diag: document.getElementById('panel-diag')
    },
    tocList: document.getElementById('toc-list'),
    searchForm: document.getElementById('search-form'),
    searchInput: document.getElementById('search-input'),
    searchStatus: document.getElementById('search-status'),
    searchResults: document.getElementById('search-results'),
    optFlow: document.getElementById('opt-flow'),
    optSpread: document.getElementById('opt-spread'),
    optSlot: document.getElementById('opt-slot'),
    optTheme: document.getElementById('opt-theme'),
    optFontSize: document.getElementById('opt-font-size'),
    optFontSizeVal: document.getElementById('opt-font-size-val'),
    optLineHeight: document.getElementById('opt-line-height'),
    optLineHeightVal: document.getElementById('opt-line-height-val'),
    optMargin: document.getElementById('opt-margin'),
    optMediaSnap: document.getElementById('opt-media-snap'),
    optSkipBlank: document.getElementById('opt-skip-blank'),
    cfiCurrent: document.getElementById('cfi-current'),
    btnCopyCfi: document.getElementById('btn-copy-cfi'),
    cfiJumpForm: document.getElementById('cfi-jump-form'),
    cfiJumpInput: document.getElementById('cfi-jump-input'),
    optDiagEnabled: document.getElementById('opt-diag-enabled'),
    btnSuspend: document.getElementById('btn-suspend'),
    btnResume: document.getElementById('btn-resume'),
    btnRefreshDiag: document.getElementById('btn-refresh-diag'),
    diagOutput: document.getElementById('diag-output'),
    viewerStage: document.getElementById('viewer-stage'),
    dropOverlay: document.getElementById('drop-overlay'),
    statusToast: document.getElementById('status-toast'),
    btnPrevChapter: document.getElementById('btn-prev-chapter'),
    btnPrevPage: document.getElementById('btn-prev-page'),
    btnNextPage: document.getElementById('btn-next-page'),
    btnNextChapter: document.getElementById('btn-next-chapter'),
    pageIndicator: document.getElementById('page-indicator'),
    progressIndicator: document.getElementById('progress-indicator')
};

let engine = null;
let EngineStateRef = null;
let openSeq = 0;
let searchSeq = 0;
let toastTimer = null;
let activePanelName = null;
let activeCustomBook = null;

/**
 * 상태 알림 토스트를 잠시 표시합니다.
 * @param {string} message
 */
function showToast(message) {
    if (!dom.statusToast) return;
    dom.statusToast.textContent = message;
    dom.statusToast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        dom.statusToast.hidden = true;
    }, 2600);
}

/**
 * 우측 보조 패널을 열거나 전환/닫기 합니다.
 * @param {'toc'|'search'|'settings'|'diag'|null} name
 */
function togglePanel(name) {
    const nextName = (!name || activePanelName === name) ? null : name;
    activePanelName = nextName;

    const titleMap = {
        toc: '목차 (TOC)',
        search: '본문 검색',
        settings: '조판 · 테마 설정',
        diag: '진단 · CFI 계측'
    };

    for (const btn of dom.panelButtons) {
        btn.classList.toggle('is-active', btn.dataset.panel === nextName);
    }

    for (const [key, panelEl] of Object.entries(dom.panels)) {
        panelEl.hidden = key !== nextName;
    }

    if (!nextName) {
        dom.sidePanel.hidden = true;
        return;
    }

    dom.panelTitle.textContent = titleMap[nextName] || '패널';
    dom.sidePanel.hidden = false;
    if (nextName === 'diag') {
        refreshDiagnosticsView();
    }
}

/**
 * 목차 트리를 안전하게 렌더링합니다.
 * @param {Array<Object>} tocItems
 */
function renderToc(tocItems = []) {
    dom.tocList.textContent = '';
    if (!Array.isArray(tocItems) || tocItems.length === 0) {
        const empty = document.createElement('li');
        empty.className = 'muted-note';
        empty.textContent = '목차 정보가 없습니다.';
        dom.tocList.appendChild(empty);
        return;
    }

    const appendItems = (items, depth) => {
        for (const item of items) {
            if (!item) continue;
            const li = document.createElement('li');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'toc-btn';
            btn.style.paddingLeft = `${8 + depth * 14}px`;
            btn.textContent = item.label || item.href || '(제목 없음)';
            btn.addEventListener('click', async () => {
                if (!engine || !item.href) return;
                await engine.goTo(item.href, { source: 'toc' });
            });
            li.appendChild(btn);
            dom.tocList.appendChild(li);

            if (Array.isArray(item.subitems) && item.subitems.length > 0) {
                appendItems(item.subitems, depth + 1);
            }
        }
    };

    appendItems(tocItems, 0);
}

/**
 * 현재 엔진 진단·클리핑·미디어 스냅샷을 텍스트로 갱신합니다.
 */
function refreshDiagnosticsView() {
    if (!engine) return;
    const snap = engine.getDiagnosticsSnapshot();
    const clip = engine.getClippingMetrics();
    const loc = engine.getCurrentLocation();
    const hasMedia = engine.hasChapterMedia();
    const snapMap = engine.getScrolledSnapMap();

    dom.cfiCurrent.value = loc?.cfi || '';
    dom.diagOutput.textContent = JSON.stringify({
        state: snap.state,
        chapter: loc ? `${loc.spineIndex + 1} (${loc.page + 1}/${loc.totalPages}p)` : null,
        hasChapterMedia: hasMedia,
        scrolledSnapPages: snapMap ? snapMap.length : null,
        activeBlobUrlCount: snap.activeBlobUrlCount,
        activeTimerCount: snap.activeTimerCount,
        domIframeCount: snap.domIframeCount,
        timings: snap.timings,
        clipping: clip ? {
            topCutPx: clip.topCutPx,
            visibleBottomCutPx: clip.visibleBottomCutPx,
            maskedBottomPx: clip.maskedBottomPx,
            visibleLineCount: clip.visibleLineCount,
            paragraphCount: clip.paragraphCount
        } : null,
        slotCounters: snap.slots?.counters || null
    }, null, 2);
}

/**
 * 하단 페이지/진행률 및 상태 배지를 최신화합니다.
 * @param {Object|null} loc
 */
function updateLocationUi(loc) {
    if (!loc) return;
    dom.pageIndicator.textContent = `ch.${loc.spineIndex + 1} · ${loc.page + 1} / ${loc.totalPages}p`;
    dom.progressIndicator.textContent = `${(Number(loc.fraction || 0) * 100).toFixed(1)}%`;
    if (activePanelName === 'diag') {
        refreshDiagnosticsView();
    }
}

/**
 * 도서 소스(EPUB File 또는 사전 파싱 Book)를 안전하게 엽니다.
 * @param {File|Object} source
 * @param {'GUIDE'|'EPUB'|'TXT'} kindLabel
 */
async function openBookSource(source, kindLabel) {
    if (!engine) return;
    const mySeq = ++openSeq;
    searchSeq++;
    dom.searchResults.textContent = '';
    dom.searchStatus.textContent = '검색어를 입력하세요.';
    dom.bookBadge.textContent = kindLabel;
    dom.bookBadge.classList.remove('is-suspended');
    dom.bookTitle.textContent = '불러오는 중...';

    const prevCustom = activeCustomBook;
    activeCustomBook = kindLabel === 'EPUB' ? null : source;
    if (prevCustom && prevCustom !== source && typeof prevCustom.dispose === 'function') {
        try { prevCustom.dispose(); } catch (e) {}
    }

    try {
        const book = await engine.open(source, { initialLocation: 0 });
        if (mySeq !== openSeq || !book) return;

        dom.bookTitle.textContent = book.metadata?.title || '제목 없음';
        renderToc(engine.getToc());
        refreshDiagnosticsView();
        showToast(`${dom.bookTitle.textContent} 열기 완료`);
    } catch (err) {
        if (mySeq !== openSeq) return;
        const msg = err?.code === 'DRM_PROTECTED'
            ? 'DRM으로 보호된 EPUB 파일은 열 수 없습니다.'
            : (err?.message || '파일을 여는 중 오류가 발생했습니다.');
        dom.bookTitle.textContent = '열기 실패';
        showToast(msg);
    }
}

/**
 * 업로드된 로컬 파일을 판별해 EPUB 또는 TXT로 엽니다.
 * @param {File|null|undefined} file
 */
async function handleSelectedFile(file) {
    if (!file) return;
    const lowerName = (file.name || '').toLowerCase();
    if (lowerName.endsWith('.epub')) {
        await openBookSource(file, 'EPUB');
    } else if (lowerName.endsWith('.txt')) {
        const txtBook = await createTxtBookFromFile(file);
        await openBookSource(txtBook, 'TXT');
    } else {
        showToast('지원 형식은 .epub 또는 .txt 파일입니다.');
    }
}

/**
 * UI 이벤트 리스너를 바인딩합니다.
 */
function bindUiEvents() {
    dom.btnOpenFile.addEventListener('click', () => dom.fileInput.click());
    dom.fileInput.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        dom.fileInput.value = '';
        await handleSelectedFile(file);
    });

    dom.btnOpenGuide.addEventListener('click', async () => {
        await openBookSource(createBuiltinGuideBook(), 'GUIDE');
    });

    for (const btn of dom.panelButtons) {
        btn.addEventListener('click', () => togglePanel(btn.dataset.panel));
    }
    dom.btnClosePanel.addEventListener('click', () => togglePanel(null));

    dom.btnPrevChapter.addEventListener('click', () => engine?.prevChapter({ source: 'uiButton' }));
    dom.btnPrevPage.addEventListener('click', () => engine?.prevPage({ source: 'uiButton' }));
    dom.btnNextPage.addEventListener('click', () => engine?.nextPage({ source: 'uiButton' }));
    dom.btnNextChapter.addEventListener('click', () => engine?.nextChapter({ source: 'uiButton' }));

    // 조판 / 테마 컨트롤
    const syncLayoutFromControls = () => {
        if (!engine) return;
        const fontSize = Number(dom.optFontSize.value);
        const lineHeight = Number(dom.optLineHeight.value);
        dom.optFontSizeVal.textContent = `${fontSize}px`;
        dom.optLineHeightVal.textContent = lineHeight.toFixed(1);

        engine.setLayoutOptions({
            flow: dom.optFlow.value,
            pageSpread: dom.optSpread.value,
            slotMode: dom.optSlot.value,
            fontSize,
            lineHeight,
            margins: MARGIN_PRESETS[dom.optMargin.value] || MARGIN_PRESETS.normal,
            mediaSnapMap: dom.optMediaSnap.checked,
            skipLeadingBlankLines: dom.optSkipBlank.checked,
            source: 'demoSettings'
        });
    };

    dom.optFlow.addEventListener('change', syncLayoutFromControls);
    dom.optSpread.addEventListener('change', syncLayoutFromControls);
    dom.optSlot.addEventListener('change', syncLayoutFromControls);
    dom.optFontSize.addEventListener('input', syncLayoutFromControls);
    dom.optLineHeight.addEventListener('input', syncLayoutFromControls);
    dom.optMargin.addEventListener('change', syncLayoutFromControls);
    dom.optMediaSnap.addEventListener('change', syncLayoutFromControls);
    dom.optSkipBlank.addEventListener('change', syncLayoutFromControls);

    dom.optTheme.addEventListener('change', () => {
        const nextTheme = THEME_PRESETS[dom.optTheme.value] ?? null;
        if (engine) {
            engine.setTheme(nextTheme);
        } else {
            applyHostThemeUi(nextTheme);
        }
    });

    // 본문 검색
    dom.searchForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!engine) return;
        const query = dom.searchInput.value.trim();
        const mySearchSeq = ++searchSeq;
        dom.searchResults.textContent = '';

        if (!query) {
            dom.searchStatus.textContent = '검색어를 입력하세요.';
            return;
        }

        dom.searchStatus.textContent = '검색 중...';
        let hitCount = 0;

        for await (const hit of engine.search(query)) {
            if (mySearchSeq !== searchSeq) return;
            hitCount++;

            const li = document.createElement('li');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'search-hit-btn';

            const metaEl = document.createElement('small');
            metaEl.textContent = `챕터 ${hit.spineIndex + 1}`;
            const excerptEl = document.createElement('span');
            excerptEl.textContent = hit.excerpt;

            btn.appendChild(metaEl);
            btn.appendChild(excerptEl);
            btn.addEventListener('click', () => engine.goTo(hit.cfi, { source: 'search' }));
            li.appendChild(btn);
            dom.searchResults.appendChild(li);

            if (hitCount >= 100) break;
        }

        if (mySearchSeq === searchSeq) {
            dom.searchStatus.textContent = hitCount > 0
                ? `${hitCount}건 검색됨`
                : '일치하는 본문이 없습니다.';
        }
    });

    // CFI & 진단 컨트롤
    dom.btnCopyCfi.addEventListener('click', async () => {
        const cfi = dom.cfiCurrent.value;
        if (!cfi) return;
        try {
            await navigator.clipboard.writeText(cfi);
            showToast('현재 CFI를 복사했습니다.');
        } catch (err) {
            dom.cfiCurrent.select();
            showToast('CFI 입력창이 선택되었습니다.');
        }
    });

    dom.cfiJumpForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const rawCfi = dom.cfiJumpInput.value.trim();
        if (!rawCfi || !engine) return;
        await engine.goTo(rawCfi, { source: 'cfiJump' });
    });

    dom.optDiagEnabled.addEventListener('change', () => {
        engine?.setDiagnosticsEnabled(dom.optDiagEnabled.checked);
        refreshDiagnosticsView();
    });

    dom.btnSuspend.addEventListener('click', () => {
        engine?.suspend({ caller: 'demoButton' });
        refreshDiagnosticsView();
    });

    dom.btnResume.addEventListener('click', () => {
        engine?.resume({ caller: 'demoButton' });
        refreshDiagnosticsView();
    });

    dom.btnRefreshDiag.addEventListener('click', refreshDiagnosticsView);

    // 드래그 앤 드롭 업로드
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragDepth++;
        dom.dropOverlay.hidden = false;
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dom.dropOverlay.hidden = true;
    });
    window.addEventListener('drop', async (e) => {
        e.preventDefault();
        dragDepth = 0;
        dom.dropOverlay.hidden = true;
        const file = e.dataTransfer?.files?.[0];
        await handleSelectedFile(file);
    });

    // 호스트 창 키보드 내비게이션 (입력창 포커스 시 제외)
    window.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
        if (e.key === 'ArrowRight' || e.key === 'PageDown') {
            e.preventDefault();
            engine?.nextPage({ source: 'keyboard' });
        } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
            e.preventDefault();
            engine?.prevPage({ source: 'keyboard' });
        }
    });

    window.addEventListener('beforeunload', () => {
        engine?.destroy();
    });
}

/**
 * 데모 애플리케이션을 부트스트랩합니다.
 */
async function bootstrap() {
    bindUiEvents();

    const initialTheme = THEME_PRESETS[dom.optTheme.value] ?? null;
    applyHostThemeUi(initialTheme);

    try {
        const { EwbEngine, EngineState, EpubParser, createLogger } = await loadEwbExports();
        EngineStateRef = EngineState;

        const logger = createLogger({
            namespace: 'EWB-DEMO',
            level: 'warn'
        });

        const parser = new EpubParser({
            logger,
            resolverOptions: {
                blockExternalUrls: true,
                handleMissingResources: true,
                onUnresolvedResource: ({ kind, rawRef }) => {
                    logger.warn?.(`리소스 차단/누락 [${kind}]: ${rawRef}`);
                }
            }
        });

        engine = new EwbEngine({
            container: dom.viewerStage,
            slotMode: dom.optSlot.value,
            flow: dom.optFlow.value,
            pageSpread: dom.optSpread.value,
            fontSize: Number(dom.optFontSize.value),
            lineHeight: Number(dom.optLineHeight.value),
            margins: MARGIN_PRESETS[dom.optMargin.value],
            mediaSnapMap: dom.optMediaSnap.checked,
            skipLeadingBlankLines: dom.optSkipBlank.checked,
            theme: initialTheme,
            diagnostics: dom.optDiagEnabled.checked,
            autoResize: true,
            parser,
            logger
        });

        engine.use(HostThemeSyncMod);
        engine.use(KeyboardNavigationMod);

        engine.on('relocate', ({ detail }) => updateLocationUi(detail));
        engine.on('stateChange', ({ detail }) => {
            if (EngineStateRef) {
                dom.bookBadge.classList.toggle('is-suspended', detail.next === EngineStateRef.SUSPENDED);
            }
            if (activePanelName === 'diag') refreshDiagnosticsView();
        });
        engine.on('diagnostics', () => {
            if (activePanelName === 'diag') refreshDiagnosticsView();
        });

        await openBookSource(createBuiltinGuideBook(), 'GUIDE');
    } catch (err) {
        dom.bookTitle.textContent = '초기화 실패';
        showToast(err?.message || '엔진 로드에 실패했습니다.');
    }
}

bootstrap();