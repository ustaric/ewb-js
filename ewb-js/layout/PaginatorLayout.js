/**
 * 📐 HTML5 표준 다단(CSS Multi-column) & 세로 페이지 스냅 조판 레이아웃 엔진 (PaginatorLayout)
 * - 📖 [가로/세로 통합] paginated(가로 다단) 및 scrolled(세로 페이지/부드러운 스크롤) 단일 코어 지원
 * - 📏 [정수배 Spacer 마감] 세로 끝 여백 실측 보정(실제 본문 끝 좌표 검증 포함) 및 2단 홀수 컬럼 끝 여백 보정으로 마지막 빈 페이지 차단
 * - 🖼️ [이미지 포함 챕터 스냅 맵] mediaSnapMap 활성 시 scrolled 모드에서 이미지 2페이지 걸침을 허용하면서 상·하단 글자 잘림을 방지하는 페이지 경계 맵 연동
 * - 🛡️ [미열람 본문·데드락 가드] scrolled 미열람 본문 검사 및 paginated 실제 DOM 최대 스크롤 한계(domMaxScroll) 기반 atEnd 보정
 * - ✂️ [상단 잘림 & 빈 줄 스냅] scrolled 모드 이동/끝점 진입 시 상단 걸침 줄 및 소형 빈 줄을 첫 텍스트 줄에 정렬
 * - 📱 [네이티브 스크롤 격리] scrolled 모드에서 overscroll-behavior: contain으로 새로고침/외부 체이닝 차단
 * - 🎯 [Range/앵커 즉시 점프] CFI Range 및 #id 앵커의 실측 좌표를 기반으로 목표 페이지/스크롤 위치 즉시 이동
 * - 🔌 [외부 스타일/훅 친화] 코어 조판 스타일(<style id="ewb-core-layout-style">)과 사용자 오버라이드를 분리 유지
 * 파일 경로: web/ewb-js/layout/PaginatorLayout.js
 * @module ewb-js/layout/PaginatorLayout
 */

import {
    buildScrolledSnapMap,
    calculateLayoutMetrics,
    calculateScrolledLineSnapDelta,
    collectVisibleTextLines,
    detectDocumentMedia
} from './ViewportSnap.js';

const CORE_STYLE_ID = 'ewb-core-layout-style';
const END_SPACER_ATTR = 'data-ewb-end-spacer';
const IMG_LEAD_SPACER_ATTR = 'data-ewb-img-lead-spacer';
const SNAP_MATCH_TOLERANCE_PX = 3;

/**
 * paginated 모드에서 미세 가로 오버플로우(테두리/서브픽셀)로 인한 가짜 페이지 생성을 막기 위해
 * columnGap 비례 허용 오차(4~24px)를 반영한 총 페이지 수를 계산합니다.
 * @param {number} scrollW
 * @param {number} stepSize
 * @param {number} gap
 * @returns {number}
 */
function computePaginatedTotalPages(scrollW, stepSize, gap) {
    const safeGap = Math.max(0, Number(gap) || 0);
    const microTolerance = Math.min(24, Math.max(4, Math.floor(safeGap * 0.6)));
    return Math.max(1, Math.ceil((scrollW + safeGap - microTolerance) / Math.max(100, stepSize)));
}

/**
 * 단일 챕터 Document의 조판·페이지네이션·스크롤을 제어하는 클래스
 */
export class PaginatorLayout {
    /**
     * @param {Document} doc - 대상 iframe 내부 Document
     * @param {Object} [options={}]
     * @param {Object|null} [options.logger=null] - EngineLogger 또는 child 로거
     */
    constructor(doc, options = {}) {
        this.doc = doc;
        this.logger = options.logger || null;
        this.metrics = null;
        this.flow = 'paginated';
        this.transition = 'instant';
        this._skipLeadingBlankLines = false;
        this._mediaSnapMapEnabled = true;
        this._hasDocumentMedia = false;
        /** @type {Array<{ pageIndex: number, top: number, clipHeight: number }>|null} */
        this._snapMap = null;
        this._scrollEndTimer = null;
        this._actualContentBottom = 0;
    }

    /**
     * 현재 문서에 레이아웃 규격과 기본 조판 CSS를 적용하고 스냅 맵 및 Spacer를 확정합니다.
     * @param {Object} layoutOptions - ViewportSnap.calculateLayoutMetrics 입력 옵션 + transition/mediaSnapMap
     * @returns {{
     *   metrics: Object,
     *   totalPages: number,
     *   stepSize: number
     * }}
     */
    applyLayout(layoutOptions = {}) {
        if (!this.doc || !this.doc.documentElement || !this.doc.body) {
            return { metrics: null, totalPages: 1, stepSize: 0 };
        }

        this.flow = layoutOptions.flow === 'scrolled' ? 'scrolled' : 'paginated';
        this.transition = layoutOptions.transition === 'smooth' ? 'smooth' : 'instant';
        this._skipLeadingBlankLines = Boolean(layoutOptions.skipLeadingBlankLines);
        this._mediaSnapMapEnabled = layoutOptions.mediaSnapMap !== false;
        this.metrics = calculateLayoutMetrics({
            ...layoutOptions,
            flow: this.flow
        });

        this._injectCoreLayoutCss(this.metrics, layoutOptions);
        this._hasDocumentMedia = detectDocumentMedia(this.doc);

        if (this.flow === 'scrolled' && this._mediaSnapMapEnabled && this._hasDocumentMedia) {
            this.refreshScrolledSnapMap();
        } else {
            this._snapMap = null;
            this.ensureEndSpacer();
        }

        const m = this.metrics;
        const pagination = this.getPaginationMetrics();
        this.logger?.trace?.({
            action: 'applyLayout',
            caller: 'PaginatorLayout',
            state: this.flow,
            delta: `viewport=${m.usableWidth}x${m.usableHeight}px, margins(T:${m.paddingTop} B:${m.paddingBottom} L:${m.paddingLeft} R:${m.paddingRight}), box=${m.contentWidth}x${m.pageHeight}px (${m.fullLineCount}L×${m.exactLineHeightPx}px), ${m.columnCount}col(w:${m.columnWidth}/gap:${m.columnGap}), textBottom=${this._actualContentBottom}px, media=${this._hasDocumentMedia}, snapMap=${this._snapMap ? this._snapMap.length : 0}`,
            result: `pages=${pagination.totalPages}, step=${pagination.stepSize}px, maxScroll=${pagination.maxScrollPos}px`
        });

        return {
            metrics: this.metrics,
            totalPages: pagination.totalPages,
            stepSize: pagination.stepSize
        };
    }

