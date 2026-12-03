/**
 * 📦 ChapterFrame iframe URL 로드, 웹폰트·이미지 디코딩 대기 및 지연 이미지 재동기화 컴포넌트
 * - 🛡️ [Abort 즉시 해제] 파괴/중단 시 _loadIframeUrl 대기 Promise 및 리스너 즉시 회수
 * - 🖼️ [지연 이미지 재동기화] 타임아웃 이후 로드 완료되는 이미지에 대해 60ms 디바운스 스냅 맵/Spacer 재동기화
 * - ⏱️ [타이머 물리적 결속] lateImageSpacerTimer 생성과 취소를 단일 로더에 결속
 * 파일 경로: web/ewb-js/core/frame/frameResourceLoader.js
 * @module ewb-js/core/frame/frameResourceLoader
 */
import { waitTimeout } from './frameDomUtils.js';

/**
 * ChapterFrame 전용 리소스 로더 및 지연 이미지 대기 컨트롤러를 생성합니다.
 * @param {Object} params
 * @param {number} params.spineIndex - 챕터 인덱스
 * @returns {{
 *   loadIframeUrl: (opts: Object) => Promise<void>,
 *   waitForFontsAndImages: (opts: Object) => Promise<void>,
 *   clearLateTimer: () => void,
 *   hasLateTimer: () => boolean
 * }}
 */
export function createFrameResourceLoader({ spineIndex }) {
    let lateImageSpacerTimer = null;

    /**
     * 대기 중인 지연 이미지 Spacer/스냅 맵 동기화 타이머를 취소합니다.
     * @returns {void}
     */
    function clearLateTimer() {
        if (lateImageSpacerTimer) {
            clearTimeout(lateImageSpacerTimer);
            lateImageSpacerTimer = null;
        }
    }

    /**
     * Blob URL을 iframe에 로드하고 완료 또는 abort까지 대기합니다.
     * @param {Object} params
     * @param {HTMLIFrameElement|null} params.iframe - 대상 iframe 엘리먼트
     * @param {string} params.url - Blob URL
     * @param {AbortSignal} params.signal - 프레임 AbortSignal
     * @param {() => boolean} params.isValidMount - 마운트 토큰 유효성 검증기
     * @returns {Promise<void>}
     */
    function loadIframeUrl({ iframe, url, signal, isValidMount }) {
        return new Promise((resolve, reject) => {
            if (!iframe || !isValidMount() || signal.aborted) {
                reject(new Error('Invalid mount state'));
                return;
            }

            let settled = false;
            const cleanup = () => {
                iframe?.removeEventListener('load', onLoad);
                iframe?.removeEventListener('error', onError);
                signal.removeEventListener('abort', onAbort);
            };
            const onLoad = () => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve();
            };
            const onError = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error(`Failed to load iframe blob for spine ${spineIndex}`));
            };
            const onAbort = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error(`Aborted iframe load for spine ${spineIndex}`));
            };

            signal.addEventListener('abort', onAbort, { once: true });
            iframe.addEventListener('load', onLoad, { once: true });
            iframe.addEventListener('error', onError, { once: true });
            iframe.src = url;
        });
    }

    /**
     * 문서 내 웹폰트 및 이미지 디코딩 완료를 유한 시간 내에 대기하고,
     * 타임아웃 이후 늦게 완료되는 이미지에 대해서는 60ms 디바운스 재동기화 콜백을 예약합니다.
     * @param {Object} params
     * @param {Document|null} params.doc - 대상 iframe Document
     * @param {AbortSignal} params.signal - 프레임 AbortSignal
     * @param {() => boolean} params.isValidMount - 현재 마운트 유효성 검증기
     * @param {boolean} params.isBaseline - Baseline 계측 프레임 여부
     * @param {() => void} params.onLateImageSettled - 지연 이미지 정착 후 실행할 재동기화 콜백
     * @returns {Promise<void>}
     */
    async function waitForFontsAndImages({ doc, signal, isValidMount, isBaseline, onLateImageSettled }) {
        if (!doc || !isValidMount()) return;

        if (doc.fonts && doc.fonts.ready) {
            await Promise.race([
                doc.fonts.ready.catch(() => {}),
                waitTimeout(400)
            ]);
            if (!isValidMount()) return;
        }

        const imgs = Array.from(doc.querySelectorAll('img'));
        if (imgs.length > 0) {
            const imgPromises = imgs.slice(0, 32).map((img) => {
                if (img.complete) {
                    return typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve();
                }
                return new Promise((res) => {
                    img.addEventListener('load', res, { once: true, signal });
                    img.addEventListener('error', res, { once: true, signal });
                });
            });
            await Promise.race([Promise.all(imgPromises), waitTimeout(500)]);
            if (!isValidMount()) return;

            if (!isBaseline) {
                const pendingImgs = imgs.filter((img) => !img.complete);
                if (pendingImgs.length > 0) {
                    const scheduleLateSpacerSync = () => {
                        if (!isValidMount()) return;
                        clearLateTimer();
                        lateImageSpacerTimer = setTimeout(() => {
                            lateImageSpacerTimer = null;
                            onLateImageSettled();
                        }, 60);
                    };
                    for (const pImg of pendingImgs) {
                        pImg.addEventListener('load', scheduleLateSpacerSync, {
                            once: true,
                            signal
                        });
                    }
                }
            }
        }
    }

    return {
        loadIframeUrl,
        waitForFontsAndImages,
        clearLateTimer,
        hasLateTimer: () => Boolean(lateImageSpacerTimer)
    };
}