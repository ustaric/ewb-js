/**
 * 🚀 EWB 차세대 확장형 EPUB 뷰어 코어 엔진 오케스트레이터 (EwbEngine)
 * - 🧩 [Mod/Plugin 아키텍처] HookBus(중계소) + EngineContext(API 집합소) + engine.use(mod)/unuse(mod) 지원
 * - 🎨 [테마 API 분리] setTheme / getTheme로 userCss(폰트/문단)를 유지한 채 배경색·글자색·링크색 0ms 즉시 전환
 * - 🪟 [슬롯 통합] SlotController를 통해 single / triple 슬롯 모드 및 0ms 챕터 전환 기본 제공
 * - 💤 [절전/재개 계약] suspend() / resume()으로 EngineState.SUSPENDED 전환 시 인접 프리로드 중단·대기 슬롯 해제 및 복귀 재개
 * - 🖼️ [이미지 스냅 맵 제어] mediaSnapMap(기본 true) 옵션 및 hasChapterMedia/getScrolledSnapMap 공개 API로 이미지 포함 챕터만 선택적 사전 계산 제어
 * - 📐 [한 줄 스냅 & 부드러운 스크롤] ViewportSnap + PaginatorLayout 기반으로 가로/세로/애니메이션 제어
 * - 📱 [네이티브 스크롤 정착 동기화] scrolled 모드 네이티브 스크롤 정착 시 1회 relocate 발행
 * - 🧭 [입력 출처(source) 계약] trigger(동작) + source(입력 장치/호출자)를 엔진 로그 및 relocate 이벤트에 일관 전달
 * - 📡 [온디맨드 진단 계약] diagnostics(기본 false) + setDiagnosticsEnabled / getDiagnosticsSnapshot / 'diagnostics' 이벤트 제공 (OFF 시 부하 0%)
 * - 🔬 [정밀 뷰포트 추적 로그] 이동 시 첫째/마지막 줄, 줄·문단 수, 상하좌우 여백, 상·하단 잘림 실측치 통합 출력
 * - 🎯 [전체 API 개방] 이동, 좌표/라인 측정, 재조판, 검색, CFI 코덱, 프레임 순회까지 외부 커스텀 API 100% 개방
 * 파일 경로: web/ewb-js/core/EwbEngine.js
 * @module ewb-js/core/EwbEngine
 */

import { createLogger } from '../utils/Logger.js';
import { HookBus } from './HookBus.js';
import { EngineContext } from './EngineContext.js';
import { SlotController } from './SlotController.js';
import { EpubParser } from '../parser/EpubParser.js';
import { CfiCodec } from '../layout/CfiCodec.js';

export const EngineState = {
    IDLE: 'IDLE',
    OPENING: 'OPENING',
    READY: 'READY',
    ACTIVE: 'ACTIVE',
    SUSPENDED: 'SUSPENDED',
    DESTROYED: 'DESTROYED'
};

/**
 * HTML5 표준 EPUB 뷰어 코어 엔진 클래스
 */
export class EwbEngine {
    /**
     * @param {Object} options
     * @param {HTMLElement} options.container - 뷰어를 마운트할 DOM 컨테이너
     * @param {'single'|'triple'} [options.slotMode='triple'] - 슬롯 동작 모드
     * @param {'paginated'|'scrolled'} [options.flow='paginated'] - 보기 방식
     * @param {'auto'|'single'|'double'} [options.pageSpread='auto'] - 가로 다단 설정
     * @param {'instant'|'smooth'} [options.transition='instant'] - 페이지 전환 방식
     * @param {boolean} [options.skipLeadingBlankLines=false] - scrolled 모드 페이지 이동 시 상단 소형 빈 줄 스킵 여부
     * @param {boolean} [options.mediaSnapMap=true] - scrolled 모드 이미지 포함 챕터 사전 스냅 맵 계산 활성 여부
     * @param {boolean} [options.autoResize=true] - 컨테이너 ResizeObserver 자동 relayout 활성 여부 (외부 뷰포트 제어 시 false)
     * @param {boolean} [options.diagnostics=false] - 온디맨드 진단 계측 활성 여부
     * @param {number} [options.fontSize=16] - 기본 글자 크기 (px)
     * @param {number} [options.lineHeight=1.4] - 기본 줄간격 배수
     * @param {Object} [options.margins] - { top, bottom, left, right }
     * @param {Object|null} [options.theme=null] - 초기 테마 { backgroundColor, textColor, linkColor, selectionColor }
     * @param {string} [options.userCss=''] - 사용자 테마/폰트 CSS
     * @param {Object|null} [options.logger=null] - EngineLogger 인스턴스 또는 logger 옵션
     * @param {Object|null} [options.parser=null] - 커스텀 EPUB 파서 주입 (선택)
     * @param {Object|null} [options.cfiCodec=null] - 커스텀 CFI 코덱 주입 (선택)
     */
    constructor(options = {}) {
        if (!options.container) {
            throw new Error('[EwbEngine] options.container DOM element is required.');
        }

        this.container = options.container;
        this.logger = (options.logger && typeof options.logger.child === 'function')
            ? options.logger
            : createLogger(options.logger || {});
        this._log = this.logger.child('EwbEngine');

        this.state = EngineState.IDLE;
        this._isDestroyed = false;
        this._isSuspended = false;
        this._openToken = 0;

        this._diagnosticsEnabled = Boolean(options.diagnostics);
        this._diagTimings = {
            lastOpenMs: null,
            lastParseMs: null,
            lastRelayoutMs: null,
            lastGoToMs: null
        };

        this._baseBackgroundColor = options.backgroundColor || 'transparent';
        this._theme = null;

        this.layoutOptions = {
            flow: options.flow === 'scrolled' ? 'scrolled' : 'paginated',
            pageSpread: options.pageSpread || 'auto',
            transition: options.transition === 'smooth' ? 'smooth' : 'instant',
            skipLeadingBlankLines: Boolean(options.skipLeadingBlankLines),
            mediaSnapMap: options.mediaSnapMap !== false,
            fontSize: Number(options.fontSize || 16),
            lineHeight: Number(options.lineHeight || 1.4),
            marginTop: Number(options.margins?.top ?? options.marginTop ?? 40),
            marginBottom: Number(options.margins?.bottom ?? options.marginBottom ?? 40),
            marginLeft: Number(options.margins?.left ?? options.marginLeft ?? 48),
            marginRight: Number(options.margins?.right ?? options.marginRight ?? 48),
            columnGap: Number(options.columnGap ?? 40),
            backgroundColor: this._baseBackgroundColor,
            usableWidth: this._measureContainerSize().width,
            usableHeight: this._measureContainerSize().height
        };
        this._userCss = options.userCss || '';

        if (options.theme && typeof options.theme === 'object') {
            this._applyThemeState(options.theme);
        }

        // 1. 중계소(HookBus) & API 집합소(EngineContext) 초기화
        this.hookBus = new HookBus({ logger: this.logger });
        this.context = new EngineContext(this, this.hookBus, this.logger);

        // 2. 파서 · CFI 코덱 초기화 (주입 또는 기본 모듈)
        this.parser = options.parser || new EpubParser({ logger: this.logger });
        this.cfiCodec = options.cfiCodec || new CfiCodec();

        /** @type {Object|null} 파싱된 Book 객체 */
        this.book = null;
        this._ownsBookResources = false;
        /** @type {Map<number, boolean>} 마운트/프리로드로 확인된 챕터별 이미지 포함 여부 캐시 */
        this._chapterMediaCache = new Map();
        /** @type {Array<{ name: string, modRef: Function|Object, teardown: Function|null }>} */
        this._installedMods = [];
        /** @type {Set<Object>} 외부 모드가 생성한 독립 ChapterFrame 추적 목록 */
        this._externalFrames = new Set();
        /** @type {Map<string, Set<Function>>} */
        this._eventListeners = new Map();

        // 3. 컨테이너 기본 스타일, 기본 내부 링크·테마·네이티브스크롤·GC 폴백, SlotController 구성
        this._prepareContainer();
        this._registerDefaultCoreHooks();

        this.slots = new SlotController({
            container: this.container,
            slotMode: options.slotMode === 'single' ? 'single' : 'triple',
            loadChapterHtml: (idx) => this._loadResolvedChapterHtml(idx),
            getSectionHref: (idx) => this.book?.sections?.[idx]?.href || '',
            getSpineCount: () => this.book?.sections?.length || 0,
            getLayoutOptions: () => this._getEffectiveLayoutOptions(),
            getUserCss: () => this._userCss,
            canPreload: () => (
                !this._isDestroyed &&
                !this._isSuspended &&
                this.state !== EngineState.IDLE &&
                this.state !== EngineState.SUSPENDED &&
                this.state !== EngineState.DESTROYED
            ),
            diagnostics: this._diagnosticsEnabled,
            onDiagnosticsEvent: (payload) => this._emitDiagnostics('slot', payload),
            hookBus: this.hookBus,
            logger: this.logger
        });

        // 4. ResizeObserver 자동 대응 (autoResize: false 시 외부 뷰포트 관리자에게 위임)
        this._autoResize = options.autoResize !== false;
        this._lastObservedSize = this._measureContainerSize();
        this._resizeTimer = null;
        this._resizeObserver = this._autoResize ? this._initResizeObserver() : null;

        this._log.trace({
            action: 'init',
            caller: 'new EwbEngine',
            state: this.state,
            delta: `${this._lastObservedSize.width}x${this._lastObservedSize.height}px, margins(T:${this.layoutOptions.marginTop} B:${this.layoutOptions.marginBottom} L:${this.layoutOptions.marginLeft} R:${this.layoutOptions.marginRight}), autoResize=${this._autoResize}, mediaSnapMap=${this.layoutOptions.mediaSnapMap}`,
            result: `slotMode=${this.slots.slotMode}, flow=${this.layoutOptions.flow}`
        });
    }