    /**
     * 이미지 포함 챕터의 scrolled 사전 페이지 경계 맵(snapMap)과 끝 스페이서를 재산출합니다.
     * - 순수 텍스트 챕터이거나 mediaSnapMap 비활성 상태에서는 스냅 맵을 비우고 기본 Spacer만 유지합니다.
     * @returns {Array<{ pageIndex: number, top: number, clipHeight: number }>|null}
     */
    refreshScrolledSnapMap() {
        if (!this.doc?.body || !this.metrics || this.flow !== 'scrolled' || !this._mediaSnapMapEnabled) {
            this._snapMap = null;
            return null;
        }

        this._hasDocumentMedia = detectDocumentMedia(this.doc);
        if (!this._hasDocumentMedia) {
            this._snapMap = null;
            this.ensureEndSpacer();
            return null;
        }

        const built = buildScrolledSnapMap(this.doc, {
            pageHeight: this.metrics.pageHeight,
            exactLineHeightPx: this.metrics.exactLineHeightPx,
            contentWidth: this.metrics.contentWidth
        });

        this._snapMap = built.pages;
        this._actualContentBottom = built.contentBottom;
        if (built.hasMedia) {
            this._hasDocumentMedia = true;
        }
        this.ensureEndSpacer();

        this.logger?.trace?.({
            action: 'refreshScrolledSnapMap',
            caller: 'PaginatorLayout',
            state: this.flow,
            delta: `pages=${this._snapMap.length}, contentBottom=${this._actualContentBottom}px, pageH=${this.metrics.pageHeight}px`,
            result: 'snapMap_built'
        });

        return this._snapMap;
    }

    /**
     * 현재 문서의 유효 이미지/미디어 포함 여부를 반환합니다.
     * @returns {boolean}
     */
    hasMedia() {
        return Boolean(this._hasDocumentMedia);
    }

    /**
     * 사전 산출된 scrolled 스냅 맵 복사본을 반환합니다. (미사용 시 null)
     * @returns {Array<{ pageIndex: number, top: number, clipHeight: number }>|null}
     */
    getScrolledSnapMap() {
        return this._snapMap ? this._snapMap.map((p) => ({ ...p })) : null;
    }

    /**
     * 현재 scrollTop이 스냅 맵의 페이지 경계(±3px)와 일치하는지 조회합니다.
     * @param {number|null} [scrollPos=null] - 생략 시 현재 scroller.scrollTop 사용
     * @returns {{ index: number, page: { pageIndex: number, top: number, clipHeight: number } }|null}
     */
    getMatchedSnapPage(scrollPos = null) {
        if (this.flow !== 'scrolled' || !this._snapMap || this._snapMap.length === 0) {
            return null;
        }
        const scroller = this.getScrollElement();
        const pos = scrollPos !== null ? Number(scrollPos) : (scroller ? (scroller.scrollTop || 0) : 0);
        let bestIdx = -1;
        let bestDist = Infinity;

        for (let i = 0; i < this._snapMap.length; i++) {
            const dist = Math.abs(pos - this._snapMap[i].top);
            if (dist <= SNAP_MATCH_TOLERANCE_PX && dist < bestDist) {
                bestDist = dist;
                bestIdx = i;
            }
        }
        if (bestIdx === -1) return null;
        return { index: bestIdx, page: this._snapMap[bestIdx] };
    }

    /**
     * 코어 조판 전용 스타일시트를 주입합니다. (사용자 테마/폰트 CSS와 충돌하지 않게 id 분리)
     * - scrolled 모드에서는 overscroll-behavior: contain을 적용해 네이티브 터치 스크롤 시 pull-to-refresh 및 외부 바운스를 차단합니다.
     * @param {Object} m - calculateLayoutMetrics 결과 객체
     * @param {Object} [layoutOptions={}] - fontSize/lineHeight 기본값 참조용 레이아웃 옵션
     * @returns {void}
     */
    _injectCoreLayoutCss(m, layoutOptions = {}) {
        const head = this.doc.head || this.doc.documentElement;
        let styleEl = this.doc.getElementById(CORE_STYLE_ID);
        if (!styleEl) {
            styleEl = this.doc.createElement('style');
            styleEl.id = CORE_STYLE_ID;
            head.insertBefore(styleEl, head.firstChild);
        }

        const isPaginated = this.flow === 'paginated';
        const baseFontSize = Math.max(8, Number(layoutOptions.fontSize || 16));
        const baseLineHeight = Math.max(1.0, Number(layoutOptions.lineHeight || 1.4));
        const safeColWidth = Math.max(100, m.columnWidth - 1);

        if (isPaginated) {
            styleEl.textContent = `
                html {
                    box-sizing: border-box !important;
                    width: ${m.contentWidth}px !important;
                    height: ${m.pageHeight}px !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    overflow-x: auto !important;
                    overflow-y: hidden !important;
                    column-count: ${m.columnCount} !important;
                    -webkit-column-count: ${m.columnCount} !important;
                    column-width: ${safeColWidth}px !important;
                    column-gap: ${m.columnGap}px !important;
                    column-fill: auto !important;
                    -webkit-column-width: ${safeColWidth}px !important;
                    -webkit-column-gap: ${m.columnGap}px !important;
                    scrollbar-width: none !important;
                    -ms-overflow-style: none !important;
                }
                html::-webkit-scrollbar, body::-webkit-scrollbar {
                    display: none !important;
                    width: 0 !important;
                    height: 0 !important;
                }
                body {
                    margin: 0 !important;
                    padding: 0 !important;
                    min-height: ${m.pageHeight}px !important;
                    box-sizing: border-box !important;
                    overflow-wrap: break-word !important;
                    font-size: ${baseFontSize}px !important;
                    line-height: ${baseLineHeight} !important;
                }
                body > :first-child,
                body > div:first-child > :first-child,
                body > section:first-child > :first-child,
                body > article:first-child > :first-child {
                    margin-top: 0 !important;
                }
                img, svg, video, canvas {
                    max-width: 100% !important;
                    max-height: ${m.pageHeight}px !important;
                    height: auto !important;
                    object-fit: contain !important;
                    break-inside: avoid !important;
                    -webkit-column-break-inside: avoid !important;
                }
                h1, h2, h3, h4, h5, h6 {
                    break-after: avoid !important;
                    -webkit-column-break-after: avoid !important;
                }
            `;
        } else {
            styleEl.textContent = `
                html {
                    box-sizing: border-box !important;
                    width: ${m.contentWidth}px !important;
                    height: ${m.pageHeight}px !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    overflow-x: hidden !important;
                    overflow-y: auto !important;
                    overscroll-behavior: contain !important;
                    -webkit-overflow-scrolling: touch !important;
                    scrollbar-width: none !important;
                    -ms-overflow-style: none !important;
                }
                html::-webkit-scrollbar, body::-webkit-scrollbar {
                    display: none !important;
                    width: 0 !important;
                    height: 0 !important;
                }
                body {
                    margin: 0 !important;
                    padding: 0 !important;
                    width: 100% !important;
                    min-height: ${m.pageHeight}px !important;
                    box-sizing: border-box !important;
                    overflow-wrap: break-word !important;
                    font-size: ${baseFontSize}px !important;
                    line-height: ${baseLineHeight} !important;
                }
                body > :first-child,
                body > div:first-child > :first-child,
                body > section:first-child > :first-child,
                body > article:first-child > :first-child {
                    margin-top: 0 !important;
                }
                img, svg, video, canvas {
                    max-width: 100% !important;
                    max-height: ${m.pageHeight}px !important;
                    height: auto !important;
                    object-fit: contain !important;
                }
            `;
        }
    }

