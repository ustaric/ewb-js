/**
 * 📐 뷰포트 짝수 조판 계산 및 DOM Range 기반 텍스트 라인 스냅 엔진 (ViewportSnap)
 * - 📏 [짝수 베이스라인 연산] 가용 높이 ÷ 짝수 줄높이 = 반쪽 잘림 없는 정밀 컬럼 높이 확정
 * - 🔬 [실제 렌더링 라인 수집] TreeWalker + Range.getClientRects()로 화면 내 모든 줄 및 경계 걸침 계측
 * - 📰 [2단 컬럼 우선 정렬] 다단(2col) 모드에서 왼쪽 컬럼 전체 후 오른쪽 컬럼 순서로 정렬해 firstLine 역전 차단
 * - 🖼️ [이미지·표 교차 스냅 맵] scrolled 모드에서 이미지 2페이지 걸침은 허용하되, 표 등 반 줄 어긋난 행은 최하단 5줄 이내에서 함께 마스킹해 상·하단 글자 잘림 차단
 * - 🎯 [노드/오프셋 동시 반환] 첫 줄·마지막 줄의 (node, startOffset, endOffset)을 함께 반환해 CFI/TTS 1회 패스 연동
 * - 🛡️ [물리 2단 가드 & 서로게이트 보호] 2단 최소폭 미달 시 1단 일치 보정 및 UTF-16 서로게이트 페어 절단 방어
 * - 🌐 [독립 순수 모듈] 외부 앱 상태나 라이브러리 의존성 없이 순수 DOM/Math 표준으로만 동작
 * 파일 경로: web/ewb-js/layout/ViewportSnap.js
 * @module ewb-js/layout/ViewportSnap
 */

const END_SPACER_SELECTOR = '[data-ewb-end-spacer="true"], [data-ewb-img-lead-spacer="true"]';
const MAX_BOTTOM_MASK_LINES = 5;
const MAX_CROSS_LINE_ADJUST_STEPS = 16;

/**
 * 폰트 크기(px)와 줄간격 배수로 짝수 정수화된 정확한 1줄 높이(px)를 산출합니다.
 * @param {number|string} fontSize - 본문 글자 크기 (px)
 * @param {number|string} lineHeight - 본문 줄간격 배수 (예: 1.4)
 * @returns {number} 짝수 정수화된 1줄 높이 (최소 12px)
 */
export function calculateExactLineHeight(fontSize = 16, lineHeight = 1.4) {
    const safeFont = Math.max(8, Number(fontSize) || 16);
    const safeRatio = Math.max(1.0, Number(lineHeight) || 1.4);
    const raw = Math.round(safeFont * safeRatio);
    const even = Math.floor(raw / 2) * 2;
    return Math.max(12, even);
}

/**
 * 뷰포트 가용 영역과 사용자 설정을 기반으로 다단 조판 규격 및 여백 메트릭스를 산출합니다.
 * @param {Object} params
 * @param {number} params.usableWidth - 가용 뷰포트 너비 (px)
 * @param {number} params.usableHeight - 가용 뷰포트 높이 (px)
 * @param {number|string} [params.fontSize=16] - 글자 크기 (px)
 * @param {number|string} [params.lineHeight=1.4] - 줄간격 배수
 * @param {number|string} [params.marginTop=40] - 상단 여백 (px)
 * @param {number|string} [params.marginBottom=40] - 하단 여백 (px)
 * @param {number|string} [params.marginLeft=48] - 좌측 여백 (px)
 * @param {number|string} [params.marginRight=48] - 우측 여백 (px)
 * @param {'paginated'|'scrolled'} [params.flow='paginated'] - 보기 모드
 * @param {'auto'|'single'|'double'} [params.pageSpread='auto'] - 가로 다단 열 설정
 * @param {number} [params.columnGap=40] - 컬럼 간 안전 여백 (px)
 * @returns {{
 *   usableWidth: number,
 *   usableHeight: number,
 *   exactLineHeightPx: number,
 *   paddingTop: number,
 *   paddingBottom: number,
 *   paddingLeft: number,
 *   paddingRight: number,
 *   safetyBuffer: number,
 *   contentAvailableHeight: number,
 *   fullLineCount: number,
 *   pageHeight: number,
 *   contentWidth: number,
 *   columnCount: 1|2,
 *   columnGap: number,
 *   columnWidth: number,
 *   isPortrait: boolean,
 *   isNarrowMobile: boolean
 * }}
 */