    /**
     * 온디맨드 진단 모드 활성 시에만 'diagnostics' 표준 이벤트를 발행합니다.
     * @param {'engine'|'slot'} domain
     * @param {Object} [detail={}]
     * @private
     */
    _emitDiagnostics(domain, detail = {}) {
        if (!this._diagnosticsEnabled || this._isDestroyed) return;
        this._emit('diagnostics', { domain, ...detail });
    }

    /**
     * 현재 엔진의 온디맨드 진단 계측 활성화 여부를 반환합니다.
     * @returns {boolean}
     */
    isDiagnosticsEnabled() {
        return this._diagnosticsEnabled;
    }

    /**
     * 엔진과 하위 슬롯/프레임의 온디맨드 진단 계측 모드를 ON/OFF 전환합니다.
     * @param {boolean} [enabled=false]
     */
    setDiagnosticsEnabled(enabled = false) {
        if (this._isDestroyed) return;
        const next = Boolean(enabled);
        this._diagTimings.lastOpenMs = null;
        this._diagTimings.lastParseMs = null;
        this._diagTimings.lastRelayoutMs = null;
        this._diagTimings.lastGoToMs = null;

        this._diagnosticsEnabled = next;
        this.slots?.setDiagnosticsEnabled?.(next);
        for (const extFrame of this._externalFrames) {
            if (extFrame && !extFrame.isDestroyed && !extFrame.isBaseline) {
                extFrame.setDiagnosticsEnabled?.(next);
            }
        }
    }

    /**
     * 현재 엔진 내부 리소스(프레임·타이머·Blob URL·옵저버·슬롯 토큰·구간 타이밍) 스냅샷을 읽기 전용으로 반환합니다.
     * - 평소 diagnostics OFF 상태에서도 호출 시점의 라이브 객체 크기만 조회하므로 상시 부하가 없습니다.
     * @returns {Object}
     */
    getDiagnosticsSnapshot() {
        const slotSnap = this.slots?.getDiagnosticsSnapshot?.() || null;
        const resolverStats = (typeof this.book?.resolver?.getStats === 'function')
            ? this.book.resolver.getStats()
            : null;

        let listenerCount = 0;
        this._eventListeners.forEach((set) => {
            listenerCount += set.size;
        });

        let frameBlobCount = 0;
        let frameTimerCount = 0;
        const inspectFrame = (fSnap) => {
            if (!fSnap || fSnap.isDestroyed) return;
            if (fSnap.hasBlobUrl) frameBlobCount++;
            if (fSnap.hasNativeScrollTimer) frameTimerCount++;
            if (fSnap.hasLateImageTimer) frameTimerCount++;
        };
        if (slotSnap?.frames) {
            inspectFrame(slotSnap.frames.prev);
            inspectFrame(slotSnap.frames.current);
            inspectFrame(slotSnap.frames.next);
        }
        for (const extFrame of this._externalFrames) {
            if (extFrame && !extFrame.isDestroyed) {
                inspectFrame(extFrame.getDiagnosticsSnapshot?.());
            }
        }

        const domIframeCount = (this.container && typeof this.container.querySelectorAll === 'function')
            ? this.container.querySelectorAll('iframe.ewb-chapter-frame').length
            : 0;

        const activeTimerCount = (this._resizeTimer ? 1 : 0)
            + (slotSnap?.activeTimerCount || 0)
            + frameTimerCount;

        const resolverBlobCount = resolverStats ? Number(resolverStats.totalBlobCount || 0) : 0;
        const activeBlobUrlCount = resolverBlobCount + frameBlobCount;

        return {
            enabled: this._diagnosticsEnabled,
            state: this.state,
            isDestroyed: this._isDestroyed,
            isSuspended: this._isSuspended,
            openToken: this._openToken,
            installedModCount: this._installedMods.length,
            eventListenerCount: listenerCount,
            externalFrameCount: this._externalFrames.size,
            domIframeCount,
            hasResizeObserver: Boolean(this._resizeObserver),
            hasResizeTimer: Boolean(this._resizeTimer),
            ownsBookResources: this._ownsBookResources,
            resolverStats,
            slots: slotSnap,
            activeTimerCount,
            activeBlobUrlCount,
            timings: this._diagnosticsEnabled ? { ...this._diagTimings } : null
        };
    }

    /**
     * 코어 기본 내부 앵커 링크 처리, 신규 프레임 테마 주입, 네이티브 스크롤 정착 동기화, 미디어 캐시 및 외부 프레임 소독 훅을 등록합니다.
     * @returns {void}
     * @private
     */
    _registerDefaultCoreHooks() {
        this.hookBus.on('onFrameMount', (payload) => {
            if (payload?.frame && typeof payload.frame.setThemeStyle === 'function') {
                payload.frame.setThemeStyle(this.getThemeCss());
            }
        }, { priority: 999, name: 'ewb-default-theme-injector' });

        this.hookBus.on('onFrameReady', (payload) => {
            if (this._isDestroyed || !payload?.frame || payload.frame.isBaseline) return;
            if (typeof payload.frame.hasMedia === 'function') {
                this._chapterMediaCache.set(Number(payload.spineIndex), Boolean(payload.frame.hasMedia()));
            }
        }, { priority: 999, name: 'ewb-media-cache-tracker' });

        this.hookBus.on('onLinkClick', (payload) => {
            if (!payload || payload.isExternal || !payload.href) return;
            const resolvedHref = this._resolveRelativeHref(payload.href, payload.chapterHref || '');
            this.goTo(resolvedHref, { behavior: 'instant', source: 'internalLink' });
            return { handled: true };
        }, { priority: 999, name: 'ewb-default-link-handler' });

        this.hookBus.on('onNativeScrollEnd', (payload) => {
            if (this._isDestroyed || this.state !== EngineState.ACTIVE) return;
            const currentFrame = this.slots.getCurrentFrame();
            if (!payload?.frame || payload.frame !== currentFrame) return;
            if (this.layoutOptions.flow !== 'scrolled') return;
            this._emitRelocate('nativeScroll', 'nativeTouch');
        }, { priority: 999, name: 'ewb-native-scroll-relocate' });

        this.hookBus.on('onFrameDestroy', (payload) => {
            if (payload?.frame && this._externalFrames.has(payload.frame)) {
                this._externalFrames.delete(payload.frame);
            }
        }, { priority: 999, name: 'ewb-external-frame-gc' });
    }

    /**
     * 테마 객체를 내부 상태에 정규화 반영합니다.
     * @param {Object|null} theme
     * @private
     */
    _applyThemeState(theme) {
        if (!theme || typeof theme !== 'object' || Object.keys(theme).length === 0) {
            this._theme = null;
            this.layoutOptions.backgroundColor = this._baseBackgroundColor;
            return;
        }

        const normalized = {
            backgroundColor: String(theme.backgroundColor ?? theme.bg ?? '').trim(),
            textColor: String(theme.textColor ?? theme.color ?? theme.fg ?? '').trim(),
            linkColor: String(theme.linkColor ?? theme.link ?? '').trim(),
            selectionColor: String(theme.selectionColor ?? theme.selection ?? '').trim()
        };
        const hasAny = Boolean(
            normalized.backgroundColor
            || normalized.textColor
            || normalized.linkColor
            || normalized.selectionColor
        );

        this._theme = hasAny ? normalized : null;
        this.layoutOptions.backgroundColor = normalized.backgroundColor || this._baseBackgroundColor;
    }