    /**
     * 문서 본문 내 실제 비공백 텍스트 및 미디어·비텍스트 자립 요소의 문서 절대 최하단 좌표(px)를 실측합니다.
     * - Range/getBoundingClientRect는 뷰포트 상대 좌표이므로 현재 scrollTop을 더해 문서 절대 좌표로 환산합니다.
     * - [data-ewb-end-spacer="true"] 및 [data-ewb-img-lead-spacer="true"] 요소는 측정 대상에서 제외합니다.
     * @returns {number} 실제 본문 최하단 문서 좌표 (px, 내용물 없음 시 0)
     * @private
     */
    _measureActualContentBottom() {
        const body = this.doc?.body;
        if (!body) return 0;

        const scroller = this.getScrollElement();
        const scrollTop = scroller ? (scroller.scrollTop || 0) : 0;
        const win = this.doc.defaultView;
        const nodeFilter = win?.NodeFilter || NodeFilter;
        let maxBottom = 0;

        try {
            const walker = this.doc.createTreeWalker(body, nodeFilter.SHOW_TEXT, {
                acceptNode: (n) => {
                    const parent = n.parentElement;
                    if (!parent) return nodeFilter.FILTER_REJECT;
                    if (parent.closest?.(`[${END_SPACER_ATTR}="true"], [${IMG_LEAD_SPACER_ATTR}="true"]`)) {
                        return nodeFilter.FILTER_REJECT;
                    }
                    const tag = parent.tagName.toLowerCase();
                    if (tag === 'script' || tag === 'style' || tag === 'noscript') {
                        return nodeFilter.FILTER_REJECT;
                    }
                    return n.nodeValue && n.nodeValue.replace(/[\s\u00A0\u3000\r\n\t]/g, '').length > 0
                        ? nodeFilter.FILTER_ACCEPT
                        : nodeFilter.FILTER_SKIP;
                }
            });

            let textNode;
            const range = this.doc.createRange();
            try {
                while ((textNode = walker.nextNode())) {
                    range.selectNodeContents(textNode);
                    const rects = range.getClientRects();
                    for (const r of rects) {
                        if (r.width > 0 && r.height > 0) {
                            const absBottom = r.bottom + scrollTop;
                            if (absBottom > maxBottom) maxBottom = absBottom;
                        }
                    }
                }
            } finally {
                range.detach();
            }

            const mediaList = body.querySelectorAll('img, svg, video, canvas, hr, audio[controls], iframe, object, embed');
            for (const media of mediaList) {
                if (media.closest?.(`[${END_SPACER_ATTR}="true"], [${IMG_LEAD_SPACER_ATTR}="true"]`)) continue;
                const mRect = media.getBoundingClientRect();
                if (mRect.width > 0 && mRect.height > 0) {
                    const absBottom = mRect.bottom + scrollTop;
                    if (absBottom > maxBottom) maxBottom = absBottom;
                }
            }
        } catch (e) {}

        return Number(maxBottom.toFixed(2));
    }

    /**
     * 챕터 마지막 페이지가 화면 정수배로 딱 떨어지거나 마지막 스냅 페이지까지 스크롤되도록 끝 여백(Spacer)을 확정합니다.
     * - scrolled 스냅 맵 활성 시: 마지막 페이지 시작점 + pageHeight 까지 스크롤 여유를 보장해 maxScrollTop 클램핑 방지
     * - 일반 scrolled 모드: 실제 텍스트/미디어 끝 좌표 기준으로 유령 빈 페이지 생성을 차단하고 정수배 스페이서만 적용
     * - paginated 2단 모드: 홀수 컬럼 마감 시 빈 오른쪽 컬럼 1칸을 보충해 마지막 페이지 겹침 차단
     */
    ensureEndSpacer() {
        const body = this.doc?.body;
        const root = this.doc?.documentElement;
        if (!body || !root || !this.metrics) return;

        const oldSpacers = body.querySelectorAll(`[${END_SPACER_ATTR}="true"]`);
        oldSpacers.forEach((el) => el.remove());

        if (this.flow === 'scrolled') {
            const scroller = this.getScrollElement();
            const pageH = this.metrics.pageHeight;

            if (this._snapMap && this._snapMap.length > 0) {
                const lastSnapTop = this._snapMap[this._snapMap.length - 1].top;
                const minRequiredH = lastSnapTop + pageH;
                const rawContentH = Math.max(body.scrollHeight, root.scrollHeight);
                let finalSpacerH = rawContentH < minRequiredH - 1 ? Math.ceil(minRequiredH - rawContentH) : 0;

                if (finalSpacerH > 0) {
                    const spacer = this.doc.createElement('div');
                    spacer.setAttribute(END_SPACER_ATTR, 'true');
                    spacer.setAttribute('aria-hidden', 'true');
                    spacer.style.cssText = `height: ${finalSpacerH}px !important; width: 100% !important; margin: 0 !important; padding: 0 !important; pointer-events: none !important;`;
                    body.appendChild(spacer);

                    if (scroller && scroller.scrollHeight < minRequiredH) {
                        finalSpacerH += Math.ceil(minRequiredH - scroller.scrollHeight);
                        spacer.style.setProperty('height', `${finalSpacerH}px`, 'important');
                    }
                }

                this.logger?.trace?.({
                    action: 'ensureEndSpacer',
                    caller: 'PaginatorLayout:snapMap',
                    state: this.flow,
                    delta: `lastSnapTop=${lastSnapTop}px, minRequiredH=${minRequiredH}px, rawH=${rawContentH}px -> finalSpacer=${finalSpacerH}px`,
                    result: finalSpacerH > 0 ? 'snap_end_spacer_applied' : 'no_spacer_needed'
                });
                return;
            }

            const rawContentH = Math.max(body.scrollHeight, root.scrollHeight);
            const actualContentBottom = this._measureActualContentBottom();
            this._actualContentBottom = actualContentBottom;

            const textEndPage = actualContentBottom > 0
                ? Math.max(1, Math.ceil((actualContentBottom - 1) / pageH))
                : 1;
            const docEndPage = Math.max(1, Math.ceil((rawContentH - 1) / pageH));
            const maxAllowedTotalH = textEndPage * pageH;

            const remainder = rawContentH % pageH;
            let neededSpacer = remainder > 1 ? Math.max(0, pageH - remainder) : 0;
            let ghostPageBlocked = false;

            if (actualContentBottom > 0 && (docEndPage > textEndPage || rawContentH >= maxAllowedTotalH - 1)) {
                neededSpacer = 0;
                ghostPageBlocked = docEndPage > textEndPage;
            }

            let finalSpacerH = 0;
            if (neededSpacer > 0) {
                const spacer = this.doc.createElement('div');
                spacer.setAttribute(END_SPACER_ATTR, 'true');
                spacer.setAttribute('aria-hidden', 'true');
                spacer.style.cssText = `height: ${neededSpacer}px !important; width: 100% !important; margin: 0 !important; padding: 0 !important; pointer-events: none !important;`;
                body.appendChild(spacer);
                finalSpacerH = neededSpacer;

                if (scroller) {
                    const actualH = Math.max(pageH, scroller.scrollHeight);
                    if (actualContentBottom > 0 && actualH > maxAllowedTotalH + 1) {
                        const overBy = actualH - maxAllowedTotalH;
                        if (neededSpacer > overBy) {
                            finalSpacerH = Math.max(0, Math.round(neededSpacer - overBy));
                            if (finalSpacerH > 0) {
                                spacer.style.setProperty('height', `${finalSpacerH}px`, 'important');
                            } else {
                                spacer.remove();
                            }
                        } else {
                            spacer.remove();
                            finalSpacerH = 0;
                            ghostPageBlocked = true;
                        }
                    } else {
                        const excess = actualH % pageH;
                        if (excess > 1 && excess < pageH - 1) {
                            if (neededSpacer > excess) {
                                finalSpacerH = Math.max(1, Math.round(neededSpacer - excess));
                                spacer.style.setProperty('height', `${finalSpacerH}px`, 'important');
                            } else {
                                const added = Math.ceil(pageH - excess);
                                const candidateH = neededSpacer + added;
                                if (actualContentBottom > 0 && (rawContentH + candidateH) > maxAllowedTotalH + 1) {
                                    spacer.remove();
                                    finalSpacerH = 0;
                                    ghostPageBlocked = true;
                                } else {
                                    finalSpacerH = candidateH;
                                    spacer.style.setProperty('height', `${finalSpacerH}px`, 'important');
                                }
                            }
                        }
                    }
                }
            }

            const postScrollH = scroller ? scroller.scrollHeight : Math.max(body.scrollHeight, root.scrollHeight);
            this.logger?.trace?.({
                action: 'ensureEndSpacer',
                caller: 'PaginatorLayout:scrolled',
                state: this.flow,
                delta: `pageH=${pageH}px, rawH=${rawContentH}px(${docEndPage}p), textBottom=${actualContentBottom}px(${textEndPage}p), needed=${neededSpacer}px -> finalSpacer=${finalSpacerH}px, postScrollH=${postScrollH}px`,
                result: ghostPageBlocked
                    ? 'ghost_page_blocked(0px)'
                    : (finalSpacerH > 0 ? 'spacer_applied' : 'no_spacer_needed')
            });
            return;
        }

        if (this.metrics.columnCount === 2) {
            const scroller = this.getScrollElement();
            if (scroller) {
                const gap = this.metrics.columnGap || 0;
                const stepSize = Math.max(100, this.metrics.contentWidth + gap);
                const rawScrollW = Math.max(this.metrics.contentWidth, scroller.scrollWidth);
                const rawTotalPages = computePaginatedTotalPages(rawScrollW, stepSize, gap);
                const expectedFullW = rawTotalPages * stepSize - gap;
                const deficit = expectedFullW - rawScrollW;

                if (deficit > this.metrics.columnWidth * 0.4) {
                    const colSpacer = this.doc.createElement('div');
                    colSpacer.setAttribute(END_SPACER_ATTR, 'true');
                    colSpacer.setAttribute('aria-hidden', 'true');
                    colSpacer.style.cssText = 'break-before: column !important; -webkit-column-break-before: always !important; height: 1px !important; width: 1px !important; margin: 0 !important; padding: 0 !important; pointer-events: none !important;';
                    body.appendChild(colSpacer);

                    const afterScrollW = Math.max(this.metrics.contentWidth, scroller.scrollWidth);
                    const afterTotalPages = computePaginatedTotalPages(afterScrollW, stepSize, gap);
                    if (afterTotalPages > rawTotalPages) {
                        colSpacer.remove();
                        this.logger?.trace?.({
                            action: 'ensureEndSpacer',
                            caller: 'PaginatorLayout:paginated2Col',
                            state: this.flow,
                            delta: `rawW=${rawScrollW}px(${rawTotalPages}p) -> afterW=${afterScrollW}px(${afterTotalPages}p), deficit=${deficit.toFixed(1)}px`,
                            result: 'col_spacer_reverted(page_overflow)'
                        });
                    } else {
                        this.logger?.trace?.({
                            action: 'ensureEndSpacer',
                            caller: 'PaginatorLayout:paginated2Col',
                            state: this.flow,
                            delta: `rawW=${rawScrollW}px(${rawTotalPages}p), deficit=${deficit.toFixed(1)}px`,
                            result: 'col_spacer_applied'
                        });
                        return;
                    }
                }
            }
        }

        const spacer = this.doc.createElement('div');
        spacer.setAttribute(END_SPACER_ATTR, 'true');
        spacer.setAttribute('aria-hidden', 'true');
        spacer.style.cssText = 'height: 0px !important; margin: 0 !important; padding: 0 !important; clear: both !important;';
        body.appendChild(spacer);
    }

