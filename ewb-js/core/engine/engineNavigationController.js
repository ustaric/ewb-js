/**
 * 🎯 EWB 엔진 내비게이션, 스크롤, 현재 위치 산출 및 relocate 발행 컨트롤러
 * - 🧭 [표준 이동 API] goTo, nextPage, prevPage, nextChapter, prevChapter, goToPage, goToEnd, scrollToTarget, scrollByPixels, scrollByLines
 * - 📍 [위치 & CFI 산출] getCurrentLocation(첫/끝 가시 줄 기반 범위 CFI · TOC 매칭 · 진행률)
 * - 🔬 [4대 컨텍스트 추적] 모든 이동 시 trigger/source 및 상·하단 잘림 실측치를 엔진 로그·onRelocate·relocate 이벤트로 일관 전달
 * - 🛡️ [입력 정규화] options 객체에 null이 전달되더라도 안전하게 빈 객체로 정규화
 * 파일 경로: web/ewb-js/core/engine/engineNavigationController.js
 * @module ewb-js/core/engine/engineNavigationController
 */
import { resolveHrefTarget, findTocItemForSpine } from './engineBookNavigationHelper.js';

/**
 * 전달받은 옵션 인자가 순수 객체가 아닐 때 안전하게 빈 객체로 정규화합니다.
 * @param {unknown} options
 * @returns {Object}
 */
function ensureObjectOptions(options) {
    return (options && typeof options === 'object') ? options : {};
}

/**
 * EwbEngine용 내비게이션 및 위치 산출 컨트롤러를 생성합니다.
 * @param {Object} deps - 엔진 최소 권한 의존성 주입 객체
 * @returns {Object} 내비게이션 공개 메서드 묶음
 */