export function calculateLayoutMetrics({
    usableWidth,
    usableHeight,
    fontSize = 16,
    lineHeight = 1.4,
    marginTop = 40,
    marginBottom = 40,
    marginLeft = 48,
    marginRight = 48,
    flow = 'paginated',
    pageSpread = 'auto',
    columnGap = 40
} = {}) {
    const safeW = Math.max(200, Math.floor((Number(usableWidth) || 360) / 2) * 2);
    const safeH = Math.max(200, Math.floor((Number(usableHeight) || 640) / 2) * 2);

    const exactLineHeightPx = calculateExactLineHeight(fontSize, lineHeight);

    const paddingTop = Math.max(0, Math.floor((Number(marginTop ?? 40)) / 2) * 2);
    const reqBottom = Math.max(0, Math.floor((Number(marginBottom ?? 40)) / 2) * 2);
    const paddingLeft = Math.max(0, Math.floor((Number(marginLeft ?? 48)) / 2) * 2);
    const paddingRight = Math.max(0, Math.floor((Number(marginRight ?? 48)) / 2) * 2);

    const isPortrait = safeH > safeW;
    const isNarrowMobile = safeW < 600;
    const isPaginated = flow === 'paginated';

    // 요청된 하단 여백이 충분(>=12px)할 때는 중복 버퍼를 빼지 않아 상하 여백 대칭을 유지합니다.
    const safetyBuffer = isPaginated
        ? (reqBottom >= 12 ? 0 : 4)
        : (reqBottom >= 12 ? 0 : (isNarrowMobile ? 8 : 12));

    const contentAvailableHeight = Math.max(
        exactLineHeightPx * 2,
        safeH - (paddingTop + reqBottom) - safetyBuffer
    );

    const fullLineCount = Math.max(2, Math.floor(contentAvailableHeight / exactLineHeightPx));
    const pageHeight = fullLineCount * exactLineHeightPx;
    const paddingBottom = Math.max(0, safeH - paddingTop - pageHeight);

    const contentWidth = Math.max(
        180,
        Math.floor((safeW - paddingLeft - paddingRight) / 2) * 2
    );

    const effectiveGap = isPaginated
        ? Math.max(20, Math.floor(Number(columnGap || 40) / 2) * 2)
        : 0;

    // CSS multi-column에서 최소 컬럼 폭(120px) 2개가 gap과 함께 들어갈 수 없으면 브라우저가 1단으로 강등하므로 사전에 일치시킴
    const minTwoColumnContentWidth = 240 + effectiveGap;

    let columnCount = 1;
    if (isPaginated && !isPortrait && contentWidth >= minTwoColumnContentWidth) {
        if (pageSpread === 'single') {
            columnCount = 1;
        } else if (pageSpread === 'double') {
            columnCount = safeW >= 320 ? 2 : 1;
        } else {
            columnCount = !isNarrowMobile ? 2 : 1;
        }
    }

    const columnWidth = columnCount === 2
        ? Math.max(120, Math.floor((contentWidth - effectiveGap) / 2))
        : contentWidth;

    return {
        usableWidth: safeW,
        usableHeight: safeH,
        exactLineHeightPx,
        paddingTop,
        paddingBottom,
        paddingLeft,
        paddingRight,
        safetyBuffer,
        contentAvailableHeight,
        fullLineCount,
        pageHeight,
        contentWidth,
        columnCount,
        columnGap: effectiveGap,
        columnWidth,
        isPortrait,
        isNarrowMobile
    };
}

/**
 * UTF-16 서로게이트 페어 경계(이모지/확장 한자)가 절단되지 않도록 문자 오프셋을 보정합니다.
 * @param {string} raw
 * @param {number} startOffset
 * @param {number} endOffset
 * @returns {{ startOffset: number, endOffset: number }}
 */