    /**
     * 현재 뷰포트 기준 특정 수직 구간([viewTop, viewBottom])에 미디어 요소가 존재하는지 확인합니다.
     * @param {number} viewTop
     * @param {number} viewBottom
     * @returns {boolean}
     * @private
     */
    _hasMediaInVerticalBand(viewTop, viewBottom) {
        if (!this.doc?.body) return false;
        const mediaNodes = this.doc.body.querySelectorAll('img, svg, video, canvas');
        for (const el of mediaNodes) {
            const r = el.getBoundingClientRect();
            if (r.height <= 0 || r.width <= 0) continue;
            if (r.bottom > viewTop + 1 && r.top < viewBottom - 1) {
                return true;
            }
        }
        return false;
    }

    /**
     * scrolled 모드에서 현재 뷰포트 바닥(pageHeight) 아래에 아직 읽지 않은 텍스트 줄이나 미디어가 존재하는지 검사합니다.
     * @param {number} pageHeight - 현재 뷰포트 1페이지 높이 (px)
     * @param {number} [maxRemainingScroll=pageHeight] - 남은 스크롤 여유 높이 (px)
     * @returns {boolean} 뷰포트 아래에 미열람 텍스트 또는 미디어가 존재하면 true
     * @private
     */
    _hasUnreadContentBelow(pageHeight, maxRemainingScroll = pageHeight) {
        if (!this.doc?.body) return true;

        const safePageH = Math.max(100, Number(pageHeight) || 600);
        const scanBottom = safePageH + Math.max(safePageH, Number(maxRemainingScroll) || safePageH) + 60;

        const lines = collectVisibleTextLines(this.doc, {
            viewportTop: 0,
            viewportBottom: scanBottom,
            viewportRight: this.metrics?.contentWidth,
            resolveLineText: false
        });
        if (lines.some((l) => l.bottom > safePageH + 0.5)) {
            return true;
        }

        const mediaNodes = this.doc.body.querySelectorAll('img, svg, video, canvas, audio[controls], iframe, object, embed');
        for (const el of mediaNodes) {
            if (el.closest?.(`[${END_SPACER_ATTR}="true"], [${IMG_LEAD_SPACER_ATTR}="true"]`)) continue;
            const r = el.getBoundingClientRect();
            if (r.width > 10 && r.height > 10 && r.bottom > safePageH + 2 && r.top < scanBottom) {
                return true;
            }
        }

        return false;
    }

