/**
 * 🔗 EWB 엔진 리소스 경로 해석 및 Blob URL 수명주기 관리자 (ResourceResolver)
 * - 🖼️ [멀티 리소스 치환] img, svg image(href/xlink:href), link stylesheet, inline style, media src 대응
 * - 🎨 [CSS 재귀 해석] @import 및 url(...) 내부 상대 경로를 해당 CSS 파일 위치 기준으로 정확히 치환
 * - 🧹 [단일 캐시 & 일괄 GC] 동일 zipPath는 Blob URL 1회 생성 후 공유하며 dispose() 시 전부 revoke
 * 파일 경로: web/ewb-js/parser/ResourceResolver.js
 * @module ewb-js/parser/ResourceResolver
 */

import { resolveRelativeZipPath } from './ZipReader.js';

const EXTERNAL_OR_SPECIAL_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const EXTERNAL_NETWORK_SCHEME = /^(?:https?:|\/\/)/i;
const DANGEROUS_RESOURCE_SCHEME = /^(?:javascript:|vbscript:|data:\s*(?:text\/html|application\/xhtml\+xml|text\/javascript|application\/javascript))/i;
const DANGEROUS_EMBED_DATA_SCHEME = /^data:\s*image\/svg\+xml/i;
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/**
 * EPUB 내부 리소스 Blob URL 변환 및 해제 관리 클래스
 */
export class ResourceResolver {
    /**
     * @param {Object} options
     * @param {import('./ZipReader.js').ZipReader} options.zipReader - ZIP 리더 인스턴스
     * @param {Object|null} [options.logger=null] - EngineLogger 인스턴스
     * @param {boolean} [options.blockExternalUrls=false] - http(s):// 및 위험 스킴 리소스 차단 여부
     * @param {boolean} [options.handleMissingResources=false] - ZIP 내 누락 리소스 마킹 및 안전한 정리 여부
     * @param {Function|null} [options.onUnresolvedResource=null] - 미해결/차단 리소스 알림 콜백
     */
    constructor({
        zipReader,
        logger = null,
        blockExternalUrls = false,
        handleMissingResources = false,
        onUnresolvedResource = null
    }) {
        if (!zipReader) {
            throw new Error('ResourceResolver requires a ZipReader instance.');
        }
        this.zip = zipReader;
        this._log = logger?.child ? logger.child('ResourceResolver') : null;
        this.blockExternalUrls = Boolean(blockExternalUrls);
        this.handleMissingResources = Boolean(handleMissingResources);
        this.onUnresolvedResource = typeof onUnresolvedResource === 'function' ? onUnresolvedResource : null;

        /** @type {Map<string, string>} 정규화된 zipPath -> Blob URL */
        this._blobCache = new Map();

        /** @type {Map<string, string>} CSS zipPath -> 내부 경로가 이미 치환된 CSS Blob URL */
        this._resolvedCssCache = new Map();

        this._isDisposed = false;
    }

    /**
     * 차단 대상 외부 네트워크 또는 위험 스킴 URL인지 판정합니다.
     * @param {string} rawRef
     * @returns {{ blocked: boolean, reason: 'dangerous_scheme'|'external_url'|null }}
     */
    _checkBlockedRef(rawRef) {
        const trimmed = String(rawRef || '').trim();
        if (!trimmed) return { blocked: false, reason: null };
        if (DANGEROUS_RESOURCE_SCHEME.test(trimmed)) {
            return { blocked: true, reason: 'dangerous_scheme' };
        }
        if (this.blockExternalUrls && EXTERNAL_NETWORK_SCHEME.test(trimmed)) {
            return { blocked: true, reason: 'external_url' };
        }
        return { blocked: false, reason: null };
    }

    /**
     * 미해결 또는 차단된 리소스 이벤트를 선택적 콜백으로 통지합니다.
     * @param {string} kind
     * @param {string} rawRef
     * @param {string} chapterZipPath
     */
    _notifyUnresolved(kind, rawRef, chapterZipPath) {
        if (!this.onUnresolvedResource) return;
        try {
            this.onUnresolvedResource({ kind, rawRef, chapterZipPath });
        } catch (e) {}
    }