function alignSurrogateBoundary(raw, startOffset, endOffset) {
    const len = raw.length;
    let safeStart = Math.max(0, Math.min(len, startOffset));
    let safeEnd = Math.max(safeStart, Math.min(len, endOffset));

    if (safeStart > 0 && safeStart < len) {
        const prev = raw.charCodeAt(safeStart - 1);
        const curr = raw.charCodeAt(safeStart);
        if (prev >= 0xD800 && prev <= 0xDBFF && curr >= 0xDC00 && curr <= 0xDFFF) {
            safeStart--;
        }
    }
    if (safeEnd > safeStart && safeEnd < len) {
        const prev = raw.charCodeAt(safeEnd - 1);
        const curr = raw.charCodeAt(safeEnd);
        if (prev >= 0xD800 && prev <= 0xDBFF && curr >= 0xDC00 && curr <= 0xDFFF) {
            safeEnd++;
        }
    }
    return { startOffset: safeStart, endOffset: safeEnd };
}

/**
 * 줄바꿈된 단일 TextNode에서 특정 시각적 줄(rect 인덱스)에 해당하는 문자 오프셋 범위를 이진 탐색으로 찾습니다.
 * @param {Document} doc - iframe 내부 Document
 * @param {Text} textNode - 대상 텍스트 노드
 * @param {number} targetRectIndex - 비영(non-zero) clientRect 목록 기준 0-based 인덱스
 * @param {number} totalRects - 비영(non-zero) clientRect 전체 개수
 * @returns {{ startOffset: number, endOffset: number, text: string }}
 */
function resolveLineSliceOffsets(doc, textNode, targetRectIndex, totalRects) {
    const raw = textNode?.nodeValue || '';
    const len = raw.length;
    if (!raw || totalRects <= 1) {
        return { startOffset: 0, endOffset: len, text: raw.trim().slice(0, 80) };
    }

    const probeRange = doc.createRange();
    try {
        const countNonZeroRectsUpTo = (endOffset) => {
            probeRange.setStart(textNode, 0);
            probeRange.setEnd(textNode, endOffset);
            let count = 0;
            for (const r of probeRange.getClientRects()) {
                if (r.width > 0 && r.height > 0) count++;
            }
            return count;
        };

        let startOffset = 0;
        if (targetRectIndex > 0) {
            let lo = 0;
            let hi = len;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (countNonZeroRectsUpTo(mid) >= targetRectIndex + 1) hi = mid;
                else lo = mid + 1;
            }
            startOffset = Math.max(0, lo - 1);
        }

        let endOffset = len;
        if (targetRectIndex + 1 < totalRects) {
            let lo = startOffset;
            let hi = len;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (countNonZeroRectsUpTo(mid) >= targetRectIndex + 2) hi = mid;
                else lo = mid + 1;
            }
            endOffset = Math.max(startOffset, lo - 1);
        }

        const aligned = alignSurrogateBoundary(raw, startOffset, endOffset);
        const text = raw.slice(aligned.startOffset, aligned.endOffset).trim() || raw.trim();
        return { startOffset: aligned.startOffset, endOffset: aligned.endOffset, text: text.slice(0, 80) };
    } catch (e) {
        return { startOffset: 0, endOffset: len, text: raw.trim().slice(0, 80) };
    } finally {
        probeRange.detach();
    }
}

/**
 * 🔬 현재 보이는 iframe 뷰포트 범위 내의 텍스트 라인과 노드/오프셋 좌표를 정밀 수집합니다.
 * @param {Document} doc - iframe 내부 Document
 * @param {Object} [options={}]
 * @param {number} [options.viewportTop=0] - iframe 내부 기준 가시 영역 상단 Y (px)
 * @param {number} [options.viewportBottom] - iframe 내부 기준 가시 영역 하단 Y (px, 기본: innerHeight)
 * @param {number} [options.viewportLeft=-2] - iframe 내부 기준 가시 영역 좌측 X (px)
 * @param {number} [options.viewportRight] - iframe 내부 기준 가시 영역 우측 X (px, 기본: clientWidth)
 * @param {number} [options.columnCount=1] - 현재 조판 컬럼 수 (2단 시 컬럼 우선 정렬에 사용)
 * @param {number} [options.columnWidth=0] - 단일 컬럼 너비 (px)
 * @param {number} [options.columnGap=0] - 컬럼 간격 (px)
 * @param {boolean} [options.resolveLineText=true] - 줄바꿈 문단에서 정확한 줄 문자열/오프셋 분리 여부
 * @returns {Array<{
 *   node: Text,
 *   startOffset: number,
 *   endOffset: number,
 *   text: string,
 *   tagName: string,
 *   top: number,
 *   bottom: number,
 *   left: number,
 *   right: number,
 *   height: number,
 *   topCutPx: number,
 *   bottomCutPx: number,
 *   isFullyVisible: boolean
 * }>}
 */