    /**
     * scrolled 자유 스크롤 복귀 경로에서 목표 뷰포트 상단 첫 줄이 경계 위로 1줄 이내로 잘려 걸쳤을 때 끌어내려 보정합니다.
     * - 순수 텍스트 챕터의 기존 동작은 유지하고, 미디어 포함 챕터(또는 _snapMap 폴백)에서만 상단 걸침을 보정합니다.
     * @param {'next'|'prev'} direction
     * @param {number} baseTargetTop
     * @param {number} currentScrollPos
     * @param {number} maxScrollPos
     * @returns {number}
     * @private
     */
    _snapMediaChapterTopClip(direction, baseTargetTop, currentScrollPos, maxScrollPos) {
        if (this.flow !== 'scrolled' || !this._hasDocumentMedia || !this.doc || !this.metrics) {
            return baseTargetTop;
        }
        if (direction === 'prev' && baseTargetTop <= 1) {
            return 0;
        }

        const pageH = this.metrics.pageHeight;
        const lineH = this.metrics.exactLineHeightPx || 24;
        const shift = baseTargetTop - currentScrollPos;
        const lines = collectVisibleTextLines(this.doc, {
            viewportTop: shift,
            viewportBottom: shift + pageH,
            viewportRight: this.metrics.contentWidth,
            resolveLineText: false
        });
        if (lines.length === 0) return baseTargetTop;

        const firstLine = lines[0];
        const relTop = firstLine.top - shift;
        if (relTop < -0.5 && Math.abs(relTop) <= lineH + 2) {
            const pullUp = Math.ceil(Math.abs(relTop));
            const candidate = Math.max(0, Math.min(maxScrollPos, baseTargetTop - pullUp));
            if (direction === 'next' && candidate > currentScrollPos + 1) {
                return candidate;
            }
            if (direction === 'prev' && candidate < currentScrollPos - 1) {
                return candidate;
            }
        }
        return baseTargetTop;
    }

    /**
     * scrolled 모드 nextPage/prevPage 이동 시 목표 뷰포트 상단 첫 텍스트 줄을 y=0 첫 줄에 맞춥니다.
     * - DOM을 삭제하지 않고 scrollTo 목표 좌표만 1회 보정합니다.
     * - prevPage 시 챕터 맨 처음(scrollTop<=1)에는 개입하지 않아 이전 챕터 경계 진입을 보장합니다.
     * @param {'next'|'prev'} direction
     * @param {number} baseTargetTop
     * @param {number} currentScrollPos
     * @param {number} maxScrollPos
     * @returns {number}
     * @private
     */
    _alignScrolledTargetTop(direction, baseTargetTop, currentScrollPos, maxScrollPos) {
        if (this.flow !== 'scrolled' || !this._skipLeadingBlankLines || !this.doc || !this.metrics) {
            return baseTargetTop;
        }
        if (direction === 'prev' && baseTargetTop <= 1) {
            return 0;
        }

        const pageH = this.metrics.pageHeight;
        const lineH = this.metrics.exactLineHeightPx || 24;
        const maxSkipPx = Math.round(lineH * 2.5);
        const shift = baseTargetTop - currentScrollPos;

        const lines = collectVisibleTextLines(this.doc, {
            viewportTop: shift,
            viewportBottom: shift + pageH,
            resolveLineText: false
        });
        if (lines.length === 0) return baseTargetTop;

        const firstLine = lines[0];
        const relTop = firstLine.top - shift;

        // prevPage 시 새 상단 경계에 글자 줄이 반쯤 잘려 걸친 경우 위로 살짝 당겨 온전히 노출
        if (direction === 'prev' && relTop < -0.5) {
            const pullUp = Math.ceil(Math.abs(relTop));
            const candidate = Math.max(0, baseTargetTop - pullUp);
            if (candidate < currentScrollPos - 1) {
                this.logger?.trace?.({
                    action: 'alignTopLine',
                    caller: 'PaginatorLayout:prev',
                    state: this.flow,
                    delta: `baseTop=${baseTargetTop.toFixed(1)} -> alignedTop=${candidate.toFixed(1)} (${(candidate - baseTargetTop).toFixed(1)}px)`,
                    result: 'pull_up_clipped_top_line'
                });
                return candidate;
            }
            return baseTargetTop;
        }

        // 상단 1~2.5줄 이내의 소형 빈 여백만 있고 미디어가 없으면 첫 실제 텍스트 줄을 y=0에 정렬
        if (relTop > 0.5 && relTop <= maxSkipPx) {
            if (this._hasMediaInVerticalBand(shift, shift + relTop)) {
                return baseTargetTop;
            }
            const candidate = Math.min(maxScrollPos, baseTargetTop + Math.floor(relTop));
            if (direction === 'next' && candidate > currentScrollPos + 1) {
                this.logger?.trace?.({
                    action: 'alignTopLine',
                    caller: 'PaginatorLayout:next',
                    state: this.flow,
                    delta: `baseTop=${baseTargetTop.toFixed(1)} -> alignedTop=${candidate.toFixed(1)} (+${(candidate - baseTargetTop).toFixed(1)}px)`,
                    result: 'skip_leading_blank_line'
                });
                return candidate;
            }
            if (direction === 'prev' && candidate < currentScrollPos - 1) {
                this.logger?.trace?.({
                    action: 'alignTopLine',
                    caller: 'PaginatorLayout:prev',
                    state: this.flow,
                    delta: `baseTop=${baseTargetTop.toFixed(1)} -> alignedTop=${candidate.toFixed(1)} (+${(candidate - baseTargetTop).toFixed(1)}px)`,
                    result: 'skip_leading_blank_line'
                });
                return candidate;
            }
        }

        return baseTargetTop;
    }

    /**
     * 스크롤 대상 루트 엘리먼트를 반환합니다.
     * @returns {HTMLElement}
     */
    getScrollElement() {
        return this.doc?.scrollingElement || this.doc?.documentElement || this.doc?.body;
    }