    /**
     * 현재 설정된 테마 객체를 바탕으로 iframe 주입용 CSS 문자열을 생성합니다.
     * - TTS 형광펜(.tts-reading-highlight) 및 호환 안내 블록(.ewb-recovery-placeholder)의 배경은 보호합니다.
     * @returns {string}
     */
    getThemeCss() {
        const theme = this._theme;
        if (!theme) return '';

        const rules = [];
        if (theme.backgroundColor || theme.textColor) {
            rules.push(`
                html, body {
                    ${theme.backgroundColor ? `background-color: ${theme.backgroundColor} !important;` : ''}
                    ${theme.textColor ? `color: ${theme.textColor} !important;` : ''}
                }
            `);
        }
        if (theme.backgroundColor) {
            rules.push(`
                body div:not(.tts-reading-highlight):not(.ewb-recovery-placeholder),
                body p:not(.tts-reading-highlight),
                body section:not(.ewb-recovery-placeholder),
                body article, body main, body aside, body figure,
                body table, body thead, body tbody, body tfoot, body tr, body th, body td,
                body blockquote, body pre {
                    background-color: transparent !important;
                }
            `);
        }
        if (theme.textColor) {
            rules.push(`
                body p, body div, body span, body li, body dt, body dd,
                body blockquote, body pre, body code, body kbd, body samp,
                body h1, body h2, body h3, body h4, body h5, body h6,
                body em, body strong, body b, body i, body small, body sub, body sup,
                body mark, body del, body ins, body cite, body q, body abbr, body dfn,
                body table, body caption, body thead, body tbody, body tfoot, body tr, body th, body td,
                body figure, body figcaption, body aside, body section, body article, body main,
                body label, body legend, body summary, body details, body address,
                body ruby, body rt, body rp {
                    color: inherit !important;
                }
            `);
        }
        if (theme.linkColor) {
            rules.push(`
                a, a * {
                    color: ${theme.linkColor} !important;
                }
            `);
        }
        if (theme.selectionColor) {
            rules.push(`
                ::selection {
                    background: ${theme.selectionColor} !important;
                }
            `);
        }
        return rules.join('\n').trim();
    }

    /**
     * 외부 모드가 생성한 독립 ChapterFrame을 엔진 수명주기에 등록합니다.
     * @param {Object} frame
     * @private
     */
    _trackExternalFrame(frame) {
        if (!frame || this._isDestroyed) return;
        this._externalFrames.add(frame);
    }

    /**
     * 챕터 기준 상대 href(`../Text/ch2.xhtml#sec`)를 정규 경로로 해석합니다.
     * @param {string} rawHref
     * @param {string} [baseHref='']
     * @returns {string}
     * @private
     */
    _resolveRelativeHref(rawHref, baseHref = '') {
        const trimmed = String(rawHref || '').trim();
        if (!trimmed || trimmed.startsWith('#')) return trimmed;
        try {
            const cleanBase = String(baseHref || '').replace(/^\/+/, '');
            const url = new URL(trimmed, `https://ewb.local/${cleanBase}`);
            return `${url.pathname.replace(/^\/+/, '')}${url.hash || ''}`;
        } catch (e) {
            return trimmed;
        }
    }

    /**
     * 컨테이너 위치·클리핑·여백 영역 배경색을 초기화합니다.
     * @private
     */
    _prepareContainer() {
        const computed = window.getComputedStyle(this.container);
        if (computed.position === 'static') {
            this.container.style.position = 'relative';
        }
        this.container.style.overflow = 'hidden';
        this._syncContainerBackground();
    }

    /**
     * 외곽 여백 영역과 본문 배경색이 일치하도록 컨테이너 배경색을 동기화합니다.
     * @private
     */
    _syncContainerBackground() {
        if (!this.container) return;
        const bg = this.layoutOptions?.backgroundColor;
        if (bg && bg !== 'transparent') {
            this.container.style.backgroundColor = bg;
        } else {
            this.container.style.removeProperty('background-color');
        }
    }

    /**
     * 중첩 margins 객체({ top, bottom, left, right })를 포함한 부분 레이아웃 옵션을 정규화합니다.
     * @param {Object} [partial={}]
     * @returns {Object}
     * @private
     */
    _normalizeLayoutOptions(partial = {}) {
        const { slotMode, margins, userCss, source, ...rest } = partial;
        const normalized = { ...rest };
        if (margins && typeof margins === 'object') {
            if (margins.top !== undefined) normalized.marginTop = Number(margins.top);
            if (margins.bottom !== undefined) normalized.marginBottom = Number(margins.bottom);
            if (margins.left !== undefined) normalized.marginLeft = Number(margins.left);
            if (margins.right !== undefined) normalized.marginRight = Number(margins.right);
        }
        if (normalized.flow !== undefined) {
            normalized.flow = normalized.flow === 'scrolled' ? 'scrolled' : 'paginated';
        }
        if (normalized.transition !== undefined) {
            normalized.transition = normalized.transition === 'smooth' ? 'smooth' : 'instant';
        }
        if (normalized.skipLeadingBlankLines !== undefined) {
            normalized.skipLeadingBlankLines = Boolean(normalized.skipLeadingBlankLines);
        }
        if (normalized.mediaSnapMap !== undefined) {
            normalized.mediaSnapMap = Boolean(normalized.mediaSnapMap);
        }
        return normalized;
    }

    /** @private */
    _measureContainerSize() {
        const rect = this.container?.getBoundingClientRect?.();
        const width = Math.max(200, Math.floor(rect?.width || this.container?.clientWidth || window.innerWidth));
        const height = Math.max(200, Math.floor(rect?.height || this.container?.clientHeight || window.innerHeight));
        return { width, height };
    }

    /** @private */
    _getEffectiveLayoutOptions() {
        const size = this._measureContainerSize();
        return {
            ...this.layoutOptions,
            usableWidth: size.width,
            usableHeight: size.height
        };
    }

    /** @private */
    _initResizeObserver() {
        if (typeof ResizeObserver !== 'function') return null;
        const observer = new ResizeObserver(() => {
            if (this._isDestroyed || this.state !== EngineState.ACTIVE) return;
            const curr = this._measureContainerSize();
            if (curr.width === this._lastObservedSize.width && curr.height === this._lastObservedSize.height) {
                return;
            }
            if (this._resizeTimer) clearTimeout(this._resizeTimer);
            this._resizeTimer = setTimeout(() => {
                this._resizeTimer = null;
                if (this._isDestroyed || this.state !== EngineState.ACTIVE) return;
                this._lastObservedSize = this._measureContainerSize();
                this.relayout({ source: 'resizeObserver' });
            }, 150);
        });
        observer.observe(this.container);
        return observer;
    }

    /**
     * 🧩 게임 모드(Mod / Plugin)를 엔진에 장착합니다. (동기/비동기 setup 및 중복 방지 지원)
     * @param {Function|Object} mod - (ctx) => teardown? 함수 또는 { name, setup(ctx), teardown? } 객체
     * @returns {EwbEngine} 체이닝용 엔진 자신
     */
    use(mod) {
        if (this._isDestroyed || !mod) return this;

        const modName = typeof mod === 'function'
            ? (mod.name || 'anonymous-mod')
            : (mod.name || 'named-mod');

        const isDuplicate = this._installedMods.some(
            (m) => m.modRef === mod || (typeof mod === 'object' && mod.name && m.name === mod.name)
        );
        if (isDuplicate) {
            this._log.warn(`⚠️ 이미 장착된 Mod('${modName}') 중복 설치 무시`);
            return this;
        }

        const entry = {
            name: modName,
            modRef: mod,
            teardown: (typeof mod === 'object' && typeof mod.teardown === 'function')
                ? mod.teardown.bind(mod)
                : null
        };

        try {
            let setupResult = null;
            if (typeof mod === 'function') {
                setupResult = mod(this.context);
            } else if (typeof mod === 'object' && typeof mod.setup === 'function') {
                setupResult = mod.setup(this.context);
            } else {
                this._log.warn(`⚠️ 유효하지 않은 Mod 형식('${modName}')`);
                return this;
            }

            this._installedMods.push(entry);

            if (typeof setupResult === 'function') {
                entry.teardown = typeof mod === 'object' ? setupResult.bind(mod) : setupResult;
            } else if (setupResult && typeof setupResult.then === 'function') {
                setupResult.then((resolvedTeardown) => {
                    if (typeof resolvedTeardown === 'function') {
                        const boundTeardown = typeof mod === 'object' ? resolvedTeardown.bind(mod) : resolvedTeardown;
                        if (this._isDestroyed || !this._installedMods.includes(entry)) {
                            try { boundTeardown(); } catch (e) {}
                            return;
                        }
                        entry.teardown = boundTeardown;
                    }
                }).catch((err) => {
                    this._log.error(`❌ 비동기 Mod('${modName}') setup 예외:`, err);
                });
            }

            this._log.info(`🧩 Mod 장착 완료 (${modName})`);
        } catch (err) {
            this._log.error(`❌ Mod('${modName}') 장착 중 예외:`, err);
        }
        return this;
    }

    /**
     * 🧩 장착된 특정 Mod를 이름 또는 원본 참조로 즉시 해제합니다.
     * @param {Function|Object|string} modOrName
     * @returns {boolean} 해제 성공 여부
     */
    unuse(modOrName) {
        if (!modOrName) return false;
        const idx = this._installedMods.findIndex(
            (m) => m.modRef === modOrName || m.name === modOrName
        );
        if (idx === -1) return false;

        const [entry] = this._installedMods.splice(idx, 1);
        if (typeof entry.teardown === 'function') {
            try { entry.teardown(); } catch (err) {
                this._log.warn(`⚠️ Mod('${entry.name}') teardown 예외:`, err);
            }
        }
        this._log.info(`🧩 Mod 해제 완료 (${entry.name})`);
        return true;
    }

