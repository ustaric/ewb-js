/**
 * 🎨 EWB 엔진 테마 정규화, 테마 CSS 생성 및 레이아웃 옵션 정규화 순수 유틸리티
 * - 🛡️ [스타일 경계 보호] .tts-reading-highlight 및 .ewb-recovery-placeholder 배경 보호
 * - 📐 [옵션 정규화] 중첩 margins({ top, bottom, left, right }) 및 flow/transition/boolean 옵션 정규화
 * 파일 경로: web/ewb-js/core/engine/engineThemeUtils.js
 * @module ewb-js/core/engine/engineThemeUtils
 */

/**
 * 테마 객체를 내부 상태 규격으로 정규화합니다.
 * @param {Object|null} theme - 외부 전달 테마 객체
 * @param {string} [baseBackgroundColor='transparent'] - 테마 해제 시 복원할 기본 배경색
 * @returns {{ theme: { backgroundColor: string, textColor: string, linkColor: string, selectionColor: string }|null, backgroundColor: string }}
 */
export function normalizeThemeObject(theme, baseBackgroundColor = 'transparent') {
    if (!theme || typeof theme !== 'object' || Object.keys(theme).length === 0) {
        return {
            theme: null,
            backgroundColor: baseBackgroundColor
        };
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

    return {
        theme: hasAny ? normalized : null,
        backgroundColor: normalized.backgroundColor || baseBackgroundColor
    };
}

/**
 * 정규화된 테마 객체를 바탕으로 iframe 주입용 CSS 문자열을 생성합니다.
 * - TTS 형광펜(.tts-reading-highlight) 및 호환 안내 블록(.ewb-recovery-placeholder)의 배경은 보호합니다.
 * @param {{ backgroundColor?: string, textColor?: string, linkColor?: string, selectionColor?: string }|null} theme - 정규화된 테마 객체
 * @returns {string} 테마 CSS 문자열
 */
export function buildThemeCss(theme) {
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
 * 중첩 margins 객체({ top, bottom, left, right })를 포함한 부분 레이아웃 옵션을 정규화합니다.
 * @param {Object} [partial={}] - 부분 레이아웃 옵션
 * @returns {Object} 정규화된 레이아웃 옵션 객체
 */
export function normalizeLayoutOptions(partial = {}) {
    const safePartial = (partial && typeof partial === 'object') ? partial : {};
    const { slotMode, margins, userCss, source, ...rest } = safePartial;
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