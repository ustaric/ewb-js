/**
 * 🖼️ ChapterFrame용 DOM, 대기 타이밍, XHTML 판별, 스타일/iframe 속성 순수 유틸리티
 * - ⏱️ [프레임 안정화 대기] waitTimeout / waitTwoFrames (백그라운드 rAF 스로틀링 120ms 상한 보장)
 * - 🛡️ [XHTML 정밀 판별] 선두 프롤로그와 루트 <html> 태그만 검사해 본문 내 URL 오판 방지
 * - 🎨 [계층 스타일 헬퍼] #ewb-user-style / #ewb-theme-style 순서 보장 주입 및 iframe 박스/가시성/스크롤 속성 동기화
 * 파일 경로: web/ewb-js/core/frame/frameDomUtils.js
 * @module ewb-js/core/frame/frameDomUtils
 */

export const USER_STYLE_ID = 'ewb-user-style';
export const THEME_STYLE_ID = 'ewb-theme-style';

/**
 * 지정된 시간(ms) 후 무조건 resolve되는 안전 타임아웃 프로미스
 * @param {number} ms - 대기 시간(ms)
 * @returns {Promise<'timeout'>}
 */
export function waitTimeout(ms) {
    return new Promise((resolve) => setTimeout(() => resolve('timeout'), ms));
}

/**
 * 2회 requestAnimationFrame 페인트 안정화 대기 (백그라운드 탭 rAF 스로틀링 대비 상한 타임아웃 포함)
 * @param {Window} [win=window] - 대상 Window 객체
 * @param {number} [timeoutMs=120] - 최대 대기 상한(ms)
 * @returns {Promise<void>}
 */
export function waitTwoFrames(win = window, timeoutMs = 120) {
    const raf = (win && typeof win.requestAnimationFrame === 'function')
        ? win.requestAnimationFrame.bind(win)
        : window.requestAnimationFrame.bind(window);
    return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timerId);
            resolve();
        };
        const timerId = setTimeout(finish, timeoutMs);
        try {
            raf(() => raf(finish));
        } catch (e) {
            finish();
        }
    });
}

/**
 * HTML/XHTML 문자열의 선두 프롤로그와 루트 <html> 태그만 검사해 XHTML 여부를 판별합니다.
 * - 본문 텍스트에 포함된 'http://www.w3.org/1999/xhtml' 문자열로 인한 오판을 방지합니다.
 * @param {string} [rawHtml=''] - HTML/XHTML 원문 문자열
 * @returns {boolean} XHTML 여부
 */
export function detectXhtmlDocument(rawHtml = '') {
    const trimmed = String(rawHtml || '').trimStart();
    if (/^(?:<\?xml\b|<!DOCTYPE\s+html[^>]*XHTML)/i.test(trimmed)) {
        return true;
    }
    const withoutPrologue = trimmed.replace(/^(?:<\?xml[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!--[\s\S]*?-->|\s)+/gi, '');
    const htmlTagMatch = /^<html\b([^>]*)>/i.exec(withoutPrologue);
    if (htmlTagMatch && /xmlns\s*=\s*['"]http:\/\/www\.w3\.org\/1999\/xhtml['"]/i.test(htmlTagMatch[1])) {
        return true;
    }
    return false;
}

/**
 * 조판 스냅샷 객체를 읽기 전용 반환용으로 안전 복사합니다.
 * @param {Object|null} snapshot - 원본 스냅샷 객체
 * @returns {Object|null} 복사된 스냅샷 객체
 */
export function cloneLayoutSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    return {
        ...snapshot,
        metrics: snapshot.metrics ? { ...snapshot.metrics } : null,
        pagination: snapshot.pagination ? { ...snapshot.pagination } : null,
        styles: snapshot.styles ? { ...snapshot.styles } : null,
        dom: snapshot.dom ? { ...snapshot.dom } : null,
        clipping: snapshot.clipping ? { ...snapshot.clipping } : null
    };
}

/**
 * iframe 내부 Document head에 지정 ID의 <style> 요소를 생성·갱신합니다.
 * @param {Object} params
 * @param {Document} params.doc - 대상 iframe Document
 * @param {string} params.styleId - 스타일 엘리먼트 ID
 * @param {string} params.cssText - 적용할 CSS 문자열
 * @param {string|null} [params.beforeStyleId=null] - 신규 삽입 시 앞설 기준 스타일 ID
 * @returns {void}
 */
export function applyFrameStyleElement({ doc, styleId, cssText, beforeStyleId = null }) {
    if (!doc) return;
    const head = doc.head || doc.documentElement;
    if (!head) return;

    let styleEl = doc.getElementById(styleId);
    if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = styleId;
        const anchorEl = beforeStyleId ? doc.getElementById(beforeStyleId) : null;
        if (anchorEl) {
            head.insertBefore(styleEl, anchorEl);
        } else {
            head.appendChild(styleEl);
        }
    }
    styleEl.textContent = cssText || '';
}

/**
 * iframe 외곽 박스 크기 및 여백 스타일을 반영합니다. (챕터 스왑 시 즉각 전환을 위해 transition 비활성)
 * @param {HTMLIFrameElement} iframe - 대상 iframe 엘리먼트
 * @param {Object} metrics - 계산된 레이아웃 메트릭
 * @param {Object} [layoutOptions={}] - 레이아웃 옵션 객체
 * @returns {void}
 */
export function applyIframeBoxStyles(iframe, metrics, layoutOptions = {}) {
    if (!iframe || !metrics) return;
    const bgColor = layoutOptions?.backgroundColor || 'transparent';
    Object.assign(iframe.style, {
        position: 'absolute',
        top: `${metrics.paddingTop}px`,
        left: `${metrics.paddingLeft}px`,
        width: `${metrics.contentWidth}px`,
        height: `${metrics.pageHeight}px`,
        border: 'none',
        margin: '0',
        padding: '0',
        background: bgColor,
        boxSizing: 'border-box',
        transition: 'none'
    });
}

/**
 * 활성화(전면 표시) vs 백그라운드 대기 스타일을 동기화합니다. (display: none 미사용)
 * @param {HTMLIFrameElement|null} iframe - 대상 iframe 엘리먼트
 * @param {boolean} active - 활성 여부
 * @returns {void}
 */
export function syncVisibilityStyles(iframe, active) {
    if (!iframe) return;
    if (active) {
        iframe.style.zIndex = '2';
        iframe.style.opacity = '1';
        iframe.style.visibility = 'visible';
        iframe.style.pointerEvents = 'auto';
        iframe.removeAttribute('aria-hidden');
    } else {
        iframe.style.zIndex = '1';
        iframe.style.opacity = '0';
        iframe.style.visibility = 'hidden';
        iframe.style.pointerEvents = 'none';
        iframe.setAttribute('aria-hidden', 'true');
    }
}

/**
 * 현재 flow 모드에 맞춰 iframe의 scrolling 속성을 동기화합니다.
 * @param {HTMLIFrameElement|null} iframe - 대상 iframe 엘리먼트
 * @param {'paginated'|'scrolled'} [flow] - 현재 조판 흐름 모드
 * @param {boolean} [isDestroyed=false] - 프레임 파괴 여부
 * @returns {void}
 */
export function syncScrollingAttribute(iframe, flow, isDestroyed = false) {
    if (!iframe || isDestroyed) return;
    const nextScrolling = flow === 'scrolled' ? 'auto' : 'no';
    if (iframe.getAttribute('scrolling') !== nextScrolling) {
        iframe.setAttribute('scrolling', nextScrolling);
    }
}