    /**
     * 표준 이벤트 리스너 등록 ('load' | 'relocate' | 'chapterChange' | 'stateChange' | 'diagnostics' | 'error')
     * @param {string} eventName
     * @param {Function} listener
     * @returns {() => void} 구독 해제 함수
     */
    on(eventName, listener) {
        if (typeof listener !== 'function') return () => {};
        if (!this._eventListeners.has(eventName)) {
            this._eventListeners.set(eventName, new Set());
        }
        this._eventListeners.get(eventName).add(listener);
        return () => this.off(eventName, listener);
    }

    /** 이벤트 리스너 해제 */
    off(eventName, listener) {
        this._eventListeners.get(eventName)?.delete(listener);
    }

    /** @private */
    _emit(eventName, detail) {
        const set = this._eventListeners.get(eventName);
        if (!set) return;
        set.forEach((fn) => {
            try { fn({ type: eventName, detail }); } catch (err) {
                this._log.warn(`⚠️ 이벤트('${eventName}') 리스너 예외:`, err);
            }
        });
    }

    /** @private */
    _setState(nextState) {
        const prev = this.state;
        this._isSuspended = nextState === EngineState.SUSPENDED;
        if (prev === nextState) return;
        this.state = nextState;
        this._emit('stateChange', { prev, next: nextState });
    }

    /**
     * 📖 EPUB File/Blob 또는 이미 파싱된 Book 객체를 열어 초기 챕터를 준비합니다.
     * - 파싱/초기 마운트 실패 시 상태를 IDLE로 안전 복구하고 자체 파싱한 Book 자원을 정리합니다.
     * @param {File|Blob|ArrayBuffer|Object} source
     * @param {Object} [options={}]
     * @param {number|string|Object} [options.initialLocation=0] - 초기 복원 위치 (index, CFI, href)
     * @returns {Promise<Object|null>} 파싱된 Book 메타/구조 객체 (취소·파괴 시 null)
     */
    async open(source, options = {}) {
        if (this._isDestroyed) throw new Error('[EwbEngine] Cannot open on destroyed engine');

        const token = ++this._openToken;
        const tOpenStart = this._diagnosticsEnabled ? performance.now() : 0;
        const isPreParsedBook = Boolean(source && typeof source === 'object' && Array.isArray(source.sections) && !(source instanceof Blob));

        if (this._diagnosticsEnabled) {
            this._emitDiagnostics('engine', { kind: 'open:start', token, isPreParsed: isPreParsedBook });
        }

        this._setState(EngineState.OPENING);
        this._chapterMediaCache.clear();

        // 이전 슬롯·프리로드 예약 및 책 자원 정리 (외부 공유 Book이 아닌 자체 소유분만)
        if (typeof this.slots.cancelAllPending === 'function') {
            this.slots.cancelAllPending();
        } else {
            this.slots._destroyAllFrames?.();
        }
        if (this._ownsBookResources && typeof this.book?.dispose === 'function') {
            this.book.dispose();
        }
        this.book = null;
        this._ownsBookResources = false;

        let parsedBook = null;
        let ownsParsed = false;

        try {
            if (isPreParsedBook) {
                parsedBook = source;
                ownsParsed = false;
                if (this._diagnosticsEnabled) {
                    this._diagTimings.lastParseMs = 0;
                }
            } else {
                const tParseStart = this._diagnosticsEnabled ? performance.now() : 0;
                parsedBook = await this.parser.parse(source);
                ownsParsed = true;
                if (this._diagnosticsEnabled) {
                    this._diagTimings.lastParseMs = Number((performance.now() - tParseStart).toFixed(1));
                }
            }

            if (this._isDestroyed || token !== this._openToken) {
                if (ownsParsed && typeof parsedBook?.dispose === 'function') {
                    try { parsedBook.dispose(); } catch (e) {}
                }
                if (!this._isDestroyed && this._diagnosticsEnabled) {
                    this._emitDiagnostics('engine', { kind: 'open:cancelled', token, stage: 'afterParse' });
                }
                return null;
            }

            this.book = parsedBook;
            this._ownsBookResources = ownsParsed;

            await this.hookBus.emitAsync('onAfterParse', { book: this.book, engine: this }, { stopOnHandled: false });
            if (this._isDestroyed || token !== this._openToken) {
                if (ownsParsed && this.book === parsedBook && typeof parsedBook?.dispose === 'function') {
                    try { parsedBook.dispose(); } catch (e) {}
                    this.book = null;
                    this._ownsBookResources = false;
                }
                if (!this._isDestroyed && this._diagnosticsEnabled) {
                    this._emitDiagnostics('engine', { kind: 'open:cancelled', token, stage: 'afterHook' });
                }
                return null;
            }
            if (this._isSuspended) {
                if (this._diagnosticsEnabled) {
                    this._emitDiagnostics('engine', { kind: 'open:cancelled', token, stage: 'suspended' });
                }
                return this.book;
            }
            this._setState(EngineState.READY);

            if (options.autoMount !== false) {
                await this.goTo(options.initialLocation ?? 0, { behavior: 'instant', source: 'open' });
                if (this._isDestroyed || token !== this._openToken || this._isSuspended) {
                    if (!this._isDestroyed && this._diagnosticsEnabled) {
                        this._emitDiagnostics('engine', { kind: 'open:cancelled', token, stage: 'afterGoTo' });
                    }
                    return null;
                }
                this._setState(EngineState.ACTIVE);
            }

            if (this._diagnosticsEnabled) {
                const totalMs = Number((performance.now() - tOpenStart).toFixed(1));
                this._diagTimings.lastOpenMs = totalMs;
                this._emitDiagnostics('engine', {
                    kind: 'open:done',
                    token,
                    parseMs: this._diagTimings.lastParseMs,
                    durationMs: totalMs,
                    autoMount: options.autoMount !== false
                });
            }

            return this.book;
        } catch (err) {
            if (!this._isDestroyed && token === this._openToken) {
                if (this._diagnosticsEnabled) {
                    this._emitDiagnostics('engine', {
                        kind: 'open:error',
                        token,
                        message: err?.message || 'open failed',
                        durationMs: Number((performance.now() - tOpenStart).toFixed(1))
                    });
                }
                this._chapterMediaCache.clear();
                this.slots?.cancelAllPending?.();
                if (ownsParsed && typeof parsedBook?.dispose === 'function') {
                    try { parsedBook.dispose(); } catch (e) {}
                }
                this.book = null;
                this._ownsBookResources = false;
                this._setState(EngineState.IDLE);
            }
            throw err;
        }
    }

    /**
     * 💤 엔진을 절전(SUSPENDED) 상태로 전환하고 진행 중이던 인접 프리로드 및 대기 슬롯을 즉시 중단·삭제합니다.
     * - 활성 프레임(currentFrame)과 파싱된 Book 자원은 보존해 resume() 호출 시 즉시 재개할 수 있습니다.
     * @param {Object} [options={}]
     * @param {string} [options.caller='EwbEngine:suspend'] - 호출자 컨텍스트
     * @returns {void}
     */
    suspend(options = {}) {
        if (this._isDestroyed || this.state === EngineState.IDLE || this.state === EngineState.DESTROYED) {
            return;
        }

        const caller = options?.caller || 'EwbEngine:suspend';
        const prevState = this.state;

        if (this._resizeTimer) {
            clearTimeout(this._resizeTimer);
            this._resizeTimer = null;
        }

        this._setState(EngineState.SUSPENDED);
        this.slots?.pausePreload?.();
        this.slots?.getCurrentFrame?.()?._clearNativeScrollSettleTimer?.();

        this._log.trace({
            action: 'suspend',
            caller,
            state: this.state,
            delta: `${prevState} -> ${this.state}`,
            result: 'preload halted and standby slots cleared'
        });
    }

    /**
     * ⏰ 절전(SUSPENDED) 상태의 엔진을 활성(ACTIVE) 상태로 복귀시키고 뷰포트 보정 및 인접 프리로드를 재개합니다.
     * @param {Object} [options={}]
     * @param {string} [options.caller='EwbEngine:resume'] - 호출자 컨텍스트
     * @returns {void}
     */
    resume(options = {}) {
        if (this._isDestroyed || this.state !== EngineState.SUSPENDED) {
            return;
        }

        const caller = options?.caller || 'EwbEngine:resume';
        const prevState = this.state;

        this._setState(EngineState.ACTIVE);

        const currSize = this._measureContainerSize();
        const sizeChanged = currSize.width !== this._lastObservedSize.width || currSize.height !== this._lastObservedSize.height;

        if (sizeChanged) {
            this._lastObservedSize = currSize;
            this.relayout({ source: 'resume' });
        }

        this.slots?.resumePreload?.();

        this._log.trace({
            action: 'resume',
            caller,
            state: this.state,
            delta: `${prevState} -> ${this.state} (sizeChanged=${sizeChanged})`,
            result: 'active and adjacent preload resumed'
        });
    }

    /**
     * 특정 챕터(spineIndex)의 HTML 문자열을 로드합니다.
     * - resolved: true(기본)는 리소스가 Blob URL로 치환된 HTML을, resolved: false는 검색용 원시 HTML을 반환합니다.
     * @param {number} spineIndex
     * @param {Object} [options={}]
     * @param {boolean} [options.resolved=true]
     * @returns {Promise<string>}
     */
    async loadChapterHtml(spineIndex, options = {}) {
        return this._loadResolvedChapterHtml(spineIndex, options);
    }