export function createEngineNavigationController({
    slots,
    cfiCodec,
    hookBus,
    log,
    getBook,
    getState,
    getStateFlags,
    getLayoutOptions,
    getEffectiveLayoutOptions,
    measureContainerSize,
    getLastObservedSize,
    setLastObservedSize,
    setState,
    emit,
    getClippingMetrics,
    isDiagnosticsEnabled,
    setLastGoToMs
}) {
    /**
     * 현재 독서 위치 상세 정보(챕터, 페이지, 진행률, CFI, 첫/끝 줄)를 산출합니다.
     * @returns {Object|null} Location 스냅샷 또는 null
     */
    function getCurrentLocation() {
        const frame = slots.getCurrentFrame();
        if (!frame) return null;

        const book = getBook();
        const metrics = frame.getMetrics();
        const spineCount = Math.max(1, book?.sections?.length || 1);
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
                cfi = cfiCodec.fromRange(frame.spineIndex, range, frame.doc, book);
                range.detach();
            } catch (e) {}
        }

        const tocItem = findTocItemForSpine(book, frame.spineIndex);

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
     * 현재 독서 위치 스냅샷, 첫/끝 줄·문단/줄 수·여백·잘림 추적 로그 및 CFI를 산출하고 relocate 이벤트를 발행합니다.
     * @param {string} [trigger='internal'] - 엔진 내부 실행 액션 식별자
     * @param {string} [source='engine'] - 외부 호출자 / 입력 장치 식별자
     * @returns {Object|null}
     */
    function emitRelocate(trigger = 'internal', source = 'engine') {
        const loc = getCurrentLocation();
        if (!loc) return null;

        const layoutOptions = getLayoutOptions();
        const clip = getClippingMetrics();
        const frame = slots.getCurrentFrame();
        const m = frame?.paginator?.metrics || getEffectiveLayoutOptions();
        const padT = m.paddingTop ?? layoutOptions.marginTop;
        const padB = m.paddingBottom ?? layoutOptions.marginBottom;
        const padL = m.paddingLeft ?? layoutOptions.marginLeft;
        const padR = m.paddingRight ?? layoutOptions.marginRight;
        const firstText = (loc.firstLine?.text || '').replace(/\s+/g, ' ').trim().slice(0, 22);
        const lastText = (loc.lastLine?.text || '').replace(/\s+/g, ' ').trim().slice(0, 22);

        if (clip) {
            log.trace({
                action: 'pageView',
                caller: `EwbEngine:${trigger}(${source})`,
                state: `${layoutOptions.flow} ch=${loc.spineIndex} p=${loc.page + 1}/${loc.totalPages}`,
                delta: `first="${firstText}" | last="${lastText}" | lines=${clip.visibleLineCount}(full=${clip.fullLineCount}), paragraphs=${clip.paragraphCount} | margins(T:${padT} B:${padB} L:${padL} R:${padR})`,
                result: `topCut=${clip.topCutPx}px, rawBottomCut=${clip.rawBottomCutPx}px, masked=${clip.maskedBottomPx}px, visibleBottomCut=${clip.visibleBottomCutPx}px`
            });
        }

        hookBus.emitSync('onRelocate', { ...loc, trigger, source }, { stopOnHandled: false });
        emit('relocate', { ...loc, trigger, source });
        return loc;
    }

    /**
     * 🎯 숫자 인덱스, EPUB CFI 문자열, href#id, 또는 { spineIndex, anchor }로 이동합니다.
     * @param {number|string|Object} target
     * @param {Object} [options={}]
     * @returns {Promise<Object|null>}
     */
    async function goTo(target, options = {}) {
        const flags = getStateFlags();
        const book = getBook();
        if (flags.isDestroyed || !book) return null;

        const opts = ensureObjectOptions(options);
        const tGoToStart = isDiagnosticsEnabled() ? performance.now() : 0;

        if (getState() === 'SUSPENDED' || flags.isSuspended) {
            setState('READY');
        }

        const behavior = opts.behavior || 'instant';
        const source = opts.source || 'api';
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
                const decoded = cfiCodec.parse(trimmed, book);
                targetSpine = Number(decoded?.spineIndex ?? 0);
                resolvedRangeOrEl = (doc) => cfiCodec.resolveRangeInDocument(decoded, doc);
            } else {
                const currentIdx = slots.getCurrentFrame()?.spineIndex ?? null;
                const matched = resolveHrefTarget(trimmed, book, currentIdx);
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

        const frame = await slots.mountChapter(targetSpine, 'start');
        const flagsAfterMount = getStateFlags();
        if (!frame || flagsAfterMount.isDestroyed || flagsAfterMount.isSuspended) return null;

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
        const currSize = measureContainerSize();
        const prevObserved = getLastObservedSize();
        if (currSize.width !== prevObserved.width || currSize.height !== prevObserved.height) {
            setLastObservedSize(currSize);
            slots.relayoutAll(getEffectiveLayoutOptions(), undefined, resolvedDomTarget);
        }

        frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        setState('ACTIVE');
        emit('load', { spineIndex: frame.spineIndex, doc: frame.doc, frame });
        const loc = emitRelocate('goTo', source);
        if (isDiagnosticsEnabled()) {
            setLastGoToMs(Number((performance.now() - tGoToStart).toFixed(1)));
        }
        return loc;
    }

    /**
     * 다음 페이지 이동
     * @param {Object} [options={}]
     * @returns {Promise<Object|null>}
     */
    async function nextPage(options = {}) {
        const frame = slots.getCurrentFrame();
        const flags = getStateFlags();
        if (!frame || flags.isDestroyed || flags.isSuspended) return null;

        const opts = ensureObjectOptions(options);
        const layoutOptions = getLayoutOptions();
        const behavior = opts.behavior || layoutOptions.transition;
        const source = opts.source || 'api';
        const res = frame.nextPage(opts);
        if (!res.moved && res.atBoundary === 'end') {
            const nextFrame = await slots.moveChapter('next', { initialPosition: 'start' });
            const flagsAfterMove = getStateFlags();
            if (!nextFrame || flagsAfterMove.isDestroyed || flagsAfterMove.isSuspended) return null;
            nextFrame.syncViewportClipMask({ enabled: true });
            emit('chapterChange', { spineIndex: nextFrame.spineIndex, direction: 'next', frame: nextFrame });
            emit('load', { spineIndex: nextFrame.spineIndex, doc: nextFrame.doc, frame: nextFrame });
        } else {
            frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        }
        return emitRelocate('nextPage', source);
    }

    /**
     * 이전 페이지 이동
     * @param {Object} [options={}]
     * @returns {Promise<Object|null>}
     */
    async function prevPage(options = {}) {
        const frame = slots.getCurrentFrame();
        const flags = getStateFlags();
        if (!frame || flags.isDestroyed || flags.isSuspended) return null;

        const opts = ensureObjectOptions(options);
        const layoutOptions = getLayoutOptions();
        const behavior = opts.behavior || layoutOptions.transition;
        const source = opts.source || 'api';
        const res = frame.prevPage(opts);
        if (!res.moved && res.atBoundary === 'start') {
            const prevFrame = await slots.moveChapter('prev', { initialPosition: 'end' });
            const flagsAfterMove = getStateFlags();
            if (!prevFrame || flagsAfterMove.isDestroyed || flagsAfterMove.isSuspended) return null;
            prevFrame.syncViewportClipMask({ enabled: true });
            emit('chapterChange', { spineIndex: prevFrame.spineIndex, direction: 'prev', frame: prevFrame });
            emit('load', { spineIndex: prevFrame.spineIndex, doc: prevFrame.doc, frame: prevFrame });
        } else {
            frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        }
        return emitRelocate('prevPage', source);
    }

    /**
     * 다음 챕터로 이동합니다.
     * @param {Object} [options={}]
     * @returns {Promise<Object|null>}
     */
    async function nextChapter(options = {}) {
        const flags = getStateFlags();
        if (flags.isDestroyed || flags.isSuspended) return null;
        const opts = ensureObjectOptions(options);
        const initialPosition = opts.position === 'end' ? 'end' : 'start';
        const source = opts.source || 'api';
        const nextFrame = await slots.moveChapter('next', { initialPosition });
        const flagsAfterMove = getStateFlags();
        if (!nextFrame || flagsAfterMove.isDestroyed || flagsAfterMove.isSuspended) return null;
        nextFrame.syncViewportClipMask({ enabled: true });
        emit('chapterChange', { spineIndex: nextFrame.spineIndex, direction: 'next', frame: nextFrame });
        emit('load', { spineIndex: nextFrame.spineIndex, doc: nextFrame.doc, frame: nextFrame });
        return emitRelocate('nextChapter', source);
    }

    /**
     * 이전 챕터로 이동합니다.
     * @param {Object} [options={}]
     * @returns {Promise<Object|null>}
     */
    async function prevChapter(options = {}) {
        const flags = getStateFlags();
        if (flags.isDestroyed || flags.isSuspended) return null;
        const opts = ensureObjectOptions(options);
        const initialPosition = opts.position === 'end' ? 'end' : 'start';
        const source = opts.source || 'api';
        const prevFrame = await slots.moveChapter('prev', { initialPosition });
        const flagsAfterMove = getStateFlags();
        if (!prevFrame || flagsAfterMove.isDestroyed || flagsAfterMove.isSuspended) return null;
        prevFrame.syncViewportClipMask({ enabled: true });
        emit('chapterChange', { spineIndex: prevFrame.spineIndex, direction: 'prev', frame: prevFrame });
        emit('load', { spineIndex: prevFrame.spineIndex, doc: prevFrame.doc, frame: prevFrame });
        return emitRelocate('prevChapter', source);
    }

    /**
     * 현재 챕터 내 특정 0-based 페이지로 이동하고 relocate를 발행합니다.
     * @param {number} pageIndex
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions]
     * @param {Object} [extraOptions={}]
     * @returns {{ moved: boolean, currentPage: number, totalPages: number }|null}
     */
    function goToPage(pageIndex, behaviorOrOptions, extraOptions = {}) {
        const frame = slots.getCurrentFrame();
        const flags = getStateFlags();
        if (!frame || flags.isDestroyed || flags.isSuspended) return null;
        const safeExtra = ensureObjectOptions(extraOptions);
        const isObj = behaviorOrOptions && typeof behaviorOrOptions === 'object';
        const requestedBehavior = isObj ? behaviorOrOptions.behavior : behaviorOrOptions;
        const source = (isObj ? behaviorOrOptions.source : safeExtra.source) || 'api';
        const effectiveBehavior = requestedBehavior || getLayoutOptions().transition;
        const res = frame.goToPage(pageIndex, effectiveBehavior);
        frame.syncViewportClipMask({ enabled: effectiveBehavior !== 'smooth' });
        if (res?.moved) emitRelocate('goToPage', source);
        return res;
    }

    /**
     * 현재 챕터의 마지막 페이지로 이동하고 relocate를 발행합니다.
     * @param {Object} [options={}]
     * @returns {{ moved: boolean, currentPage: number, totalPages: number }|null}
     */
    function goToEnd(options = {}) {
        const frame = slots.getCurrentFrame();
        const flags = getStateFlags();
        if (!frame || flags.isDestroyed || flags.isSuspended) return null;
        const opts = ensureObjectOptions(options);
        const source = opts.source || 'api';
        const res = frame.goToEnd();
        frame.syncViewportClipMask({ enabled: true });
        if (res?.moved) emitRelocate('goToEnd', source);
        return res;
    }

    /**
     * 현재 챕터 내 특정 DOM Range 또는 Element 위치로 이동하고 relocate를 발행합니다.
     * @param {Range|Element} target
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions='instant']
     * @param {Object} [extraOptions={}]
     * @returns {{ success: boolean, currentPage: number, totalPages: number }|null}
     */
    function scrollToTarget(target, behaviorOrOptions = 'instant', extraOptions = {}) {
        const frame = slots.getCurrentFrame();
        const flags = getStateFlags();
        if (!frame || flags.isDestroyed || flags.isSuspended) return null;
        const safeExtra = ensureObjectOptions(extraOptions);
        const isObj = behaviorOrOptions && typeof behaviorOrOptions === 'object';
        const behavior = isObj ? (behaviorOrOptions.behavior || 'instant') : (behaviorOrOptions || 'instant');
        const source = (isObj ? behaviorOrOptions.source : safeExtra.source) || 'api';
        const res = frame.scrollToTarget(target, behavior);
        frame.syncViewportClipMask({ enabled: behavior !== 'smooth' });
        if (res?.success) emitRelocate('scrollToTarget', source);
        return res;
    }

    /**
     * 픽셀 단위 연속 스크롤
     * @param {number} deltaPx
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions='instant']
     * @param {Object} [extraOptions={}]
     * @returns {{ moved: boolean, atBoundary: 'start'|'end'|null }}
     */
    function scrollByPixels(deltaPx, behaviorOrOptions = 'instant', extraOptions = {}) {
        const frame = slots.getCurrentFrame();
        const flags = getStateFlags();
        if (!frame || flags.isDestroyed || flags.isSuspended) return { moved: false, atBoundary: null };
        const safeExtra = ensureObjectOptions(extraOptions);
        const isObj = behaviorOrOptions && typeof behaviorOrOptions === 'object';
        const behavior = isObj ? (behaviorOrOptions.behavior || 'instant') : (behaviorOrOptions || 'instant');
        const source = (isObj ? behaviorOrOptions.source : safeExtra.source) || 'api';
        const silentRelocate = Boolean(isObj ? behaviorOrOptions.silentRelocate : safeExtra.silentRelocate);
        const res = frame.scrollByPixels(deltaPx, behavior);
        frame.syncViewportClipMask({ enabled: false });
        if (res.moved && !silentRelocate) emitRelocate('scrollByPixels', source);
        return res;
    }

    /**
     * 글자 줄 수 단위 스크롤
     * @param {number} [lineCount=1]
     * @param {'instant'|'smooth'|Object} [behaviorOrOptions='instant']
     * @param {Object} [extraOptions={}]
     * @returns {{ moved: boolean, atBoundary: 'start'|'end'|null }}
     */
    function scrollByLines(lineCount = 1, behaviorOrOptions = 'instant', extraOptions = {}) {
        const frame = slots.getCurrentFrame();
        const lineH = frame?.paginator?.metrics?.exactLineHeightPx || 24;
        return scrollByPixels(Number(lineCount) * lineH, behaviorOrOptions, extraOptions);
    }

    return {
        getCurrentLocation,
        emitRelocate,
        goTo,
        nextPage,
        prevPage,
        nextChapter,
        prevChapter,
        goToPage,
        goToEnd,
        scrollToTarget,
        scrollByPixels,
        scrollByLines
    };
}