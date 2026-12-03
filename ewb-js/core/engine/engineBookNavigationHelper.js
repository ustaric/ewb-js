/**
 * 🧭 EWB 엔진 도서 경로 해석, 목차(TOC) 스파인 역추적 및 본문 검색 순수 헬퍼
 * - 🔗 [경로 해석] 챕터 기준 상대 href 해석 및 book.resolveHref() 우선 매칭
 * - 📑 [목차 역추적] 전체 경로 우선 ➔ 파일명 보조 ➔ 역방향 소유 스파인 탐색
 * - 🔍 [비동기 본문 검색] 비-Blob 원시 HTML 기반 블록 경계 공백 보정 및 챕터당 최대 25건 매칭
 * 파일 경로: web/ewb-js/core/engine/engineBookNavigationHelper.js
 * @module ewb-js/core/engine/engineBookNavigationHelper
 */

/**
 * 챕터 기준 상대 href(`../Text/ch2.xhtml#sec`)를 정규 경로로 해석합니다.
 * @param {string} rawHref - 원본 href 문자열
 * @param {string} [baseHref=''] - 현재 챕터 기준 경로
 * @returns {string} 정규화된 경로 문자열
 */
export function resolveRelativeHref(rawHref, baseHref = '') {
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
 * href 문자열로부터 대상 spineIndex 및 anchorId를 해석합니다.
 * @param {string} rawHref - 대상 href 문자열
 * @param {Object|null} book - 파싱된 Book 객체
 * @param {number|null} [currentSpineIndex=null] - 현재 활성 챕터 인덱스
 * @returns {{ spineIndex: number, anchorId: string }}
 */
export function resolveHrefTarget(rawHref, book, currentSpineIndex = null) {
    const trimmed = String(rawHref || '').trim();
    if (trimmed.startsWith('#')) {
        let anchorId = trimmed.slice(1);
        try { anchorId = decodeURIComponent(anchorId); } catch (e) {}
        return { spineIndex: Math.max(0, Number(currentSpineIndex ?? 0)), anchorId };
    }

    if (typeof book?.resolveHref === 'function') {
        let decodedHref = trimmed;
        try { decodedHref = decodeURIComponent(trimmed); } catch (e) {}
        const resolved = book.resolveHref(trimmed) || book.resolveHref(decodedHref);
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

    const sections = book?.sections || [];
    let idx = sections.findIndex((s) => {
        const secPath = (s.href || '').replace(/^(OEBPS|EPUB|OPS)\//i, '').toLowerCase();
        return secPath === cleanTarget || (filename && secPath.split('/').pop() === filename);
    });

    if (idx < 0 && currentSpineIndex !== null && currentSpineIndex !== undefined) {
        idx = currentSpineIndex;
    }
    return { spineIndex: Math.max(0, idx), anchorId };
}

/**
 * 전체 경로 일치 우선 ➔ 파일명 일치 ➔ 역방향 소유 스파인 탐색 순으로 현재 챕터의 TOC 항목을 찾습니다.
 * @param {Object|null} book - 파싱된 Book 객체
 * @param {number} spineIndex - 대상 챕터 인덱스
 * @returns {Object|null} 매칭된 TOC 항목 또는 null
 */
export function findTocItemForSpine(book, spineIndex) {
    const toc = book?.toc || [];
    const sections = book?.sections || [];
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
 * @param {Object} params
 * @param {string} params.query - 검색어
 * @param {Object|null} params.book - 파싱된 Book 객체
 * @param {Object} params.cfiCodec - CFI 코덱 인스턴스
 * @param {(spineIndex: number) => Promise<string>} params.loadRawHtml - 원시 HTML 로더
 * @param {() => boolean} params.isDestroyed - 엔진 파괴 여부 조회기
 * @yields {{ spineIndex: number, cfi: string, excerpt: string }}
 */
export async function* searchBookSections({ query, book, cfiCodec, loadRawHtml, isDestroyed }) {
    const q = String(query || '').replace(/\s+/g, ' ').trim();
    if (!q || !book?.sections) return;
    const lowerQ = q.toLowerCase();
    const step = Math.max(1, lowerQ.length);

    for (let i = 0; i < book.sections.length; i++) {
        if (isDestroyed()) return;
        const html = await loadRawHtml(i).catch(() => '');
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
                cfi: cfiCodec.buildSectionCfi(i, book),
                excerpt: text.slice(start, end).trim()
            };
            countInChapter++;
            searchFrom = idx + step;
        }
    }
}