export function collectVisibleTextLines(doc, options = {}) {
    if (!doc || !doc.body) return [];

    const win = doc.defaultView;
    const viewTop = Number(options.viewportTop ?? 0);
    const viewBottom = Number(options.viewportBottom ?? (win?.innerHeight || doc.documentElement?.clientHeight || 800));
    const viewLeft = Number(options.viewportLeft ?? -2);
    const viewRight = Number(options.viewportRight ?? (win?.innerWidth || doc.documentElement?.clientWidth || 360));
    const resolveLineText = options.resolveLineText !== false;

    const columnCount = Number(options.columnCount || 1);
    const columnWidth = Number(options.columnWidth || 0);
    const columnGap = Number(options.columnGap || 0);
    const useColumnOrder = columnCount >= 2 && columnWidth > 0;
    const colStride = Math.max(1, columnWidth + columnGap);

    const getColumnIndex = (line) => {
        if (!useColumnOrder) return 0;
        const shiftedLeft = Math.max(0, line.left + (columnGap * 0.5));
        return Math.min(columnCount - 1, Math.floor(shiftedLeft / colStride));
    };

    const nodeFilter = win?.NodeFilter || NodeFilter;
    const walker = doc.createTreeWalker(doc.body, nodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
            const parent = n.parentElement;
            if (!parent) return nodeFilter.FILTER_REJECT;
            const tag = parent.tagName.toLowerCase();
            if (tag === 'script' || tag === 'style' || tag === 'noscript') {
                return nodeFilter.FILTER_REJECT;
            }
            return n.nodeValue && n.nodeValue.trim().length > 0
                ? nodeFilter.FILTER_ACCEPT
                : nodeFilter.FILTER_SKIP;
        }
    });

    const lines = [];
    let textNode;

    while ((textNode = walker.nextNode())) {
        const parentEl = textNode.parentElement;
        if (parentEl) {
            const pRect = parentEl.getBoundingClientRect();
            // display: contents 등 박스 크기가 0×0인 래퍼 요소는 조기 스킵하지 않고 Text Range 기준으로 판정
            if (pRect.width > 0 || pRect.height > 0) {
                if (pRect.bottom < viewTop - 60 || pRect.top > viewBottom + 60) {
                    continue;
                }
                if (pRect.right < viewLeft - 60 || pRect.left > viewRight + 60) {
                    continue;
                }
            }
        }

        const range = doc.createRange();
        try {
            range.selectNodeContents(textNode);
            const nonZeroRects = [];
            for (const r of range.getClientRects()) {
                if (r.width > 0 && r.height > 0) {
                    nonZeroRects.push(r);
                }
            }

            const totalRects = nonZeroRects.length;
            for (let idx = 0; idx < totalRects; idx++) {
                const r = nonZeroRects[idx];
                if (r.left < viewLeft || r.left >= viewRight) continue;
                if (r.bottom <= viewTop || r.top >= viewBottom) continue;

                const topCutPx = Math.max(0, Number((viewTop - r.top).toFixed(3)));
                const bottomCutPx = Math.max(0, Number((r.bottom - viewBottom).toFixed(3)));

                const slice = (resolveLineText && totalRects > 1)
                    ? resolveLineSliceOffsets(doc, textNode, idx, totalRects)
                    : {
                        startOffset: 0,
                        endOffset: textNode.nodeValue.length,
                        text: textNode.nodeValue.trim().slice(0, 80)
                    };

                lines.push({
                    node: textNode,
                    startOffset: slice.startOffset,
                    endOffset: slice.endOffset,
                    text: slice.text,
                    tagName: parentEl?.tagName || 'TEXT',
                    top: Number(r.top.toFixed(3)),
                    bottom: Number(r.bottom.toFixed(3)),
                    left: Number(r.left.toFixed(3)),
                    right: Number(r.right.toFixed(3)),
                    height: Number(r.height.toFixed(3)),
                    topCutPx,
                    bottomCutPx,
                    isFullyVisible: topCutPx <= 0.5 && bottomCutPx <= 0.5
                });
            }
        } finally {
            range.detach();
        }
    }

    lines.sort((a, b) => {
        if (useColumnOrder) {
            const colDiff = getColumnIndex(a) - getColumnIndex(b);
            if (colDiff !== 0) return colDiff;
        }
        return (a.top - b.top) || (a.left - b.left);
    });
    return lines;
}