    /**
     * 현재 챕터의 총 페이지, 현재 페이지(0-based), 경계 여부를 반환합니다.
     * - scrolled 스냅 맵 활성 시: snapMap 배열 기준으로 totalPages, currentPage, atEnd를 일관 반환합니다.
     * - paginated 모드에서는 실제 DOM 최대 스크롤 가능 거리(domMaxScroll)를 함께 반영해 가로 오버플로우 데드락을 방지합니다.
     * @returns {{
     *   currentPage: number,
     *   totalPages: number,
     *   stepSize: number,
     *   scrollPos: number,
     *   maxScrollPos: number,
     *   atStart: boolean,
     *   atEnd: boolean
     * }}
     */
    getPaginationMetrics() {
        const scroller = this.getScrollElement();
        if (!scroller || !this.metrics) {
            return {
                currentPage: 0,
                totalPages: 1,
                stepSize: 0,
                scrollPos: 0,
                maxScrollPos: 0,
                atStart: true,
                atEnd: true
            };
        }

        if (this.flow === 'paginated') {
            const gap = this.metrics.columnGap || 0;
            const contentW = Math.max(100, this.metrics.contentWidth || scroller.clientWidth || 100);
            const stepSize = Math.max(100, contentW + gap);
            const rawScrollW = Math.max(contentW, scroller.scrollWidth || contentW);
            const clientW = Math.max(contentW, scroller.clientWidth || contentW);
            const domMaxScroll = Math.max(0, rawScrollW - clientW);

            const totalPages = computePaginatedTotalPages(rawScrollW, stepSize, gap);
            const theoreticalMax = Math.max(0, (totalPages - 1) * stepSize);
            const maxScrollPos = domMaxScroll < theoreticalMax ? domMaxScroll : theoreticalMax;

            const scrollPos = Math.max(0, scroller.scrollLeft || 0);
            const reachedEnd = totalPages <= 1 || scrollPos >= maxScrollPos - 2;
            const currentPage = reachedEnd
                ? totalPages - 1
                : Math.min(totalPages - 1, Math.max(0, Math.round(scrollPos / stepSize)));

            return {
                currentPage,
                totalPages,
                stepSize,
                scrollPos,
                maxScrollPos,
                atStart: currentPage <= 0 && scrollPos <= 1,
                atEnd: currentPage >= totalPages - 1 || reachedEnd
            };
        }

        const stepSize = Math.max(100, this.metrics.pageHeight);
        const scrollPos = Math.max(0, scroller.scrollTop || 0);

        if (this._snapMap && this._snapMap.length > 0) {
            const totalPages = this._snapMap.length;
            const lastSnapTop = this._snapMap[totalPages - 1].top;
            const domMaxScroll = Math.max(0, (scroller.scrollHeight || stepSize) - stepSize);
            const maxScrollPos = Math.max(lastSnapTop, domMaxScroll);

            let currentPage = 0;
            for (let i = 0; i < totalPages; i++) {
                if (this._snapMap[i].top <= scrollPos + SNAP_MATCH_TOLERANCE_PX) {
                    currentPage = i;
                } else {
                    break;
                }
            }

            const atEnd = totalPages <= 1 || (currentPage >= totalPages - 1 && scrollPos >= lastSnapTop - 2);
            return {
                currentPage,
                totalPages,
                stepSize,
                scrollPos,
                maxScrollPos,
                atStart: scrollPos <= 1,
                atEnd
            };
        }

        const scrollH = Math.max(stepSize, scroller.scrollHeight);
        const contentBottom = this._actualContentBottom > 0 ? this._actualContentBottom : 0;
        const maxAllowedTotalH = contentBottom > 0
            ? Math.max(stepSize, Math.ceil((contentBottom - 1) / stepSize) * stepSize)
            : scrollH;
        const effectiveScrollH = Math.min(scrollH, maxAllowedTotalH);
        const totalPages = Math.max(1, Math.ceil((effectiveScrollH - 2) / stepSize));
        const maxScrollPos = Math.max(0, effectiveScrollH - stepSize);
        const atContentEnd = contentBottom > 0 && (scrollPos + stepSize >= contentBottom - 0.5);
        const atEnd = scrollPos >= maxScrollPos - 2 || atContentEnd;
        const currentPage = atContentEnd
            ? totalPages - 1
            : Math.min(totalPages - 1, Math.max(0, Math.round(scrollPos / stepSize)));

        return {
            currentPage,
            totalPages,
            stepSize,
            scrollPos,
            maxScrollPos,
            atStart: scrollPos <= 1,
            atEnd
        };
    }

    /**
     * 지정된 0-based 페이지 번호로 이동합니다.
     * @param {number} pageIndex - 목표 페이지 (0 ~ totalPages - 1)
     * @param {'instant'|'smooth'} [behavior] - 애니메이션 모드 (생략 시 기본 설정)
     * @returns {{ moved: boolean, currentPage: number, totalPages: number }}
     */
    goToPage(pageIndex, behavior = this.transition) {
        const scroller = this.getScrollElement();
        const stats = this.getPaginationMetrics();
        if (!scroller) return { moved: false, currentPage: 0, totalPages: 1 };

        const clampedPage = Math.min(stats.totalPages - 1, Math.max(0, Math.floor(Number(pageIndex) || 0)));
        const scrollBehavior = behavior === 'smooth' ? 'smooth' : 'instant';

        let targetPos;
        if (this.flow === 'paginated') {
            targetPos = Math.min(stats.maxScrollPos, clampedPage * stats.stepSize);
            scroller.scrollTo({ left: targetPos, behavior: scrollBehavior });
        } else if (this._snapMap && this._snapMap.length > 0) {
            targetPos = this._snapMap[clampedPage]?.top ?? 0;
            scroller.scrollTo({ top: targetPos, behavior: scrollBehavior });
        } else {
            targetPos = clampedPage * stats.stepSize;
            scroller.scrollTo({ top: targetPos, behavior: scrollBehavior });
        }

        this.logger?.trace?.({
            action: 'goToPage',
            caller: 'PaginatorLayout',
            state: this.flow,
            delta: `reqPage=${pageIndex} -> targetPage=${clampedPage + 1}/${stats.totalPages}, pos=${targetPos}px (prevPos=${stats.scrollPos.toFixed(1)}px)`,
            result: `scrollBehavior=${scrollBehavior}`
        });

        return {
            moved: true,
            currentPage: clampedPage,
            totalPages: stats.totalPages
        };
    }

    /**
     * 챕터의 마지막 페이지로 즉시 이동합니다. (이전 챕터 경계 진입 및 사전 대기 시 사용)
     * - scrolled 스냅 맵 활성 시: 마지막 스냅 페이지로 즉시 이동
     * - 일반 scrolled 모드에서는 마지막 페이지 이동 직후 상단 경계 줄 잘림 여부를 검사해 줄 경계로 스냅합니다.
     * @returns {{ moved: boolean, currentPage: number, totalPages: number }}
     */
    goToEnd() {
        const stats = this.getPaginationMetrics();
        const res = this.goToPage(stats.totalPages - 1, 'instant');

        if (this.flow === 'scrolled' && this._snapMap && this._snapMap.length > 0) {
            return res;
        }

        if (this.flow === 'scrolled' && this.doc && this.metrics) {
            const scroller = this.getScrollElement();
            const pageH = this.metrics.pageHeight;
            const lines = collectVisibleTextLines(this.doc, {
                viewportTop: 0,
                viewportBottom: pageH,
                resolveLineText: false
            });

            const clippedTop = lines.find((l) => l.top < -0.5 && l.bottom > 0);
            if (clippedTop && scroller) {
                const lastLine = lines[lines.length - 1];
                const pullUpPx = Math.ceil(Math.abs(clippedTop.top));
                const canPullUpSafely = !lastLine || (lastLine.bottom + pullUpPx <= pageH + 0.5);

                const beforeTop = scroller.scrollTop || 0;
                let targetTop = beforeTop;
                let snapReason = 'none';

                if (canPullUpSafely && beforeTop >= pullUpPx) {
                    targetTop = Math.max(0, beforeTop - pullUpPx);
                    snapReason = 'pull_up_top_clipped_line';
                } else {
                    const pushDownPx = Math.ceil(clippedTop.bottom);
                    const maxScroll = this.getPaginationMetrics().maxScrollPos;
                    if (beforeTop + pushDownPx <= maxScroll) {
                        targetTop = beforeTop + pushDownPx;
                        snapReason = 'push_down_next_full_line';
                    }
                }

                if (targetTop !== beforeTop) {
                    scroller.scrollTo({ top: targetTop, behavior: 'instant' });
                    const updated = this.getPaginationMetrics();
                    this.logger?.trace?.({
                        action: 'goToEndSnap',
                        caller: 'PaginatorLayout:goToEnd',
                        state: this.flow,
                        delta: `beforeTop=${beforeTop.toFixed(1)} -> afterTop=${targetTop.toFixed(1)}, topCut=${clippedTop.topCutPx}px`,
                        result: `${snapReason} (page=${updated.currentPage + 1}/${updated.totalPages})`
                    });
                    return {
                        moved: true,
                        currentPage: updated.currentPage,
                        totalPages: updated.totalPages
                    };
                }
            }
        }

        return res;
    }