    /**
     * 특정 챕터(spineIndex)의 Blob 치환 없는 원시 HTML 문자열을 로드합니다. (본문 검색 전용)
     * @param {number} spineIndex
     * @returns {Promise<string>}
     */
    async loadChapterRawHtml(spineIndex) {
        return this._loadResolvedChapterHtml(spineIndex, { resolved: false });
    }

    /** @private */
    async _loadResolvedChapterHtml(spineIndex, options = {}) {
        if (!this.book || !this.book.sections?.[spineIndex]) {
            throw new Error(`Invalid spineIndex: ${spineIndex}`);
        }
        const section = this.book.sections[spineIndex];
        const useResolved = options?.resolved !== false;
        if (useResolved && typeof section.loadResolvedHtml === 'function') {
            return section.loadResolvedHtml();
        }
        if (typeof section.loadHtml === 'function') {
            return section.loadHtml();
        }
        if (typeof section.loadResolvedHtml === 'function') {
            return section.loadResolvedHtml();
        }
        throw new Error(`Section(${spineIndex}) has no HTML loader`);
    }

    /**
     * 🎯 숫자 인덱스, EPUB CFI 문자열, href#id, 또는 { spineIndex, anchor }로 이동합니다.
     * @param {number|string|Object} target
     * @param {Object} [options={}]
     * @param {string} [options.behavior='instant']
     * @param {string} [options.source='api'] - 호출자/입력 출처 식별자
     * @returns {Promise<Object|null>} 이동 후 현재 위치 스냅샷
     */
    async goTo(target, options = {}) {
        if (this._isDestroyed || !this.book) return null;

        const tGoToStart = this._diagnosticsEnabled ? performance.now() : 0;

        if (this.state === EngineState.SUSPENDED || this._isSuspended) {
            this._setState(EngineState.READY);
        }

        const behavior = options.behavior || 'instant';
        const source = options.source || 'api';
        let targetSpine = 0;
        let resolvedRangeOrEl = null;

        // 1. 숫자 섹션 인덱스
        if (typeof target === 'number') {
            targetSpine = target;
        }
        // 2. 객체 { spineIndex | index, anchor }
        else if (target && typeof target === 'object') {
            targetSpine = Number(target.spineIndex ?? target.index ?? 0);
            resolvedRangeOrEl = target.anchor || null;
        }
        // 3. 문자열: EPUB CFI vs href#anchor
        else if (typeof target === 'string') {
            const trimmed = target.trim();
            if (trimmed.startsWith('epubcfi(')) {
                const decoded = this.cfiCodec.parse(trimmed, this.book);
                targetSpine = Number(decoded?.spineIndex ?? 0);
                resolvedRangeOrEl = (doc) => this.cfiCodec.resolveRangeInDocument(decoded, doc);
            } else {
                const matched = this._resolveHrefTarget(trimmed);
                targetSpine = matched.spineIndex;
                if (matched.anchorId) {
                    const id = matched.anchorId;
                    resolvedRangeOrEl = (doc) => {
                        const byId = doc.getElementById(id);
                        if (byId) return byId;
                        try {
                            const escaped = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                                ? CSS.escape(id)
                                : id.replace(/["\\]/g, '\\$&');
                            return doc.querySelector(`[name="${escaped}"]`);
                        } catch (e) {
                            return null;
                        }
                    };
                }
            }
        }

        const frame = await this.slots.mountChapter(targetSpine, 'start');
        if (!frame || this._isDestroyed || this._isSuspended) return null;

        let resolvedDomTarget = null;
        if (resolvedRangeOrEl && frame.doc) {
            resolvedDomTarget = typeof resolvedRangeOrEl === 'function'
                ? resolvedRangeOrEl(frame.doc)
                : resolvedRangeOrEl;
            if (resolvedDomTarget) {
                frame.scrollToTarget(resolvedDomTarget, behavior);
            }
        }

        // 마운트 대기 중 컨테이너 크기가 변했다면 최신 크기로 보정 후 ACTIVE 전환
        const currSize = this._measureContainerSize();
        if (currSize.width !== this._lastObservedSize.width || currSize.height !== this._lastObservedSize.height) {
            this._lastObservedSize = currSize;
            this.slots.relayoutAll(this._getEffectiveLayoutOptions(), this._userCss, resolvedDomTarget);
        }

        frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        this._setState(EngineState.ACTIVE);
        this._emit('load', { spineIndex: frame.spineIndex, doc: frame.doc, frame });
        const loc = this._emitRelocate('goTo', source);
        if (this._diagnosticsEnabled) {
            this._diagTimings.lastGoToMs = Number((performance.now() - tGoToStart).toFixed(1));
        }
        return loc;
    }

    /** @private */
    _resolveHrefTarget(rawHref) {
        const trimmed = String(rawHref || '').trim();
        if (trimmed.startsWith('#')) {
            let anchorId = trimmed.slice(1);
            try { anchorId = decodeURIComponent(anchorId); } catch (e) {}
            const currentIdx = this.slots.getCurrentFrame()?.spineIndex ?? 0;
            return { spineIndex: Math.max(0, currentIdx), anchorId };
        }

        if (typeof this.book?.resolveHref === 'function') {
            let decodedHref = trimmed;
            try { decodedHref = decodeURIComponent(trimmed); } catch (e) {}
            const resolved = this.book.resolveHref(trimmed) || this.book.resolveHref(decodedHref);
            if (resolved && Number.isInteger(resolved.index)) {
                let anchorId = resolved.anchor || '';
                try { anchorId = decodeURIComponent(anchorId); } catch (e) {}
                return { spineIndex: Math.max(0, resolved.index), anchorId };
            }
        }

        const [pathPart, rawAnchorId] = trimmed.split('#');
        let decodedPath = pathPart || '';
        let anchorId = rawAnchorId || '';
        try { decodedPath = decodeURIComponent(decodedPath); } catch (e) {}
        try { anchorId = decodeURIComponent(anchorId); } catch (e) {}

        const cleanTarget = decodedPath.split('?')[0].replace(/^(OEBPS|EPUB|OPS)\//i, '').toLowerCase();
        const filename = cleanTarget.split('/').pop();

        const sections = this.book?.sections || [];
        let idx = sections.findIndex((s) => {
            const secPath = (s.href || '').replace(/^(OEBPS|EPUB|OPS)\//i, '').toLowerCase();
            return secPath === cleanTarget || (filename && secPath.split('/').pop() === filename);
        });

        if (idx < 0 && this.slots.getCurrentFrame()) {
            idx = this.slots.getCurrentFrame().spineIndex;
        }
        return { spineIndex: Math.max(0, idx), anchorId };
    }

    /**
     * 다음 페이지 이동 (챕터 끝 경계 시 다음 챕터 첫 페이지로 0ms 전환, 도서 끝 경계·절전·훅 중단 시 null 반환)
     * @param {Object} [options={}]
     * @param {string} [options.source='api'] - 입력 출처 식별자
     * @returns {Promise<Object|null>}
     */
    async nextPage(options = {}) {
        const frame = this.slots.getCurrentFrame();
        if (!frame || this._isDestroyed || this._isSuspended) return null;

        const behavior = options.behavior || this.layoutOptions.transition;
        const source = options.source || 'api';
        const res = frame.nextPage(options);
        if (!res.moved && res.atBoundary === 'end') {
            const nextFrame = await this.slots.moveChapter('next', { initialPosition: 'start' });
            if (!nextFrame || this._isDestroyed || this._isSuspended) return null;
            nextFrame.syncViewportClipMask({ enabled: true });
            this._emit('chapterChange', { spineIndex: nextFrame.spineIndex, direction: 'next', frame: nextFrame });
            this._emit('load', { spineIndex: nextFrame.spineIndex, doc: nextFrame.doc, frame: nextFrame });
        } else {
            frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        }
        return this._emitRelocate('nextPage', source);
    }

    /**
     * 이전 페이지 이동 (챕터 시작 경계 시 이전 챕터 마지막 페이지로 0ms 전환, 도서 시작 경계·절전·훅 중단 시 null 반환)
     * @param {Object} [options={}]
     * @param {string} [options.source='api'] - 입력 출처 식별자
     * @returns {Promise<Object|null>}
     */
    async prevPage(options = {}) {
        const frame = this.slots.getCurrentFrame();
        if (!frame || this._isDestroyed || this._isSuspended) return null;

        const behavior = options.behavior || this.layoutOptions.transition;
        const source = options.source || 'api';
        const res = frame.prevPage(options);
        if (!res.moved && res.atBoundary === 'start') {
            const prevFrame = await this.slots.moveChapter('prev', { initialPosition: 'end' });
            if (!prevFrame || this._isDestroyed || this._isSuspended) return null;
            prevFrame.syncViewportClipMask({ enabled: true });
            this._emit('chapterChange', { spineIndex: prevFrame.spineIndex, direction: 'prev', frame: prevFrame });
            this._emit('load', { spineIndex: prevFrame.spineIndex, doc: prevFrame.doc, frame: prevFrame });
        } else {
            frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        }
        return this._emitRelocate('prevPage', source);
    }

    /**
     * 다음 챕터로 이동합니다. (기본: 첫 페이지 'start', 도서 끝 경계·절전·훅 중단 시 null 반환)
     * @param {Object} [options={}]
     * @param {'start'|'end'} [options.position='start']
     * @param {string} [options.source='api'] - 입력 출처 식별자
     * @returns {Promise<Object|null>}
     */
    async nextChapter(options = {}) {
        if (this._isDestroyed || this._isSuspended) return null;
        const initialPosition = options.position === 'end' ? 'end' : 'start';
        const source = options.source || 'api';
        const nextFrame = await this.slots.moveChapter('next', { initialPosition });
        if (!nextFrame || this._isDestroyed || this._isSuspended) return null;
        nextFrame.syncViewportClipMask({ enabled: true });
        this._emit('chapterChange', { spineIndex: nextFrame.spineIndex, direction: 'next', frame: nextFrame });
        this._emit('load', { spineIndex: nextFrame.spineIndex, doc: nextFrame.doc, frame: nextFrame });
        return this._emitRelocate('nextChapter', source);
    }

    /**
     * 이전 챕터로 이동합니다. (기본: 첫 페이지 'start', 필요 시 { position: 'end' } 지정 가능, 도서 시작 경계·절전·훅 중단 시 null 반환)
     * @param {Object} [options={}]
     * @param {'start'|'end'} [options.position='start']
     * @param {string} [options.source='api'] - 입력 출처 식별자
     * @returns {Promise<Object|null>}
     */
    async prevChapter(options = {}) {
        if (this._isDestroyed || this._isSuspended) return null;
        const initialPosition = options.position === 'end' ? 'end' : 'start';
        const source = options.source || 'api';
        const prevFrame = await this.slots.moveChapter('prev', { initialPosition });
        if (!prevFrame || this._isDestroyed || this._isSuspended) return null;
        prevFrame.syncViewportClipMask({ enabled: true });
        this._emit('chapterChange', { spineIndex: prevFrame.spineIndex, direction: 'prev', frame: prevFrame });
        this._emit('load', { spineIndex: prevFrame.spineIndex, doc: prevFrame.doc, frame: prevFrame });
        return this._emitRelocate('prevChapter', source);
    }

    /**
     * 현재 챕터 내 특정 0-based 페이지로 직접 이동하고 relocate 이벤트를 발행합니다.
     * @param {number} pageIndex
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions]
     * @param {Object} [extraOptions={}]
     * @returns {{ moved: boolean, currentPage: number, totalPages: number }|null}
     */
    goToPage(pageIndex, behaviorOrOptions, extraOptions = {}) {
        const frame = this.slots.getCurrentFrame();
        if (!frame || this._isDestroyed || this._isSuspended) return null;
        const isObj = behaviorOrOptions && typeof behaviorOrOptions === 'object';
        const requestedBehavior = isObj ? behaviorOrOptions.behavior : behaviorOrOptions;
        const source = (isObj ? behaviorOrOptions.source : extraOptions?.source) || 'api';
        const effectiveBehavior = requestedBehavior || this.layoutOptions.transition;
        const res = frame.goToPage(pageIndex, effectiveBehavior);
        frame.syncViewportClipMask({ enabled: effectiveBehavior !== 'smooth' });
        if (res?.moved) this._emitRelocate('goToPage', source);
        return res;
    }

    /**
     * 현재 챕터의 마지막 페이지로 이동하고 relocate 이벤트를 발행합니다.
     * @param {Object} [options={}]
     * @param {string} [options.source='api']
     * @returns {{ moved: boolean, currentPage: number, totalPages: number }|null}
     */
    goToEnd(options = {}) {
        const frame = this.slots.getCurrentFrame();
        if (!frame || this._isDestroyed || this._isSuspended) return null;
        const source = options?.source || 'api';
        const res = frame.goToEnd();
        frame.syncViewportClipMask({ enabled: true });
        if (res?.moved) this._emitRelocate('goToEnd', source);
        return res;
    }

    /**
     * 현재 챕터 내 특정 DOM Range 또는 Element 위치로 이동하고 relocate 이벤트를 발행합니다.
     * @param {Range|Element} target
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions='instant']
     * @param {Object} [extraOptions={}]
     * @returns {{ success: boolean, currentPage: number, totalPages: number }|null}
     */
    scrollToTarget(target, behaviorOrOptions = 'instant', extraOptions = {}) {
        const frame = this.slots.getCurrentFrame();
        if (!frame || this._isDestroyed || this._isSuspended) return null;
        const isObj = behaviorOrOptions && typeof behaviorOrOptions === 'object';
        const behavior = isObj ? (behaviorOrOptions.behavior || 'instant') : (behaviorOrOptions || 'instant');
        const source = (isObj ? behaviorOrOptions.source : extraOptions?.source) || 'api';
        const res = frame.scrollToTarget(target, behavior);
        frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        if (res?.success) this._emitRelocate('scrollToTarget', source);
        return res;
    }

    /**
     * 픽셀 단위 스크롤 (마우스 휠 / 터치 폴백 / 자동 스크롤용 — 연속 스크롤 보장을 위해 하단 마스킹 해제)
     * - silentRelocate: true 지정 시 연속 스크롤 프레임마다 무거운 라인/CFI 연산 및 relocate 발행을 생략합니다.
     * @param {number} deltaPx - 이동할 픽셀 변화량
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions='instant'] - 전환 방식 또는 { behavior, source, silentRelocate } 옵션
     * @param {Object} [extraOptions={}] - { source, silentRelocate } 추가 옵션
     * @returns {{ moved: boolean, atBoundary: 'start'|'end'|null }}
     */
    scrollByPixels(deltaPx, behaviorOrOptions = 'instant', extraOptions = {}) {
        const frame = this.slots.getCurrentFrame();
        if (!frame || this._isDestroyed || this._isSuspended) return { moved: false, atBoundary: null };
        const isObj = behaviorOrOptions && typeof behaviorOrOptions === 'object';
        const behavior = isObj ? (behaviorOrOptions.behavior || 'instant') : (behaviorOrOptions || 'instant');
        const source = (isObj ? behaviorOrOptions.source : extraOptions?.source) || 'api';
        const silentRelocate = Boolean(isObj ? behaviorOrOptions.silentRelocate : extraOptions?.silentRelocate);
        const res = frame.scrollByPixels(deltaPx, behavior);
        frame.syncViewportClipMask({ enabled: false });
        if (res.moved && !silentRelocate) this._emitRelocate('scrollByPixels', source);
        return res;
    }

    /**
     * 글자 줄 수 단위 스크롤
     * @param {number} [lineCount=1]
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions='instant']
     * @param {Object} [extraOptions={}]
     * @returns {{ moved: boolean, atBoundary: 'start'|'end'|null }}
     */
    scrollByLines(lineCount = 1, behaviorOrOptions = 'instant', extraOptions = {}) {
        const frame = this.slots.getCurrentFrame();
        const lineH = frame?.paginator?.metrics?.exactLineHeightPx || 24;
        return this.scrollByPixels(Number(lineCount) * lineH, behaviorOrOptions, extraOptions);
    }

    /**
     * 레이아웃/타이포그래피/여백(및 선택적 userCss/mediaSnapMap) 옵션을 갱신하고 읽던 줄 위치를 유지한 채 1회 재조판합니다.
     * @param {Object} [partialOptions={}] - margins 객체, userCss, mediaSnapMap 또는 개별 옵션 지원
     */
    setLayoutOptions(partialOptions = {}) {
        if (this._isDestroyed) return;
        if (partialOptions.slotMode) {
            this.slots.setSlotMode(partialOptions.slotMode);
        }
        if (partialOptions.userCss !== undefined) {
            this._userCss = partialOptions.userCss || '';
            this.slots.forEachFrame((frame) => frame.setUserStyle(this._userCss));
        }
        const normalized = this._normalizeLayoutOptions(partialOptions);
        if (normalized.backgroundColor !== undefined) {
            this._baseBackgroundColor = normalized.backgroundColor || 'transparent';
        }
        Object.assign(this.layoutOptions, normalized);
        this._syncContainerBackground();
        if (this.state === EngineState.ACTIVE) {
            this.relayout({ source: partialOptions.source || 'setLayoutOptions' });
        }
    }

    /**
     * 🎨 외부 테마 플러그인 전용: 본문 배경색·글자색·링크색·선택색을 userCss(폰트/문단)를 건드리지 않고 0ms 즉시 적용합니다.
     * - null 또는 빈 객체({}) 전달 시 테마를 해제하고 기본 배경색으로 복원합니다.
     * @param {{ backgroundColor?: string, textColor?: string, linkColor?: string, selectionColor?: string }|null} [theme=null]
     */
    setTheme(theme = null) {
        if (this._isDestroyed) return;
        this._applyThemeState(theme);
        this._syncContainerBackground();

        const themeCss = this.getThemeCss();
        const bg = this.layoutOptions.backgroundColor;

        this.slots.forEachFrame((frame) => {
            frame.setThemeStyle?.(themeCss);
            frame.setBackgroundColor?.(bg);
        });
        for (const extFrame of this._externalFrames) {
            if (extFrame && !extFrame.isDestroyed) {
                extFrame.setThemeStyle?.(themeCss);
                extFrame.setBackgroundColor?.(bg);
            }
        }

        this.hookBus.emitSync('onThemeChange', {
            theme: this.getTheme(),
            themeCss
        }, { stopOnHandled: false });
    }

    /**
     * 현재 적용 중인 테마 색상 스냅샷을 반환합니다. (미설정 시 null)
     * @returns {{ backgroundColor: string, textColor: string, linkColor: string, selectionColor: string }|null}
     */
    getTheme() {
        return this._theme ? { ...this._theme } : null;
    }

    /**
     * 사용자 폰트/문단 CSS를 갱신하고 활성 상태라면 페이지 수·스페이서를 즉시 재조판합니다.
     * @param {string} [cssText='']
     */
    setUserCss(cssText = '') {
        if (this._isDestroyed) return;
        this._userCss = cssText || '';
        this.slots.forEachFrame((frame) => frame.setUserStyle(this._userCss));
        if (this.state === EngineState.ACTIVE) {
            this.relayout({ source: 'setUserCss' });
        }
    }

    /**
     * 현재 보고 있는 첫 줄 위치를 보존하며 활성·대기 슬롯을 재조판하고 onRelayout 훅을 발행합니다.
     * @param {Object} [options={}]
     * @param {string} [options.source='relayout']
     */
    relayout(options = {}) {
        if (this._isDestroyed || this._isSuspended) return;
        const diagActive = this._diagnosticsEnabled;
        const relayoutSource = options?.source || 'relayout';
        const tRelayoutStart = diagActive ? performance.now() : 0;
        if (diagActive) {
            this._emitDiagnostics('engine', { kind: 'relayout:start', source: relayoutSource });
        }

        const frame = this.slots.getCurrentFrame();
        let anchorRange = null;

        if (frame?.doc) {
            const firstLine = frame.getFirstVisibleLine({ resolveLineText: true });
            if (firstLine?.node) {
                try {
                    const range = frame.doc.createRange();
                    range.setStart(firstLine.node, firstLine.startOffset || 0);
                    range.collapse(true);
                    anchorRange = range;
                } catch (e) {}
            }
        }

        const effectiveOptions = this._getEffectiveLayoutOptions();
        this._lastObservedSize = { width: effectiveOptions.usableWidth, height: effectiveOptions.usableHeight };
        this.slots.relayoutAll(effectiveOptions, this._userCss, anchorRange);
        if (anchorRange) {
            try { anchorRange.detach(); } catch (e) {}
        }

        const activeSpineIndex = this.slots.getCurrentFrame()?.spineIndex ?? 0;
        const relayoutMs = diagActive ? Number((performance.now() - tRelayoutStart).toFixed(1)) : null;
        if (diagActive) {
            this._diagTimings.lastRelayoutMs = relayoutMs;
        }

        const relayoutPayload = {
            spineIndex: activeSpineIndex,
            metrics: this.getViewportMetrics(),
            layoutOptions: this.getLayoutOptions()
        };
        if (diagActive) {
            relayoutPayload.durationMs = relayoutMs;
        }
        this.hookBus.emitSync('onRelayout', relayoutPayload, { stopOnHandled: false });

        if (diagActive) {
            this._emitDiagnostics('engine', {
                kind: 'relayout:done',
                source: relayoutSource,
                spineIndex: activeSpineIndex,
                durationMs: relayoutMs
            });
        }

        this._emitRelocate('relayout', relayoutSource);
    }

    /**
     * 현재 독서 위치 스냅샷, 첫/끝 줄·문단/줄 수·여백·잘림 추적 로그 및 CFI를 산출하고 relocate 이벤트를 발행합니다.
     * @param {string} [trigger='internal'] - 엔진 내부 실행 액션 식별자
     * @param {string} [source='engine'] - 외부 호출자 / 입력 장치 식별자
     * @returns {Object|null}
     * @private
     */
    _emitRelocate(trigger = 'internal', source = 'engine') {
        const loc = this.getCurrentLocation();
        if (!loc) return null;

        const clip = this.getClippingMetrics();
        const frame = this.slots.getCurrentFrame();
        const m = frame?.paginator?.metrics || this._getEffectiveLayoutOptions();
        const padT = m.paddingTop ?? this.layoutOptions.marginTop;
        const padB = m.paddingBottom ?? this.layoutOptions.marginBottom;
        const padL = m.paddingLeft ?? this.layoutOptions.marginLeft;
        const padR = m.paddingRight ?? this.layoutOptions.marginRight;
        const firstText = (loc.firstLine?.text || '').replace(/\s+/g, ' ').trim().slice(0, 22);
        const lastText = (loc.lastLine?.text || '').replace(/\s+/g, ' ').trim().slice(0, 22);

        if (clip) {
            this._log.trace({
                action: 'pageView',
                caller: `EwbEngine:${trigger}(${source})`,
                state: `${this.layoutOptions.flow} ch=${loc.spineIndex} p=${loc.page + 1}/${loc.totalPages}`,
                delta: `first="${firstText}" | last="${lastText}" | lines=${clip.visibleLineCount}(full=${clip.fullLineCount}), paragraphs=${clip.paragraphCount} | margins(T:${padT} B:${padB} L:${padL} R:${padR})`,
                result: `topCut=${clip.topCutPx}px, rawBottomCut=${clip.rawBottomCutPx}px, masked=${clip.maskedBottomPx}px, visibleBottomCut=${clip.visibleBottomCutPx}px`
            });
        }

        this.hookBus.emitSync('onRelocate', { ...loc, trigger, source }, { stopOnHandled: false });
        this._emit('relocate', { ...loc, trigger, source });
        return loc;
    }

    /** 현재 위치 상세 정보(챕터, 페이지, 진행률, CFI, 첫/끝 줄)를 반환합니다. */
    getCurrentLocation() {
        const frame = this.slots.getCurrentFrame();
        if (!frame) return null;

        const metrics = frame.getMetrics();
        const spineCount = Math.max(1, this.book?.sections?.length || 1);
        const isLastChapterEnd = frame.spineIndex >= spineCount - 1 && Boolean(metrics.atEnd);
        const chapterFraction = isLastChapterEnd
            ? 1
            : (metrics.totalPages > 0 ? (metrics.currentPage / metrics.totalPages) : 0);
        const fraction = Math.min(1, Math.max(0, (frame.spineIndex + chapterFraction) / spineCount));

        const firstLine = frame.getFirstVisibleLine({ resolveLineText: true });
        const lastLine = frame.getLastVisibleLine({ resolveLineText: true });

        let cfi = '';
        if (frame.doc && firstLine?.node) {
            try {
                const range = frame.doc.createRange();
                range.setStart(firstLine.node, firstLine.startOffset || 0);
                if (lastLine?.node) {
                    range.setEnd(lastLine.node, lastLine.endOffset ?? lastLine.startOffset ?? 0);
                } else {
                    range.collapse(true);
                }
                cfi = this.cfiCodec.fromRange(frame.spineIndex, range, frame.doc, this.book);
                range.detach();
            } catch (e) {}
        }

        const tocItem = this._findTocItemForSpine(frame.spineIndex);

        return {
            spineIndex: frame.spineIndex,
            href: frame.href,
            tocItem,
            page: metrics.currentPage,
            totalPages: metrics.totalPages,
            atStart: metrics.atStart,
            atEnd: metrics.atEnd,
            fraction,
            cfi,
            firstLine,
            lastLine
        };
    }

    /**
     * 전체 경로 일치 우선 ➔ 파일명 일치 ➔ 역방향 소유 스파인 탐색 순으로 현재 챕터의 TOC 항목을 찾습니다.
     * @private
     */
    _findTocItemForSpine(spineIndex) {
        const toc = this.book?.toc || [];
        const sections = this.book?.sections || [];
        if (toc.length === 0 || sections.length === 0) return null;

        const flatToc = [];
        const walk = (items) => {
            for (const item of items) {
                if (!item) continue;
                const cleanPath = (item.href || '').split('#')[0].replace(/^\/+/, '').toLowerCase();
                const fileName = cleanPath.split('/').pop();
                flatToc.push({ item, cleanPath, fileName });
                if (Array.isArray(item.subitems) && item.subitems.length > 0) {
                    walk(item.subitems);
                }
            }
        };
        walk(toc);

        const safeIdx = Math.min(sections.length - 1, Math.max(0, Number(spineIndex) || 0));
        for (let idx = safeIdx; idx >= 0; idx--) {
            const secPath = (sections[idx]?.href || '').split('#')[0].replace(/^\/+/, '').toLowerCase();
            if (!secPath) continue;

            const exactMatch = flatToc.find((entry) => entry.cleanPath === secPath);
            if (exactMatch) return exactMatch.item;

            const secFile = secPath.split('/').pop();
            if (secFile) {
                const fileMatch = flatToc.find((entry) => entry.fileName === secFile);
                if (fileMatch) return fileMatch.item;
            }
        }

        return null;
    }

    /**
     * 🔍 전체 책 본문 비동기 검색 제너레이터 (비-Blob 원시 HTML 로드 및 챕터 내 다중 매칭 지원)
     * @param {string} query - 검색어
     * @yields {{ spineIndex: number, cfi: string, excerpt: string }}
     */
    async *search(query) {
        const q = String(query || '').replace(/\s+/g, ' ').trim();
        if (!q || !this.book?.sections) return;
        const lowerQ = q.toLowerCase();
        const step = Math.max(1, lowerQ.length);

        for (let i = 0; i < this.book.sections.length; i++) {
            if (this._isDestroyed) return;
            const html = await this._loadResolvedChapterHtml(i, { resolved: false }).catch(() => '');
            if (!html) continue;

            const blockSpacedHtml = html.replace(/<\/(p|div|h[1-6]|li|tr|td|th|blockquote|section|article)\s*>|<br\s*\/?>/gi, '</$1> ');
            const parser = new DOMParser();
            const doc = parser.parseFromString(blockSpacedHtml, 'text/html');
            const text = (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
            if (!text) continue;

            const lowerText = text.toLowerCase();
            let searchFrom = 0;
            let countInChapter = 0;

            while (searchFrom <= lowerText.length - lowerQ.length && countInChapter < 25) {
                const idx = lowerText.indexOf(lowerQ, searchFrom);
                if (idx === -1) break;

                const start = Math.max(0, idx - 25);
                const end = Math.min(text.length, idx + q.length + 35);
                yield {
                    spineIndex: i,
                    cfi: this.cfiCodec.buildSectionCfi(i, this.book),
                    excerpt: text.slice(start, end).trim()
                };
                countInChapter++;
                searchFrom = idx + step;
            }
        }
    }

    // === 외부 커스텀용 개방 조회 & CFI 유틸 API ===
    getContainer() { return this.container; }
    getBookMeta() { return this.book?.metadata || null; }
    getToc() { return this.book?.toc || []; }
    getSections() { return this.book?.sections || []; }
    getCurrentFrame() { return this.slots.getCurrentFrame(); }
    getActiveDocument() { return this.slots.getCurrentFrame()?.doc || null; }
    getViewportMetrics() { return this.slots.getCurrentFrame()?.paginator?.metrics || this._getEffectiveLayoutOptions(); }

    /**
     * 지정 챕터에 유효 이미지/미디어가 포함되어 있는지 반환합니다.
     * - 마운트/프리로드 완료된 챕터의 DOM 감지 결과(및 세션 캐시)를 반환하며, 미확인 원거리 챕터는 null을 반환합니다.
     * @param {number} [spineIndex] - 챕터 인덱스 (생략 시 현재 활성 챕터)
     * @returns {boolean|null}
     */
    hasChapterMedia(spineIndex = this.slots.getCurrentFrame()?.spineIndex) {
        if (this._isDestroyed || spineIndex === undefined || spineIndex === null) return null;
        const targetIdx = Number(spineIndex);
        if (!Number.isFinite(targetIdx)) return null;

        const frames = this.getFrames();
        const matchedFrame = [frames.current, frames.next, frames.prev].find(
            (f) => f && !f.isDestroyed && f.spineIndex === targetIdx && f.paginator
        );
        if (matchedFrame && typeof matchedFrame.hasMedia === 'function') {
            const hasMedia = Boolean(matchedFrame.hasMedia());
            this._chapterMediaCache.set(targetIdx, hasMedia);
            return hasMedia;
        }
        return this._chapterMediaCache.has(targetIdx) ? this._chapterMediaCache.get(targetIdx) : null;
    }

    /**
     * 지정 챕터의 사전 계산된 scrolled 페이지 스냅 맵 복사본을 반환합니다.
     * - mediaSnapMap 비활성, paginated 모드, 순수 텍스트 챕터 또는 미마운트 챕터는 null을 반환합니다.
     * @param {number} [spineIndex] - 챕터 인덱스 (생략 시 현재 활성 챕터)
     * @returns {Array<{ pageIndex: number, top: number, clipHeight: number }>|null}
     */
    getScrolledSnapMap(spineIndex = this.slots.getCurrentFrame()?.spineIndex) {
        if (this._isDestroyed || spineIndex === undefined || spineIndex === null) return null;
        const targetIdx = Number(spineIndex);
        if (!Number.isFinite(targetIdx)) return null;

        const frames = this.getFrames();
        const matchedFrame = [frames.current, frames.next, frames.prev].find(
            (f) => f && !f.isDestroyed && f.spineIndex === targetIdx
        );
        return matchedFrame?.getScrolledSnapMap?.() || null;
    }

    /**
     * 현재 화면의 상·하단 경계 텍스트 잘림 실측치, 가시 줄 수, 문단 수 및 마스킹 상태를 반환합니다.
     * @returns {Object|null}
     */
    getClippingMetrics() {
        return this.slots.getCurrentFrame()?.getClippingMetrics?.() || null;
    }

    /**
     * 현재 적용 중인 레이아웃 옵션 스냅샷을 반환합니다.
     * @returns {Object}
     */
    getLayoutOptions() {
        return {
            ...this._getEffectiveLayoutOptions(),
            slotMode: this.slots.slotMode
        };
    }

    /**
     * 현재 설정된 4방향 여백을 반환합니다.
     * @returns {{ top: number, bottom: number, left: number, right: number }}
     */
    getMargins() {
        return {
            top: this.layoutOptions.marginTop,
            bottom: this.layoutOptions.marginBottom,
            left: this.layoutOptions.marginLeft,
            right: this.layoutOptions.marginRight
        };
    }

    /**
     * 현재 설정된 사용자 CSS 문자열을 반환합니다.
     * @returns {string}
     */
    getUserCss() {
        return this._userCss;
    }

    /**
     * 활성·대기 슬롯의 모든 유효 ChapterFrame을 순회합니다.
     * @param {(frame: Object, role: 'prev'|'current'|'next') => void} callback
     */
    forEachFrame(callback) {
        this.slots.forEachFrame(callback);
    }

    /**
     * 현재 슬롯(prev/current/next) 프레임 참조 스냅샷을 반환합니다.
     * @returns {{ prev: Object|null, current: Object|null, next: Object|null }}
     */
    getFrames() {
        return {
            prev: this.slots.prevFrame || null,
            current: this.slots.currentFrame || null,
            next: this.slots.nextFrame || null
        };
    }

    /**
     * DOM Range로부터 표준 EPUB CFI 문자열을 생성합니다.
     * @param {number} spineIndex
     * @param {Range} range
     * @param {Document} [doc=this.getActiveDocument()]
     * @returns {string}
     */
    encodeCfi(spineIndex, range, doc = this.getActiveDocument()) {
        return this.cfiCodec.fromRange(spineIndex, range, doc, this.book);
    }

    /**
     * EPUB CFI 문자열을 파싱합니다.
     * @param {string} cfiString
     * @returns {Object}
     */
    decodeCfi(cfiString) {
        return this.cfiCodec.parse(cfiString, this.book);
    }

    /**
     * EPUB CFI 문자열을 대상 Document의 DOM Range로 복원합니다.
     * @param {string} cfiString
     * @param {Document} [doc=this.getActiveDocument()]
     * @param {Object} [options={}]
     * @returns {Range|null}
     */
    resolveCfi(cfiString, doc = this.getActiveDocument(), options = {}) {
        const parsed = this.cfiCodec.parse(cfiString, this.book);
        return this.cfiCodec.resolveRangeInDocument(parsed, doc, options);
    }

    /**
     * 🧹 모든 슬롯, Mod, 외부 생성 프레임, Book Blob URL, Observer를 100% 정리합니다.
     */
    destroy() {
        if (this._isDestroyed) return;
        this._isDestroyed = true;
        this._isSuspended = false;
        this._openToken++;
        this._chapterMediaCache.clear();

        if (this._resizeTimer) {
            clearTimeout(this._resizeTimer);
            this._resizeTimer = null;
        }
        if (this._resizeObserver) {
            try { this._resizeObserver.disconnect(); } catch (e) {}
            this._resizeObserver = null;
        }

        const modsSnapshot = [...this._installedMods];
        this._installedMods = [];
        for (let i = modsSnapshot.length - 1; i >= 0; i--) {
            const mod = modsSnapshot[i];
            if (typeof mod.teardown === 'function') {
                try { mod.teardown(); } catch (e) {}
            }
        }

        this.hookBus.emitSync('onDestroy', { engine: this }, { stopOnHandled: false });

        for (const extFrame of Array.from(this._externalFrames)) {
            try {
                if (extFrame && !extFrame.isDestroyed) extFrame.destroy();
            } catch (e) {}
        }
        this._externalFrames.clear();

        this.slots.destroy();

        if (this._ownsBookResources && typeof this.book?.dispose === 'function') {
            try { this.book.dispose(); } catch (e) {}
        }
        this.book = null;
        this._eventListeners.clear();
        this.hookBus.clear();
        this._setState(EngineState.DESTROYED);
    }
}