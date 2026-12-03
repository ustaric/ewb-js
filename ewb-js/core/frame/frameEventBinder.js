/**
 * 🔗 ChapterFrame 내부 문서 이벤트(내부 앵커 클릭 · 네이티브 스크롤 정착) 바인딩 컴포넌트
 * - 🔗 [내부 앵커 중계] <a href>/<area href> 클릭 시 HookBus('onLinkClick') 발행
 * - 📱 [네이티브 스크롤 중계] scrolled 모드 스크롤 중 마스킹 O(1) 해제 및 정착(140ms) 후 1회 onNativeScrollEnd 발행
 * - ⏱️ [타이머 물리적 결속] nativeScrollSettleTimer 생성과 취소를 단일 컨트롤러에 결속
 * 파일 경로: web/ewb-js/core/frame/frameEventBinder.js
 * @module ewb-js/core/frame/frameEventBinder
 */

const NATIVE_SCROLL_SETTLE_MS = 140;

/**
 * 문서 내 <a href> / <area href> 클릭을 감지해 HookBus('onLinkClick')로 중계합니다.
 * @param {Object} params
 * @param {Document|null} params.doc - 대상 iframe Document
 * @param {number} params.spineIndex - 챕터 인덱스
 * @param {string} params.href - 챕터 원본 href 경로
 * @param {Object|null} params.hookBus - HookBus 인스턴스
 * @param {Object} params.frame - 소유 ChapterFrame 인스턴스
 * @param {AbortSignal} params.signal - 프레임 AbortSignal
 * @returns {void}
 */
export function bindFrameLinkClickListener({ doc, spineIndex, href, hookBus, frame, signal }) {
    if (!doc || !hookBus || typeof hookBus.emitSync !== 'function') return;
    doc.addEventListener('click', (event) => {
        const targetEl = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
        const anchor = targetEl?.closest?.('a[href], area[href]');
        if (!anchor) return;

        const rawHref = anchor.getAttribute('href') || '';
        const trimmedHref = rawHref.trim();
        if (!trimmedHref) return;

        const isExternal = /^(?:https?:|mailto:|tel:|sms:|ftp:|\/\/)/i.test(trimmedHref);
        const res = hookBus.emitSync('onLinkClick', {
            spineIndex,
            chapterHref: href,
            href: rawHref,
            anchor,
            isExternal,
            event,
            doc,
            frame
        }, { stopOnHandled: true });

        if (res?.handled && !event.defaultPrevented) {
            event.preventDefault();
        }
    }, { signal });
}

/**
 * scrolled 모드 네이티브 스크롤 정착 감시 및 프로그래매틱 스크롤 억제 타이머 컨트롤러를 생성합니다.
 * @param {Object} deps
 * @returns {{
 *   bind: (doc: Document, signal: AbortSignal) => void,
 *   markProgrammaticScroll: (durationMs?: number) => void,
 *   clearSettleTimer: () => void,
 *   hasTimer: () => boolean
 * }}
 */
export function createNativeScrollController({
    spineIndex,
    frame,
    isBaseline,
    isDestroyed,
    isActive,
    getFlow,
    getMetrics,
    onClearClipMaskFast,
    hookBus,
    logger
}) {
    let suppressNativeScrollUntil = 0;
    let nativeScrollSettleTimer = null;

    /**
     * 대기 중인 네이티브 스크롤 정착 타이머를 취소합니다.
     * @returns {void}
     */
    function clearSettleTimer() {
        if (nativeScrollSettleTimer) {
            clearTimeout(nativeScrollSettleTimer);
            nativeScrollSettleTimer = null;
        }
    }

    /**
     * 프로그래매틱 scrollTo 호출 직후 발생하는 브라우저 비동기 scroll 이벤트를 억제해 중복 relocate를 방지합니다.
     * @param {number} [durationMs=120] - 억제 유지 시간(ms)
     * @returns {void}
     */
    function markProgrammaticScroll(durationMs = 120) {
        const until = Date.now() + Math.max(0, Number(durationMs) || 0);
        if (until > suppressNativeScrollUntil) {
            suppressNativeScrollUntil = until;
        }
        clearSettleTimer();
    }

    /**
     * iframe Document에 passive scroll 리스너를 바인딩합니다.
     * @param {Document|null} doc - 대상 iframe Document
     * @param {AbortSignal} signal - 프레임 AbortSignal
     * @returns {void}
     */
    function bind(doc, signal) {
        if (!doc) return;
        doc.addEventListener('scroll', () => {
            if (isDestroyed() || isBaseline || !isActive()) return;
            if (getFlow() !== 'scrolled') return;
            if (Date.now() < suppressNativeScrollUntil) return;

            onClearClipMaskFast();

            clearSettleTimer();
            nativeScrollSettleTimer = setTimeout(() => {
                nativeScrollSettleTimer = null;
                if (isDestroyed() || isBaseline || !isActive()) return;
                if (getFlow() !== 'scrolled') return;
                if (Date.now() < suppressNativeScrollUntil) return;

                const stats = getMetrics();
                logger?.trace?.({
                    scope: 'ChapterFrame',
                    action: 'nativeScrollEnd',
                    caller: 'ChapterFrame:_bindNativeScrollListener',
                    state: getFlow(),
                    delta: `spine=${spineIndex}, scrollPos=${stats.scrollPos.toFixed(1)}px, page=${stats.currentPage + 1}/${stats.totalPages}`,
                    result: 'emit onNativeScrollEnd'
                });

                if (hookBus && typeof hookBus.emitSync === 'function') {
                    hookBus.emitSync('onNativeScrollEnd', {
                        spineIndex,
                        frame
                    }, { stopOnHandled: false });
                }
            }, NATIVE_SCROLL_SETTLE_MS);
        }, { capture: true, passive: true, signal });
    }

    return {
        bind,
        markProgrammaticScroll,
        clearSettleTimer,
        hasTimer: () => Boolean(nativeScrollSettleTimer)
    };
}