    /**
     * 다음 페이지로 이동합니다. 경계에 도달한 경우 moved=false, atBoundary='end'를 반환합니다.
     * - scrolled 스냅 맵 경계에 위치할 때는 snapMap 다음 인덱스로 1:1 이동합니다.
     * - 자유 스크롤·CFI 점프 후 경계 중간일 때는 동적 스냅 및 상단 걸침 보정으로 안전 이동합니다.
     * @param {Object} [options={}]
     * @param {number|null} [options.distance=null] - 세로 모드 명시적 이동 거리(px)
     * @param {boolean} [options.lineSnap=true] - 세로 모드 줄 경계 자동 스냅 사용 여부
     * @param {'instant'|'smooth'} [options.behavior] - 전환 방식
     * @returns {{ moved: boolean, atBoundary: 'end'|null, currentPage: number, totalPages: number }}
     */
    nextPage(options = {}) {
        const stats = this.getPaginationMetrics();
        if (stats.atEnd) {
            this.logger?.trace?.({
                action: 'nextPage',
                caller: 'PaginatorLayout',
                state: this.flow,
                delta: `page=${stats.currentPage + 1}/${stats.totalPages}, pos=${stats.scrollPos.toFixed(1)}/${stats.maxScrollPos.toFixed(1)}px, textBottom=${this._actualContentBottom}px`,
                result: 'atBoundary=end (chapter_handoff)'
            });
            return {
                moved: false,
                atBoundary: 'end',
                currentPage: stats.currentPage,
                totalPages: stats.totalPages
            };
        }

        const behavior = options.behavior || this.transition;
        const scrollBehavior = behavior === 'smooth' ? 'smooth' : 'instant';

        if (this.flow === 'paginated') {
            const res = this.goToPage(stats.currentPage + 1, behavior);
            return { ...res, atBoundary: null };
        }

        const scroller = this.getScrollElement();

        // 사전 계산된 스냅 맵 경계 일치 시 0ms 정밀 이동
        if (this._snapMap && this._snapMap.length > 0 && !options.distance && options.lineSnap !== false) {
            const matched = this.getMatchedSnapPage(stats.scrollPos);
            if (matched) {
                if (matched.index >= this._snapMap.length - 1) {
                    return {
                        moved: false,
                        atBoundary: 'end',
                        currentPage: stats.currentPage,
                        totalPages: stats.totalPages
                    };
                }
                const targetTop = this._snapMap[matched.index + 1].top;
                if (targetTop <= stats.scrollPos + 1) {
                    return {
                        moved: false,
                        atBoundary: 'end',
                        currentPage: stats.currentPage,
                        totalPages: stats.totalPages
                    };
                }
                scroller.scrollTo({ top: targetTop, behavior: scrollBehavior });
                const updated = this.getPaginationMetrics();
                this.logger?.trace?.({
                    action: 'nextPage',
                    caller: 'PaginatorLayout:snapMap',
                    state: this.flow,
                    delta: `pos=${stats.scrollPos.toFixed(1)} -> ${targetTop}px (snapIdx=${matched.index + 1}/${this._snapMap.length})`,
                    result: `moved page=${updated.currentPage + 1}/${updated.totalPages}`
                });
                return {
                    moved: true,
                    atBoundary: null,
                    currentPage: updated.currentPage,
                    totalPages: updated.totalPages
                };
            }
        }

        const lineH = Math.max(12, Number(this.metrics?.exactLineHeightPx || 24));
        if (
            this.metrics &&
            stats.scrollPos + stats.stepSize >= stats.maxScrollPos - Math.max(24, lineH) &&
            !this._hasUnreadContentBelow(this.metrics.pageHeight, Math.max(0, stats.maxScrollPos - stats.scrollPos))
        ) {
            this.logger?.trace?.({
                action: 'nextPage',
                caller: 'PaginatorLayout',
                state: this.flow,
                delta: `page=${stats.currentPage + 1}/${stats.totalPages}, pos=${stats.scrollPos.toFixed(1)}/${stats.maxScrollPos.toFixed(1)}px, textBottom=${this._actualContentBottom}px`,
                result: 'atBoundary=end (no_unread_content_below)'
            });
            return {
                moved: false,
                atBoundary: 'end',
                currentPage: stats.currentPage,
                totalPages: stats.totalPages
            };
        }

        let delta = Number(options.distance || 0);
        let snapReason = 'explicit_distance';
        if (delta <= 0) {
            if (options.lineSnap !== false && this.metrics) {
                const snap = calculateScrolledLineSnapDelta(
                    this.doc,
                    'next',
                    this.metrics.pageHeight,
                    this.metrics.exactLineHeightPx
                );
                delta = snap.distance;
                snapReason = snap.reason;
            } else {
                delta = stats.stepSize;
                snapReason = 'step_size';
            }
        }

        const baseNextTop = Math.min(stats.maxScrollPos, stats.scrollPos + delta);
        let nextTop = (options.lineSnap !== false && !options.distance)
            ? this._alignScrolledTargetTop('next', baseNextTop, stats.scrollPos, stats.maxScrollPos)
            : baseNextTop;
        if (options.lineSnap !== false && !options.distance) {
            nextTop = this._snapMediaChapterTopClip('next', nextTop, stats.scrollPos, stats.maxScrollPos);
        }

        // 보정 후에도 사실상 0px 이동이라면 챕터 경계로 인계하여 헛페이지 정체 차단
        if (nextTop <= stats.scrollPos + 1) {
            this.logger?.trace?.({
                action: 'nextPage',
                caller: 'PaginatorLayout',
                state: this.flow,
                delta: `pos=${stats.scrollPos.toFixed(1)} -> nextTop=${nextTop.toFixed(1)} (delta<=1px), max=${stats.maxScrollPos.toFixed(1)}px, textBottom=${this._actualContentBottom}px`,
                result: 'atBoundary=end (zero_move_guard)'
            });
            return {
                moved: false,
                atBoundary: 'end',
                currentPage: stats.currentPage,
                totalPages: stats.totalPages
            };
        }

        scroller.scrollTo({ top: nextTop, behavior: scrollBehavior });

        const updated = this.getPaginationMetrics();
        this.logger?.trace?.({
            action: 'nextPage',
            caller: 'PaginatorLayout',
            state: this.flow,
            delta: `pos=${stats.scrollPos.toFixed(1)} -> ${nextTop.toFixed(1)}px (+${(nextTop - stats.scrollPos).toFixed(1)}px, reason=${snapReason}), max=${stats.maxScrollPos.toFixed(1)}px, textBottom=${this._actualContentBottom}px`,
            result: `moved page=${updated.currentPage + 1}/${updated.totalPages}`
        });
        return {
            moved: true,
            atBoundary: null,
            currentPage: updated.currentPage,
            totalPages: updated.totalPages
        };
    }

