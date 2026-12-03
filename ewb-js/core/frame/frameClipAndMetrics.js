/**
 * 🔬 ChapterFrame 하단 클리핑 마스킹 및 텍스트 잘림·문단 계측 순수 연산 컴포넌트
 * - 🖼️ [scrolled 스냅 맵 O(1) / 폴백 보정] 최하단 5줄 이내 교차 줄 및 이미지 상단 화면 하단 걸침 줄 clip-path 제어
 * - 📏 [정밀 잘림 계측] effectiveBottom 기준 visibleBottomCutPx, 가시 줄 수, 문단 수 산출
 * 파일 경로: web/ewb-js/core/frame/frameClipAndMetrics.js
 * @module ewb-js/core/frame/frameClipAndMetrics
 */
import { resolveNonCrossingCutY } from '../../layout/ViewportSnap.js';

const MAX_BOTTOM_MASK_LINES = 5;

/**
 * 지정 Y좌표(limitY) 위쪽 뷰포트 영역에 실제 렌더링된 미디어가 있는지 확인합니다.
 * @param {Document|null} doc - 대상 iframe Document
 * @param {number} limitY - 하단 걸침 텍스트 시작 Y (px)
 * @returns {boolean} 유효 미디어 존재 여부
 */
export function hasVisibleMediaAbove(doc, limitY) {
    if (!doc?.body || limitY <= 1) return false;
    const mediaList = doc.body.querySelectorAll('img, svg, video, canvas, iframe, object, embed');
    for (const el of mediaList) {
        if (el.closest?.('[data-ewb-end-spacer="true"], [data-ewb-img-lead-spacer="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 1 && r.height > 1 && r.bottom > 1 && r.top < limitY - 1) {
            return true;
        }
    }
    return false;
}

/**
 * scrolled 모드 페이지 정지 시 하단 경계에 반쯤 걸친 줄을 시각적으로 가리고 적용된 마스킹 높이(px)를 반환합니다.
 * @param {Object} params
 * @param {HTMLIFrameElement|null} params.iframe - 대상 iframe 엘리먼트
 * @param {Document|null} params.doc - 대상 iframe Document
 * @param {Object|null} params.paginator - PaginatorLayout 인스턴스
 * @param {boolean} params.isDestroyed - 프레임 파괴 여부
 * @param {(options?: Object) => Array<Object>} params.getVisibleLines - 가시 텍스트 라인 조회 함수
 * @param {boolean} [params.enabled=true] - 마스킹 활성 여부
 * @returns {number} 적용된 하단 마스킹 높이(px)
 */
export function computeAndApplyViewportClipMask({
    iframe,
    doc,
    paginator,
    isDestroyed,
    getVisibleLines,
    enabled = true
}) {
    if (!iframe || isDestroyed) {
        return 0;
    }

    if (!enabled || paginator?.flow !== 'scrolled' || !doc || !paginator?.metrics) {
        iframe.style.clipPath = 'none';
        return 0;
    }

    const pageH = paginator.metrics.pageHeight;
    const lineH = Math.max(12, Number(paginator.metrics.exactLineHeightPx || 24));
    const minAllowedCutY = Math.max(lineH, pageH - (lineH * MAX_BOTTOM_MASK_LINES));

    const matchedSnap = paginator.getMatchedSnapPage?.();
    if (matchedSnap?.page) {
        const clipBottomPx = Math.max(0, Math.min(pageH - 12, Math.ceil(pageH - matchedSnap.page.clipHeight)));
        iframe.style.clipPath = clipBottomPx > 0
            ? `inset(0px 0px ${clipBottomPx}px 0px)`
            : 'none';
        return clipBottomPx;
    }

    const lines = getVisibleLines({ resolveLineText: false });
    const bottomClipped = lines.filter((l) => l.bottomCutPx > 0.5 && l.top > 0);
    const fullyVisible = lines.filter((l) => l.isFullyVisible);

    if (bottomClipped.length === 0) {
        iframe.style.clipPath = 'none';
        return 0;
    }

    const firstBottomClipped = bottomClipped[0];

    if (fullyVisible.length === 0) {
        const hasMediaAbove = Boolean(
            paginator.hasMedia?.() &&
            firstBottomClipped.top >= 12 &&
            hasVisibleMediaAbove(doc, firstBottomClipped.top)
        );
        if (!hasMediaAbove) {
            iframe.style.clipPath = 'none';
            return 0;
        }
        const resolvedCutY = resolveNonCrossingCutY(
            lines,
            firstBottomClipped.top,
            minAllowedCutY,
            (l) => l.top,
            (l) => l.bottom
        );
        const safeCutY = Math.max(0, resolvedCutY - 0.5);
        const clipBottomPx = Math.max(0, Math.min(pageH - 12, Math.ceil(pageH - safeCutY)));
        iframe.style.clipPath = clipBottomPx > 0
            ? `inset(0px 0px ${clipBottomPx}px 0px)`
            : 'none';
        return clipBottomPx;
    }

    const lastFullLine = fullyVisible[fullyVisible.length - 1];
    const rawCutY = Math.max(0, Math.min(firstBottomClipped.top, lastFullLine.bottom + 1));
    const resolvedCutY = resolveNonCrossingCutY(
        lines,
        rawCutY,
        minAllowedCutY,
        (l) => l.top,
        (l) => l.bottom
    );

    let prevBottom = 0;
    for (const l of lines) {
        if (l.top < resolvedCutY - 0.1 && l.bottom <= resolvedCutY + 0.5 && l.bottom > prevBottom) {
            prevBottom = l.bottom;
        }
    }

    const idealMaskBottom = Math.ceil(pageH - Math.max(0, resolvedCutY - 0.2));
    const maxSafeMask = prevBottom > 0 ? Math.max(0, Math.floor(pageH - prevBottom)) : idealMaskBottom;
    const clipBottomPx = Math.max(0, Math.min(pageH - 12, Math.min(idealMaskBottom, maxSafeMask)));

    iframe.style.clipPath = clipBottomPx > 0
        ? `inset(0px 0px ${clipBottomPx}px 0px)`
        : 'none';
    return clipBottomPx;
}

/**
 * 현재 프레임의 상·하단 경계 텍스트 잘림 실측치, 가시 줄 수, 문단 수 및 마스킹 적용 상태를 계산합니다.
 * @param {Object} params
 * @param {Document|null} params.doc - 대상 iframe Document
 * @param {Object|null} params.paginator - PaginatorLayout 인스턴스
 * @param {boolean} params.isDestroyed - 프레임 파괴 여부
 * @param {number} params.maskedBottomPx - 현재 적용된 하단 마스킹 높이(px)
 * @param {(options?: Object) => Array<Object>} params.getVisibleLines - 가시 텍스트 라인 조회 함수
 * @returns {Object} ClippingMetrics 객체
 */
export function computeClippingMetrics({
    doc,
    paginator,
    isDestroyed,
    maskedBottomPx,
    getVisibleLines
}) {
    if (isDestroyed || !doc || !paginator?.metrics) {
        return {
            topCutPx: 0,
            rawBottomCutPx: 0,
            maskedBottomPx: 0,
            visibleBottomCutPx: 0,
            topClippedCount: 0,
            bottomClippedCount: 0,
            visibleLineCount: 0,
            fullLineCount: 0,
            paragraphCount: 0,
            topClippedText: '',
            bottomClippedText: '',
            pageHeight: 0
        };
    }

    const m = paginator.metrics;
    const lines = getVisibleLines({ resolveLineText: false });
    const fullyVisible = lines.filter((l) => l.isFullyVisible);
    const topClipped = lines.filter((l) => l.topCutPx > 0.5);
    const bottomClipped = lines.filter((l) => l.bottomCutPx > 0.5);

    const blockSet = new Set();
    for (const l of lines) {
        const parent = l.node?.parentElement;
        if (!parent) continue;
        const blockEl = parent.closest?.('p, div, h1, h2, h3, h4, h5, h6, li, dt, dd, blockquote, pre, section, article') || parent;
        blockSet.add(blockEl);
    }

    const topCutPx = topClipped.length > 0
        ? Number(Math.max(...topClipped.map((l) => l.topCutPx)).toFixed(3))
        : 0;
    const rawBottomCutPx = bottomClipped.length > 0
        ? Number(Math.max(...bottomClipped.map((l) => l.bottomCutPx)).toFixed(3))
        : 0;

    const safeMaskedBottom = maskedBottomPx || 0;
    const effectiveBottom = m.pageHeight - safeMaskedBottom;
    const visibleBottomCutPx = lines.reduce((maxCut, l) => {
        if (l.top < effectiveBottom - 0.1 && l.bottom > effectiveBottom + 0.5) {
            return Math.max(maxCut, Number((l.bottom - effectiveBottom).toFixed(3)));
        }
        return maxCut;
    }, 0);

    return {
        topCutPx,
        rawBottomCutPx,
        maskedBottomPx: safeMaskedBottom,
        visibleBottomCutPx: Number(visibleBottomCutPx.toFixed(3)),
        topClippedCount: topClipped.length,
        bottomClippedCount: bottomClipped.length,
        visibleLineCount: lines.length,
        fullLineCount: fullyVisible.length,
        paragraphCount: blockSet.size,
        topClippedText: topClipped[0]?.text?.slice(0, 24) || '',
        bottomClippedText: bottomClipped[bottomClipped.length - 1]?.text?.slice(0, 24) || '',
        pageHeight: m.pageHeight
    };
}