/**
 * 현재 뷰포트 내 첫 번째 가시 라인(온전한 줄 우선)을 반환합니다.
 * @param {Document} doc
 * @param {Object} [options={}]
 * @returns {Object|null}
 */
export function getFirstVisibleLine(doc, options = {}) {
    const lines = collectVisibleTextLines(doc, options);
    if (lines.length === 0) return null;
    return lines.find((l) => l.isFullyVisible) || lines[0];
}

/**
 * 현재 뷰포트 내 마지막 가시 라인(온전한 줄 우선)을 반환합니다.
 * @param {Document} doc
 * @param {Object} [options={}]
 * @returns {Object|null}
 */
export function getLastVisibleLine(doc, options = {}) {
    const lines = collectVisibleTextLines(doc, options);
    if (lines.length === 0) return null;
    const fully = lines.filter((l) => l.isFullyVisible);
    return fully.length > 0 ? fully[fully.length - 1] : lines[lines.length - 1];
}

/**
 * 하단 절단선(cutY)을 위아래로 관통하는 반 줄 어긋난 줄(표 셀 등)이 존재할 경우,
 * 최하단 5줄(minAllowedCutY) 범위 안에서 관통되는 줄이 없을 때까지 절단 경계를 위쪽 줄 top으로 확장합니다.
 * - 무한 루프 및 과도한 화면 가림을 막기 위해 최대 조정 횟수(16회) 및 minAllowedCutY 하한을 준수합니다.
 * @param {Array<Object>} lines - Y좌표 순으로 정렬된 라인 목록
 * @param {number} initialCutY - 1차 하단 절단 후보 Y좌표
 * @param {number} minAllowedCutY - 마스킹 허용 최상단 하한 (최하단 5줄 제한)
 * @param {(line: Object) => number} getTop - 라인 상단 좌표 접근자
 * @param {(line: Object) => number} getBottom - 라인 하단 좌표 접근자
 * @returns {number} 교차 줄을 포함해 마스킹할 최종 절단 경계 Y좌표
 */
export function resolveNonCrossingCutY(lines, initialCutY, minAllowedCutY, getTop, getBottom) {
    let cutY = Number(initialCutY);
    if (!Array.isArray(lines) || lines.length === 0 || !Number.isFinite(cutY)) {
        return cutY;
    }

    const safeMinY = Number(minAllowedCutY);
    for (let step = 0; step < MAX_CROSS_LINE_ADJUST_STEPS; step++) {
        let lowestCrossTop = null;
        for (const item of lines) {
            const top = getTop(item);
            const bottom = getBottom(item);
            if (top >= cutY - 0.1) continue;
            if (bottom > cutY + 0.5) {
                if (lowestCrossTop === null || top < lowestCrossTop) {
                    lowestCrossTop = top;
                }
            }
        }

        if (lowestCrossTop === null || lowestCrossTop >= cutY - 0.1) {
            break;
        }
        if (lowestCrossTop < safeMinY) {
            break;
        }
        cutY = lowestCrossTop;
    }

    return cutY;
}

/**
 * 지정된 수직 구간([topBound, bottomBound]) 내에 렌더링된 이미지/미디어 요소가 존재하는지 확인합니다.
 * @param {Document} doc
 * @param {number} topBound
 * @param {number} bottomBound
 * @returns {boolean}
 */
function hasVisibleMediaInBand(doc, topBound, bottomBound) {
    if (!doc?.body || bottomBound <= topBound + 1) return false;
    const mediaList = doc.body.querySelectorAll('img, svg, video, canvas, iframe, object, embed');
    for (const el of mediaList) {
        if (el.closest?.(END_SPACER_SELECTOR)) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 1 && r.height > 1 && r.bottom > topBound + 1 && r.top < bottomBound - 1) {
            return true;
        }
    }
    return false;
}