    /**
     * 이전 페이지로 이동합니다. 경계에 도달한 경우 moved=false, atBoundary='start'를 반환합니다.
     * - scrolled 스냅 맵 경계에 위치할 때는 snapMap 이전 인덱스로 대칭 이동합니다.
     * @param {Object} [options={}]
     * @param {number|null} [options.distance=null] - 세로 모드 명시적 이동 거리(px)
     * @param {boolean} [options.lineSnap=true] - 세로 모드 줄 경계 자동 스냅 사용 여부
     * @param {'instant'|'smooth'} [options.behavior] - 전환 방식
     * @returns {{ moved: boolean, atBoundary: 'start'|null, currentPage: number, totalPages: number }}
     */
    prevPage(options = {}) {
        const stats = this.getPaginationMetrics();
        if (stats.atStart) {
            this.logger?.trace?.({
                action: 'prevPage',
                caller: 'PaginatorLayout',
                state: this.flow,
                delta: `page=${stats.currentPage + 1}/${stats.totalPages}, pos=${stats.scrollPos.toFixed(1)}px`,
                result: 'atBoundary=start (chapter_handoff)'
            });
            return {
                moved: false,
                atBoundary: 'start',
                currentPage: stats.currentPage,
                totalPages: stats.totalPages
            };
        }

        const behavior = options.behavior || this.transition;
        const scrollBehavior = behavior === 'smooth' ? 'smooth' : 'instant';

        if (this.flow === 'paginated') {
            const res = this.goToPage(stats.currentPage - 1, behavior);
            return { ...res, atBoundary: null };
        }

        const scroller = this.getScrollElement();

        if (this._snapMap && this._snapMap.length > 0 && !options.distance && options.lineSnap !== false) {
            const matched = this.getMatchedSnapPage(stats.scrollPos);
            if (matched) {
                if (matched.index <= 0) {
                    return {
                        moved: false,
                        atBoundary: 'start',
                        currentPage: stats.currentPage,
                        totalPages: stats.totalPages
                    };
                }
                const targetTop = this._snapMap[matched.index - 1].top;
                scroller.scrollTo({ top: targetTop, behavior: scrollBehavior });
                const updated = this.getPaginationMetrics();
                this.logger?.trace?.({
                    action: 'prevPage',
                    caller: 'PaginatorLayout:snapMap',
                    state: this.flow,
                    delta: `pos=${stats.scrollPos.toFixed(1)} -> ${targetTop}px (snapIdx=${matched.index - 1}/${this._snapMap.length})`,
                    result: `moved page=${updated.currentPage + 1}/${updated.totalPages}`
                });
                return {
                    moved: true,
                    atBoundary: null,
                    currentPage: updated.currentPage,
                    totalPages: updated.totalPages
                };
            }
        }

        let delta = Number(options.distance || 0);
        let snapReason = 'explicit_distance';
        if (delta <= 0) {
            if (options.lineSnap !== false && this.metrics) {
                const snap = calculateScrolledLineSnapDelta(
                    this.doc,
                    'prev',
                    this.metrics.pageHeight,
                    this.metrics.exactLineHeightPx
                );
                delta = snap.distance;
                snapReason = snap.reason;
            } else {
                delta = stats.stepSize;
                snapReason = 'step_size';
            }
        }

        const basePrevTop = Math.max(0, stats.scrollPos - delta);
        let prevTop = (options.lineSnap !== false && !options.distance)
            ? this._alignScrolledTargetTop('prev', basePrevTop, stats.scrollPos, stats.maxScrollPos)
            : basePrevTop;
        if (options.lineSnap !== false && !options.distance) {
            prevTop = this._snapMediaChapterTopClip('prev', prevTop, stats.scrollPos, stats.maxScrollPos);
        }

        scroller.scrollTo({ top: prevTop, behavior: scrollBehavior });

        const updated = this.getPaginationMetrics();
        this.logger?.trace?.({
            action: 'prevPage',
            caller: 'PaginatorLayout',
            state: this.flow,
            delta: `pos=${stats.scrollPos.toFixed(1)} -> ${prevTop.toFixed(1)}px (${(prevTop - stats.scrollPos).toFixed(1)}px, reason=${snapReason}), max=${stats.maxScrollPos.toFixed(1)}px`,
            result: `moved page=${updated.currentPage + 1}/${updated.totalPages}`
        });
        return {
            moved: true,
            atBoundary: null,
            currentPage: updated.currentPage,
            totalPages: updated.totalPages
        };
    }

    /**
     * 픽셀 단위로 부드럽게 또는 즉시 스크롤합니다. (마우스 휠 / 자동 스크롤용)
     * @param {number} deltaPx - 이동할 픽셀 변화량
     * @param {'instant'|'smooth'} [behavior='instant']
     * @returns {{ moved: boolean, atBoundary: 'start'|'end'|null }}
     */
    scrollByPixels(deltaPx, behavior = 'instant') {
        const scroller = this.getScrollElement();
        const stats = this.getPaginationMetrics();
        if (!scroller || !deltaPx) return { moved: false, atBoundary: null };

        if (deltaPx > 0 && stats.atEnd) {
            return { moved: false, atBoundary: 'end' };
        }
        if (deltaPx < 0 && stats.atStart) {
            return { moved: false, atBoundary: 'start' };
        }

        const scrollBehavior = behavior === 'smooth' ? 'smooth' : 'instant';
        if (this.flow === 'paginated') {
            const nextLeft = Math.min(stats.maxScrollPos, Math.max(0, stats.scrollPos + deltaPx));
            scroller.scrollTo({ left: nextLeft, behavior: scrollBehavior });
        } else {
            const nextTop = Math.min(stats.maxScrollPos, Math.max(0, stats.scrollPos + deltaPx));
            scroller.scrollTo({ top: nextTop, behavior: scrollBehavior });
        }
        return { moved: true, atBoundary: null };
    }

    /**
     * 특정 DOM Range 또는 Element가 위치한 페이지/스크롤 좌표로 즉시 이동합니다. (CFI 및 #id 앵커 복원용)
     * @param {Range|Element} target - 이동할 DOM Range 또는 Element
     * @param {'instant'|'smooth'} [behavior='instant']
     * @returns {{ success: boolean, currentPage: number, totalPages: number }}
     */
    scrollToTarget(target, behavior = 'instant') {
        const scroller = this.getScrollElement();
        if (!target || !scroller || !this.metrics) {
            return { success: false, currentPage: 0, totalPages: 1 };
        }

        let rect = null;
        if (typeof target.getBoundingClientRect === 'function') {
            rect = target.getBoundingClientRect();
        } else if (typeof target.getClientRects === 'function') {
            const rects = target.getClientRects();
            rect = rects.length > 0 ? rects[0] : target.getBoundingClientRect();
        }

        if (!rect) return { success: false, currentPage: 0, totalPages: 1 };

        const stats = this.getPaginationMetrics();
        if (this.flow === 'paginated') {
            const absoluteLeft = rect.left + (scroller.scrollLeft || 0);
            const targetPage = Math.min(stats.totalPages - 1, Math.max(0, Math.floor(absoluteLeft / stats.stepSize)));
            const res = this.goToPage(targetPage, behavior);
            return { success: true, currentPage: res.currentPage, totalPages: res.totalPages };
        }

        const absoluteTop = Math.max(0, rect.top + (scroller.scrollTop || 0));
        const clampedTop = Math.min(stats.maxScrollPos, absoluteTop);
        scroller.scrollTo({ top: clampedTop, behavior: behavior === 'smooth' ? 'smooth' : 'instant' });
        const updated = this.getPaginationMetrics();
        return { success: true, currentPage: updated.currentPage, totalPages: updated.totalPages };
    }

    /**
     * 내부 타이머 및 참조를 정리합니다.
     */
    destroy() {
        if (this._scrollEndTimer) {
            clearTimeout(this._scrollEndTimer);
            this._scrollEndTimer = null;
        }
        this._snapMap = null;
        this._hasDocumentMedia = false;
        this._actualContentBottom = 0;
        this.doc = null;
        this.metrics = null;
    }
}