    /**
     * 특정 ZIP 경로에 대한 Blob URL을 반환합니다. (이미 생성된 경우 캐시 재사용)
     * @param {string} baseFilePath - 기준 파일 경로 (예: 'OEBPS/Text/ch1.xhtml')
     * @param {string} rawRef - 참조 경로 (예: '../Images/cover.jpg')
     * @param {string} [explicitMimeType] - 선택적 MIME 타입
     * @returns {string|null} 생성된 Blob URL 또는 외부/무효 경로 시 null
     */
    getBlobUrl(baseFilePath, rawRef, explicitMimeType) {
        if (this._isDisposed || !rawRef || typeof rawRef !== 'string') return null;

        const trimmed = rawRef.trim();
        if (!trimmed || EXTERNAL_OR_SPECIAL_SCHEME.test(trimmed)) return null;

        const zipPath = resolveRelativeZipPath(baseFilePath, trimmed);
        const resolvedKey = this.zip.resolveEntryKey(zipPath);
        if (!resolvedKey) return null;

        if (this._blobCache.has(resolvedKey)) {
            return this._blobCache.get(resolvedKey);
        }

        const blob = this.zip.readBlob(resolvedKey, explicitMimeType);
        if (!blob) return null;

        const blobUrl = URL.createObjectURL(blob);
        this._blobCache.set(resolvedKey, blobUrl);
        return blobUrl;
    }

    /**
     * CSS 파일 내의 @import와 url(...) 상대 경로를 재귀 치환하고 CSS 전용 Blob URL을 반환합니다.
     * @param {string} baseFilePath - CSS를 참조하는 파일 경로
     * @param {string} rawCssHref - CSS 파일 상대 경로
     * @param {Set<string>} [visitedCssSet=new Set()] - 순환 @import 방지 세트
     * @returns {string|null} 치환된 CSS Blob URL
     */
    resolveStylesheetUrl(baseFilePath, rawCssHref, visitedCssSet = new Set()) {
        if (this._isDisposed || !rawCssHref || EXTERNAL_OR_SPECIAL_SCHEME.test(rawCssHref.trim())) {
            return null;
        }

        const zipPath = resolveRelativeZipPath(baseFilePath, rawCssHref.trim());
        const resolvedKey = this.zip.resolveEntryKey(zipPath);
        if (!resolvedKey) return null;

        if (this._resolvedCssCache.has(resolvedKey)) {
            return this._resolvedCssCache.get(resolvedKey);
        }

        if (visitedCssSet.has(resolvedKey)) {
            this._log?.warn?.(`순환 CSS @import 감지 및 차단: '${resolvedKey}'`);
            return null;
        }

        const cssText = this.zip.readText(resolvedKey);
        if (cssText === null) return null;

        visitedCssSet.add(resolvedKey);
        const transformedCss = this.rewriteCssText(cssText, resolvedKey, visitedCssSet);
        visitedCssSet.delete(resolvedKey);

        const cssBlob = new Blob([transformedCss], { type: 'text/css' });
        const cssBlobUrl = URL.createObjectURL(cssBlob);
        this._resolvedCssCache.set(resolvedKey, cssBlobUrl);
        return cssBlobUrl;
    }