/**
 * 챕터 Document 내에 실제 렌더링 가능한 이미지/미디어 요소가 포함되어 있는지 감지합니다.
 * - 마운트/프리로드 완료 후 DOM 기준으로 O(N) 판별하며 스페이서 노드는 제외합니다.
 * @param {Document|null} doc - 대상 iframe 내부 Document
 * @returns {boolean} 유효 미디어 포함 여부
 */
export function detectDocumentMedia(doc) {
    if (!doc?.body) return false;
    try {
        const mediaNodes = doc.body.querySelectorAll('img, svg, video, canvas, iframe, object, embed');
        for (const el of mediaNodes) {
            if (el.closest?.(END_SPACER_SELECTOR)) continue;
            const tag = el.tagName?.toLowerCase?.();
            if (tag === 'img' && !el.complete && (el.getAttribute('src') || el.src)) {
                return true;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width > 1 && rect.height > 1) {
                return true;
            }
        }
    } catch (e) {}
    return false;
}

/**
 * 🖼️ 이미지 포함 챕터 전용 `scrolled` 페이지 경계 맵(Page Snap Map)을 사전 산출합니다.
 * - 이미지가 2페이지에 걸쳐 보이는 연속 흐름은 그대로 허용하면서, 페이지 상·하단 경계에서 텍스트 줄이 반 잘리지 않도록 페이지 시작점과 하단 마스킹 높이를 확정합니다.
 * - 동일 수평 행(absTop 차이 <= 2px)만 병합해 표 등에서 반 줄 어긋난 셀의 좌표를 보존하고, 최하단 5줄 이내에서 절단선 교차 줄을 함께 마스킹합니다.
 * @param {Document} doc - 대상 iframe 내부 Document
 * @param {Object} [options={}]
 * @param {number} [options.pageHeight=800] - 조판 1페이지 높이 (px)
 * @param {number} [options.exactLineHeightPx=24] - 짝수 정수화된 1줄 높이 (px)
 * @param {number} [options.contentWidth] - 콘텐츠 가용 가로폭 (px)
 * @returns {{
 *   pages: Array<{ pageIndex: number, top: number, clipHeight: number }>,
 *   contentBottom: number,
 *   hasMedia: boolean
 * }}
 */