    /**
     * CSS 텍스트 내의 @import 및 url(...) 참조를 치환하며 선택적으로 차단/누락 통계를 누적합니다.
     * @param {string} cssText
     * @param {string} cssFilePath
     * @param {Set<string>} [visitedCssSet=new Set()]
     * @param {{ blockedExternalCount: number, missingResourceCount: number }|null} [stats=null]
     * @returns {string}
     * @private
     */
    _rewriteCssTextWithStats(cssText, cssFilePath, visitedCssSet = new Set(), stats = null) {
        if (!cssText || typeof cssText !== 'string' || this._isDisposed) return cssText || '';

        // 1. @import url("...") 또는 @import "..." 처리
        let output = cssText.replace(
            /@import\s+(?:url\(\s*(['"]?)([^)'"]+)\1\s*\)|(['"])([^'"]+)\3)([^;]*);/gi,
            (fullMatch, _q1, urlHref, _q2, strHref, mediaRest) => {
                const targetHref = (urlHref || strHref || '').trim();
                const blockCheck = this._checkBlockedRef(targetHref);
                if (blockCheck.blocked) {
                    if (stats) stats.blockedExternalCount++;
                    this._notifyUnresolved(blockCheck.reason, targetHref, cssFilePath);
                    return '/* [EWB blocked external @import] */';
                }
                if (!targetHref || EXTERNAL_OR_SPECIAL_SCHEME.test(targetHref)) {
                    return fullMatch;
                }
                const resolvedUrl = this.resolveStylesheetUrl(cssFilePath, targetHref, visitedCssSet);
                if (!resolvedUrl) {
                    if (this.handleMissingResources) {
                        if (stats) stats.missingResourceCount++;
                        this._notifyUnresolved('missing_css_import', targetHref, cssFilePath);
                        return '/* [EWB missing @import] */';
                    }
                    return fullMatch;
                }
                return `@import url("${resolvedUrl}")${mediaRest || ''};`;
            }
        );

        // 2. 일반 url(...) (폰트, 배경 이미지 등) 처리
        output = output.replace(
            /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi,
            (fullMatch, _quote, rawUrl) => {
                const trimmed = (rawUrl || '').trim();
                const blockCheck = this._checkBlockedRef(trimmed);
                if (blockCheck.blocked) {
                    if (stats) stats.blockedExternalCount++;
                    this._notifyUnresolved(blockCheck.reason, trimmed, cssFilePath);
                    return 'url("data:,")';
                }
                if (!trimmed || EXTERNAL_OR_SPECIAL_SCHEME.test(trimmed)) {
                    return fullMatch;
                }
                const blobUrl = this.getBlobUrl(cssFilePath, trimmed);
                if (!blobUrl && this.handleMissingResources) {
                    if (stats) stats.missingResourceCount++;
                    this._notifyUnresolved('missing_css_url', trimmed, cssFilePath);
                    return 'url("data:,")';
                }
                return blobUrl ? `url("${blobUrl}")` : fullMatch;
            }
        );

        return output;
    }

    /**
     * CSS 텍스트 내의 @import 및 url(...) 참조를 Blob URL로 치환합니다.
     * @param {string} cssText - 원본 CSS 문자열
     * @param {string} cssFilePath - 해당 CSS(또는 인라인 스타일 문서)의 ZIP 기준 경로
     * @param {Set<string>} [visitedCssSet=new Set()] - 순환 참조 방지 세트
     * @returns {string} 치환된 CSS 문자열
     */
    rewriteCssText(cssText, cssFilePath, visitedCssSet = new Set()) {
        return this._rewriteCssTextWithStats(cssText, cssFilePath, visitedCssSet, null);
    }

    /**
     * 파싱된 챕터 Document(또는 Element) 내부의 모든 상대 경로 리소스를 Blob URL로 치환합니다.
     * @param {Document} doc - 챕터 Document 객체
     * @param {string} chapterZipPath - 해당 챕터 XHTML의 ZIP 내부 경로
     * @returns {{ rewrittenCount: number, blockedExternalCount: number, missingResourceCount: number }} 치환된 항목 수 통계
     */
    resolveDocumentResources(doc, chapterZipPath) {
        if (!doc || this._isDisposed) {
            return { rewrittenCount: 0, blockedExternalCount: 0, missingResourceCount: 0 };
        }

        let rewrittenCount = 0;
        let blockedExternalCount = 0;
        let missingResourceCount = 0;

        // 1. <link rel="stylesheet" href="..."> & icon 등
        const links = doc.querySelectorAll('link[href]');
        for (const linkEl of links) {
            const rel = (linkEl.getAttribute('rel') || '').toLowerCase();
            const rawHref = linkEl.getAttribute('href');
            const trimmedHref = (rawHref || '').trim();
            const blockCheck = this._checkBlockedRef(trimmedHref);
            if (blockCheck.blocked) {
                linkEl.setAttribute('data-ewb-blocked-href', rawHref);
                linkEl.removeAttribute('href');
                linkEl.disabled = true;
                blockedExternalCount++;
                this._notifyUnresolved(blockCheck.reason, rawHref, chapterZipPath);
                continue;
            }
            if (!trimmedHref || EXTERNAL_OR_SPECIAL_SCHEME.test(trimmedHref)) continue;

            const blobUrl = rel.includes('stylesheet')
                ? this.resolveStylesheetUrl(chapterZipPath, rawHref)
                : this.getBlobUrl(chapterZipPath, rawHref);

            if (blobUrl) {
                linkEl.setAttribute('data-ewb-raw-href', rawHref);
                linkEl.setAttribute('href', blobUrl);
                rewrittenCount++;
            } else if (this.handleMissingResources) {
                linkEl.setAttribute('data-ewb-raw-href', rawHref);
                linkEl.setAttribute('data-ewb-missing-resource', 'true');
                linkEl.removeAttribute('href');
                linkEl.disabled = true;
                missingResourceCount++;
                this._notifyUnresolved('missing_link', rawHref, chapterZipPath);
            }
        }

        // 2. <style> 태그 내부 CSS url(...) 및 @import 치환 (대소문자 무관)
        const styleTags = doc.querySelectorAll('style');
        for (const styleTag of styleTags) {
            const rawCss = styleTag.textContent || '';
            if (/url\s*\(|@import/i.test(rawCss)) {
                const cssStats = { blockedExternalCount: 0, missingResourceCount: 0 };
                const rewrittenCss = this._rewriteCssTextWithStats(rawCss, chapterZipPath, new Set(), cssStats);
                blockedExternalCount += cssStats.blockedExternalCount;
                missingResourceCount += cssStats.missingResourceCount;
                if (rewrittenCss !== rawCss) {
                    styleTag.textContent = rewrittenCss;
                    rewrittenCount++;
                }
            }
        }

        // 3. 인라인 style="..." 속성 내 url(...) 치환 (대소문자 무관)
        const inlineStyledEls = doc.querySelectorAll('[style]');
        for (const el of inlineStyledEls) {
            const rawStyle = el.getAttribute('style') || '';
            if (!/url\s*\(/i.test(rawStyle)) continue;
            const cssStats = { blockedExternalCount: 0, missingResourceCount: 0 };
            const rewrittenStyle = this._rewriteCssTextWithStats(rawStyle, chapterZipPath, new Set(), cssStats);
            blockedExternalCount += cssStats.blockedExternalCount;
            missingResourceCount += cssStats.missingResourceCount;
            if (rewrittenStyle !== rawStyle) {
                el.setAttribute('style', rewrittenStyle);
                rewrittenCount++;
            }
        }

        // 4. [src] & [srcset] 속성 (img, audio, video, source, track, embed)
        const srcElements = doc.querySelectorAll('img[src], audio[src], video[src], source[src], track[src], embed[src]');
        for (const el of srcElements) {
            const rawSrc = el.getAttribute('src');
            const trimmedSrc = (rawSrc || '').trim();
            const isEmbedOrObj = el.tagName?.toLowerCase() === 'embed';
            const blockCheck = (isEmbedOrObj && DANGEROUS_EMBED_DATA_SCHEME.test(trimmedSrc))
                ? { blocked: true, reason: 'dangerous_scheme' }
                : this._checkBlockedRef(trimmedSrc);
            if (blockCheck.blocked) {
                el.setAttribute('data-ewb-blocked-src', rawSrc);
                el.removeAttribute('src');
                blockedExternalCount++;
                this._notifyUnresolved(blockCheck.reason, rawSrc, chapterZipPath);
                continue;
            }
            if (!trimmedSrc || EXTERNAL_OR_SPECIAL_SCHEME.test(trimmedSrc)) continue;
            const blobUrl = this.getBlobUrl(chapterZipPath, rawSrc);
            if (blobUrl) {
                el.setAttribute('data-ewb-raw-src', rawSrc);
                el.setAttribute('src', blobUrl);
                rewrittenCount++;
            } else if (this.handleMissingResources) {
                el.setAttribute('data-ewb-raw-src', rawSrc);
                el.setAttribute('data-ewb-missing-resource', 'true');
                el.removeAttribute('src');
                if (el.tagName?.toLowerCase() === 'img' && !el.getAttribute('alt')) {
                    el.setAttribute('alt', '누락된 이미지');
                }
                missingResourceCount++;
                this._notifyUnresolved('missing_media', rawSrc, chapterZipPath);
            }
        }

        // 4-1. img[srcset], source[srcset] 내 외부 URL 차단 및 내부 경로 Blob URL 치환 (data: URI 내부 쉼표 보존)
        const srcsetElements = doc.querySelectorAll('img[srcset], source[srcset]');
        for (const el of srcsetElements) {
            const rawSrcset = el.getAttribute('srcset') || '';
            if (!rawSrcset.trim()) continue;
            const candidates = [];
            const srcsetRegex = /(?:^|,)\s*(data:[^\s,]+,[^\s]+|[^\s,]+)(?:\s+([^,]+?))?(?=\s*(?:,|$))/gi;
            let match;
            while ((match = srcsetRegex.exec(rawSrcset)) !== null) {
                candidates.push({
                    refUrl: (match[1] || '').trim(),
                    descriptor: (match[2] || '').trim()
                });
            }
            const rewrittenParts = [];
            let changed = false;

            for (const { refUrl, descriptor } of candidates) {
                if (!refUrl) continue;
                const blockCheck = this._checkBlockedRef(refUrl);
                if (blockCheck.blocked) {
                    blockedExternalCount++;
                    changed = true;
                    this._notifyUnresolved(blockCheck.reason, refUrl, chapterZipPath);
                    continue;
                }
                if (EXTERNAL_OR_SPECIAL_SCHEME.test(refUrl)) {
                    rewrittenParts.push(descriptor ? `${refUrl} ${descriptor}` : refUrl);
                    continue;
                }
                const blobUrl = this.getBlobUrl(chapterZipPath, refUrl);
                if (blobUrl) {
                    rewrittenParts.push(descriptor ? `${blobUrl} ${descriptor}` : blobUrl);
                    changed = true;
                    rewrittenCount++;
                } else if (this.handleMissingResources) {
                    missingResourceCount++;
                    changed = true;
                    this._notifyUnresolved('missing_srcset', refUrl, chapterZipPath);
                } else {
                    rewrittenParts.push(descriptor ? `${refUrl} ${descriptor}` : refUrl);
                }
            }

            if (changed) {
                el.setAttribute('data-ewb-raw-srcset', rawSrcset);
                if (rewrittenParts.length > 0) {
                    el.setAttribute('srcset', rewrittenParts.join(', '));
                } else {
                    el.removeAttribute('srcset');
                }
            }
        }

        // 5. <video poster="..."> & <object data="...">
        const posterEls = doc.querySelectorAll('video[poster]');
        for (const el of posterEls) {
            const rawPoster = el.getAttribute('poster');
            const blockCheck = this._checkBlockedRef(rawPoster);
            if (blockCheck.blocked) {
                el.setAttribute('data-ewb-blocked-poster', rawPoster);
                el.removeAttribute('poster');
                blockedExternalCount++;
                this._notifyUnresolved(blockCheck.reason, rawPoster, chapterZipPath);
                continue;
            }
            if (!rawPoster || EXTERNAL_OR_SPECIAL_SCHEME.test(rawPoster.trim())) continue;
            const blobUrl = this.getBlobUrl(chapterZipPath, rawPoster);
            if (blobUrl) {
                el.setAttribute('poster', blobUrl);
                rewrittenCount++;
            } else if (this.handleMissingResources) {
                el.setAttribute('data-ewb-missing-resource', 'true');
                el.removeAttribute('poster');
                missingResourceCount++;
                this._notifyUnresolved('missing_poster', rawPoster, chapterZipPath);
            }
        }

        const objectEls = doc.querySelectorAll('object[data]');
        for (const el of objectEls) {
            const rawData = el.getAttribute('data');
            const blockCheck = DANGEROUS_EMBED_DATA_SCHEME.test((rawData || '').trim())
                ? { blocked: true, reason: 'dangerous_scheme' }
                : this._checkBlockedRef(rawData);
            if (blockCheck.blocked) {
                el.setAttribute('data-ewb-blocked-data', rawData);
                el.removeAttribute('data');
                blockedExternalCount++;
                this._notifyUnresolved(blockCheck.reason, rawData, chapterZipPath);
                continue;
            }
            if (!rawData || EXTERNAL_OR_SPECIAL_SCHEME.test(rawData.trim())) continue;
            const blobUrl = this.getBlobUrl(chapterZipPath, rawData);
            if (blobUrl) {
                el.setAttribute('data', blobUrl);
                rewrittenCount++;
            } else if (this.handleMissingResources) {
                el.setAttribute('data-ewb-missing-resource', 'true');
                el.removeAttribute('data');
                missingResourceCount++;
                this._notifyUnresolved('missing_object', rawData, chapterZipPath);
            }
        }

        // 6. SVG <image>, <use>, <feImage>의 href / xlink:href 처리 (외부 URL·위험 스킴 차단 및 내부 리소스 치환)
        const svgRefEls = doc.querySelectorAll('image, use, feImage, feimage');
        for (const svgEl of svgRefEls) {
            const hasHref = svgEl.hasAttribute('href');
            const hasXlinkAttr = svgEl.hasAttribute('xlink:href');
            const hasXlinkNs = typeof svgEl.hasAttributeNS === 'function' && svgEl.hasAttributeNS(XLINK_NS, 'href');
            if (!hasHref && !hasXlinkAttr && !hasXlinkNs) continue;

            const rawHref = (hasHref ? svgEl.getAttribute('href') : null)
                || (hasXlinkAttr ? svgEl.getAttribute('xlink:href') : null)
                || (hasXlinkNs ? svgEl.getAttributeNS(XLINK_NS, 'href') : null)
                || '';
            const trimmedHref = rawHref.trim();

            const clearSvgRefs = () => {
                svgEl.removeAttribute('href');
                svgEl.removeAttribute('xlink:href');
                if (typeof svgEl.removeAttributeNS === 'function') {
                    try { svgEl.removeAttributeNS(XLINK_NS, 'href'); } catch (e) {}
                }
            };

            const blockCheck = this._checkBlockedRef(trimmedHref);
            if (blockCheck.blocked) {
                svgEl.setAttribute('data-ewb-blocked-href', rawHref);
                clearSvgRefs();
                blockedExternalCount++;
                this._notifyUnresolved(blockCheck.reason, rawHref, chapterZipPath);
                continue;
            }
            if (!trimmedHref || EXTERNAL_OR_SPECIAL_SCHEME.test(trimmedHref)) continue;
            const blobUrl = this.getBlobUrl(chapterZipPath, rawHref);
            if (blobUrl) {
                if (hasHref || (!hasXlinkAttr && !hasXlinkNs)) {
                    svgEl.setAttribute('href', blobUrl);
                }
                if (hasXlinkAttr) {
                    svgEl.setAttribute('xlink:href', blobUrl);
                }
                if (hasXlinkNs && typeof svgEl.setAttributeNS === 'function') {
                    try { svgEl.setAttributeNS(XLINK_NS, 'xlink:href', blobUrl); } catch (e) {}
                }
                rewrittenCount++;
            } else if (this.handleMissingResources) {
                svgEl.setAttribute('data-ewb-raw-href', rawHref);
                svgEl.setAttribute('data-ewb-missing-resource', 'true');
                clearSvgRefs();
                missingResourceCount++;
                this._notifyUnresolved('missing_svg_ref', rawHref, chapterZipPath);
            }
        }

        // 7. 내부 앵커 <a href="...">는 Blob URL로 바꾸지 않고 해석된 ZIP 경로만 보존 (단, 위험 스킴은 차단)
        const anchorEls = doc.querySelectorAll('a[href]');
        for (const aEl of anchorEls) {
            const rawHref = aEl.getAttribute('href');
            const trimmedHref = (rawHref || '').trim();
            if (trimmedHref && DANGEROUS_RESOURCE_SCHEME.test(trimmedHref)) {
                aEl.setAttribute('data-ewb-blocked-href', rawHref);
                aEl.setAttribute('href', '#');
                blockedExternalCount++;
                this._notifyUnresolved('dangerous_scheme', rawHref, chapterZipPath);
                continue;
            }
            if (!trimmedHref || EXTERNAL_OR_SPECIAL_SCHEME.test(trimmedHref)) continue;
            const hashIdx = rawHref.indexOf('#');
            const filePart = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
            const hashPart = hashIdx >= 0 ? rawHref.slice(hashIdx) : '';
            const resolvedTarget = resolveRelativeZipPath(chapterZipPath, filePart) + hashPart;
            aEl.setAttribute('data-ewb-href', resolvedTarget);
        }

        return { rewrittenCount, blockedExternalCount, missingResourceCount };
    }

    /**
     * 현재 보유 중인 Blob URL 캐시 통계 및 해제 여부를 읽기 전용으로 반환합니다.
     * @returns {{ blobCount: number, cssBlobCount: number, totalBlobCount: number, isDisposed: boolean }}
     */
    getStats() {
        return {
            blobCount: this._blobCache.size,
            cssBlobCount: this._resolvedCssCache.size,
            totalBlobCount: this._blobCache.size + this._resolvedCssCache.size,
            isDisposed: this._isDisposed
        };
    }

    /**
     * 생성된 모든 Blob URL을 즉시 revoke하고 캐시를 초기화합니다.
     */
    dispose() {
        if (this._isDisposed) return;
        this._isDisposed = true;

        let revokedCount = 0;
        for (const url of this._blobCache.values()) {
            try {
                URL.revokeObjectURL(url);
                revokedCount++;
            } catch (e) {}
        }
        for (const url of this._resolvedCssCache.values()) {
            try {
                URL.revokeObjectURL(url);
                revokedCount++;
            } catch (e) {}
        }

        this._blobCache.clear();
        this._resolvedCssCache.clear();

        this._log?.trace?.({
            action: '리소스 Blob URL 일괄 회수',
            caller: 'ResourceResolver.dispose',
            state: 'DISPOSED',
            delta: `revoked=${revokedCount}`,
            result: 'gc_complete'
        });
    }
}