export function buildScrolledSnapMap(doc, { pageHeight = 800, exactLineHeightPx = 24, contentWidth } = {}) {
    const safePageH = Math.max(100, Number(pageHeight) || 800);
    const safeLineH = Math.max(12, Number(exactLineHeightPx) || 24);
    const fallback = {
        pages: [{ pageIndex: 0, top: 0, clipHeight: safePageH }],
        contentBottom: 0,
        hasMedia: false
    };
    if (!doc || !doc.body) return fallback;

    const win = doc.defaultView;
    const scroller = doc.scrollingElement || doc.documentElement || doc.body;
    const scrollTop = scroller ? (scroller.scrollTop || 0) : 0;
    const safeWidth = Math.max(100, Number(contentWidth) || doc.documentElement?.clientWidth || win?.innerWidth || 360);
    const nodeFilter = win?.NodeFilter || NodeFilter;

    const rawRects = [];
    const walker = doc.createTreeWalker(doc.body, nodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
            const parent = n.parentElement;
            if (!parent) return nodeFilter.FILTER_REJECT;
            if (parent.closest?.(END_SPACER_SELECTOR)) return nodeFilter.FILTER_REJECT;
            const tag = parent.tagName.toLowerCase();
            if (tag === 'script' || tag === 'style' || tag === 'noscript') return nodeFilter.FILTER_REJECT;
            return n.nodeValue && n.nodeValue.replace(/[\s\u00A0\u3000\r\n\t]/g, '').length > 0
                ? nodeFilter.FILTER_ACCEPT
                : nodeFilter.FILTER_SKIP;
        }
    });

    const range = doc.createRange();
    try {
        let textNode;
        while ((textNode = walker.nextNode())) {
            range.selectNodeContents(textNode);
            for (const r of range.getClientRects()) {
                if (r.width <= 0 || r.height <= 0) continue;
                if (r.left < -2 || r.left >= safeWidth) continue;
                rawRects.push({
                    absTop: r.top + scrollTop,
                    absBottom: r.bottom + scrollTop,
                    height: r.height
                });
            }
        }
    } finally {
        range.detach();
    }

    rawRects.sort((a, b) => (a.absTop - b.absTop) || (a.absBottom - b.absBottom));

    // 동일 수평 행(<= 2px)만 병합해 표 셀의 반 줄 어긋남(12px 등)이 뭉쳐지지 않게 보존
    const visualLines = [];
    for (const r of rawRects) {
        const last = visualLines[visualLines.length - 1];
        if (last && Math.abs(r.absTop - last.absTop) <= 2) {
            last.absTop = Math.min(last.absTop, r.absTop);
            last.absBottom = Math.max(last.absBottom, r.absBottom);
            last.height = last.absBottom - last.absTop;
            continue;
        }
        visualLines.push({ absTop: r.absTop, absBottom: r.absBottom, height: r.height });
    }

    const mediaBoxes = [];
    let hasMedia = false;
    const mediaNodes = doc.body.querySelectorAll('img, svg, video, canvas, hr, audio[controls], iframe, object, embed');
    for (const el of mediaNodes) {
        if (el.closest?.(END_SPACER_SELECTOR)) continue;
        const mRect = el.getBoundingClientRect();
        if (mRect.width <= 0 || mRect.height <= 0) continue;
        const absTop = mRect.top + scrollTop;
        const absBottom = mRect.bottom + scrollTop;
        mediaBoxes.push({ absTop, absBottom, width: mRect.width, height: mRect.height });
        if (el.tagName.toLowerCase() !== 'hr' && mRect.width > 1 && mRect.height > 1) {
            hasMedia = true;
        }
    }

    const maxTextBottom = visualLines.length > 0 ? visualLines.reduce((m, l) => Math.max(m, l.absBottom), 0) : 0;
    const maxMediaBottom = mediaBoxes.length > 0 ? mediaBoxes.reduce((m, b) => Math.max(m, b.absBottom), 0) : 0;
    const contentBottom = Number(Math.max(maxTextBottom, maxMediaBottom).toFixed(2));

    const pages = [];
    let cursorTop = 0;
    let lineIdx = 0;
    const maxIterations = 2000;

    for (let iter = 0; iter < maxIterations; iter++) {
        const limitBottom = cursorTop + safePageH;

        while (lineIdx < visualLines.length && visualLines[lineIdx].absBottom <= cursorTop + 0.5) {
            lineIdx++;
        }

        let cutLine = null;
        const pageCandidateLines = [];
        for (let i = lineIdx; i < visualLines.length; i++) {
            const line = visualLines[i];
            if (line.absTop >= limitBottom) break;
            pageCandidateLines.push(line);
            if (!cutLine && line.absTop < limitBottom - 0.05 && line.absBottom > limitBottom + 0.1) {
                cutLine = line;
            }
        }

        let clipHeight = safePageH;
        let nextTop = limitBottom;

        if (cutLine && cutLine.absTop > cursorTop + 1) {
            const minAllowedCutY = Math.max(
                cursorTop + safeLineH,
                limitBottom - (safeLineH * MAX_BOTTOM_MASK_LINES)
            );
            const resolvedCutY = resolveNonCrossingCutY(
                pageCandidateLines,
                cutLine.absTop,
                minAllowedCutY,
                (l) => l.absTop,
                (l) => l.absBottom
            );

            // 위쪽 온전한 마지막 줄이 1px이라도 깎이지 않도록 prevBottom 이상 경계 보장
            let prevBottom = cursorTop;
            for (const item of pageCandidateLines) {
                if (item.absTop < resolvedCutY - 0.1 && item.absBottom <= resolvedCutY + 0.5 && item.absBottom > prevBottom) {
                    prevBottom = item.absBottom;
                }
            }

            const idealClip = Math.floor(resolvedCutY - cursorTop - 0.2);
            const minSafeClip = prevBottom > cursorTop ? Math.ceil(prevBottom - cursorTop) : 12;
            const maxCutClip = Math.floor(resolvedCutY - cursorTop);
            const safeClip = Math.min(maxCutClip, Math.max(12, Math.max(idealClip, minSafeClip)));

            clipHeight = Math.max(12, Math.min(safePageH, safeClip));
            nextTop = Math.max(cursorTop + safeLineH, Math.floor(resolvedCutY));
        }

        pages.push({
            pageIndex: pages.length,
            top: cursorTop,
            clipHeight
        });

        if (nextTop >= contentBottom - 0.5) break;
        const hasTextAfter = visualLines.some((l) => l.absBottom > nextTop + 0.5);
        const hasMediaAfter = mediaBoxes.some((m) => m.width > 10 && m.height > 10 && m.absBottom > nextTop + 2);
        if (!hasTextAfter && !hasMediaAfter) break;

        cursorTop = nextTop;
    }

    if (pages.length === 0) {
        pages.push({ pageIndex: 0, top: 0, clipHeight: safePageH });
    }

    return { pages, contentBottom, hasMedia };
}

/**
 * 세로(scrolled) 페이지 단위 이동 시 경계 걸침 줄을 기준으로 정확한 다음/이전 이동 거리(px)를 계산합니다.
 * - next 이동 시 표 등으로 반 줄 어긋난 교차 줄이 있으면 최하단 5줄 이내에서 함께 다음 페이지 시작점으로 맞춥니다.
 * - prev 이동 시 화면 상단에 이미지가 먼저 놓여 첫 텍스트가 크게 내려온 경우 topOffset 오차를 차단합니다.
 * @param {Document} doc - iframe 내부 Document
 * @param {'next'|'prev'} direction - 이동 방향
 * @param {number} pageHeight - 1페이지 기준 조판 높이 (px)
 * @param {number} exactLineHeightPx - 1줄 높이 (px)
 * @returns {{ distance: number, reason: string }}
 */
export function calculateScrolledLineSnapDelta(doc, direction, pageHeight, exactLineHeightPx) {
    const safePageH = Math.max(100, Number(pageHeight) || 800);
    const safeLineH = Math.max(12, Number(exactLineHeightPx) || 24);

    if (!doc || !doc.body) {
        return { distance: safePageH, reason: 'fallback_no_doc' };
    }

    const lines = collectVisibleTextLines(doc, {
        viewportTop: 0,
        viewportBottom: safePageH,
        resolveLineText: false
    });

    if (lines.length === 0) {
        return { distance: safePageH, reason: 'fallback_no_lines' };
    }

    if (direction === 'next') {
        const minAllowedCutY = Math.max(safeLineH, safePageH - (safeLineH * MAX_BOTTOM_MASK_LINES));
        const fully = lines.filter((l) => l.isFullyVisible);
        if (fully.length > 0) {
            const lastFull = fully[fully.length - 1];
            const lastFullIdx = lines.indexOf(lastFull);
            const partialNext = lines[lastFullIdx + 1];
            if (partialNext && partialNext.top > 0) {
                const resolvedTop = resolveNonCrossingCutY(
                    lines,
                    partialNext.top,
                    minAllowedCutY,
                    (l) => l.top,
                    (l) => l.bottom
                );
                const snapped = Math.max(safeLineH, Math.min(safePageH + safeLineH, resolvedTop));
                return { distance: Number(snapped.toFixed(2)), reason: 'snap_next_partial_line' };
            }
        } else {
            // 온전한 줄이 0개이고 하단 경계에 걸친 줄만 존재하는 경우에도 해당 줄 시작점으로 스냅
            const partialBottom = lines.find((l) => l.bottomCutPx > 0.5 && l.top > 0);
            if (partialBottom) {
                const resolvedTop = resolveNonCrossingCutY(
                    lines,
                    partialBottom.top,
                    minAllowedCutY,
                    (l) => l.top,
                    (l) => l.bottom
                );
                const snapped = Math.max(safeLineH, Math.min(safePageH + safeLineH, resolvedTop));
                return { distance: Number(snapped.toFixed(2)), reason: 'snap_next_partial_no_full' };
            }
        }
        return { distance: safePageH, reason: 'exact_page_height' };
    }

    const first = lines[0];
    const topOffset = first ? Math.max(0, first.top) : 0;
    if (topOffset > safeLineH * 2.5 && hasVisibleMediaInBand(doc, 0, topOffset)) {
        return { distance: safePageH, reason: 'exact_page_height_media_above' };
    }
    const prevDist = Math.max(safeLineH, Math.min(safePageH, safePageH - topOffset));
    return { distance: Number(prevDist.toFixed(2)), reason: 'snap_prev_top_offset' };
}