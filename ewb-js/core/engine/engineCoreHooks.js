/**
 * 🔌 EWB 엔진 기본 코어 HookBus 핸들러 등록기 (Priority 999)
 * - 🎨 [테마 자동 주입] onFrameMount 시 현재 테마 CSS 반영
 * - 🖼️ [미디어 캐시 추적] onFrameReady 시 챕터별 유효 이미지 포함 여부 캐싱
 * - 🔗 [기본 내부 앵커 처리] onLinkClick 시 상대 경로 해석 후 goTo() 실행
 * - 📱 [네이티브 스크롤 정착] onNativeScrollEnd 시 scrolled 활성 프레임 relocate 발행
 * - 🧹 [외부 프레임 GC] onFrameDestroy 시 외부 추적 프레임 목록에서 제거
 * 파일 경로: web/ewb-js/core/engine/engineCoreHooks.js
 * @module ewb-js/core/engine/engineCoreHooks
 */
import { resolveRelativeHref } from './engineBookNavigationHelper.js';

/**
 * EwbEngine이 기본 제공하는 5대 코어 훅(priority: 999)을 HookBus에 등록합니다.
 * @param {Object} hookBus - HookBus 인스턴스
 * @param {Object} callbacks - 엔진 최소 권한 콜백 묶음
 * @param {() => string} callbacks.getThemeCss - 현재 테마 CSS 반환 함수
 * @param {() => boolean} callbacks.isDestroyed - 엔진 파괴 여부 조회 함수
 * @param {() => boolean} callbacks.isActiveState - 엔진 ACTIVE 상태 여부 조회 함수
 * @param {(spineIndex: number, hasMedia: boolean) => void} callbacks.recordChapterMedia - 챕터 미디어 여부 캐싱 콜백
 * @param {(href: string, options: Object) => any} callbacks.goTo - 내부 링크 이동 함수
 * @param {() => Object|null} callbacks.getCurrentFrame - 현재 활성 프레임 조회 함수
 * @param {() => string} callbacks.getFlow - 현재 조판 흐름('paginated'|'scrolled') 조회 함수
 * @param {(trigger: string, source: string) => Object|null} callbacks.emitRelocate - relocate 발행 함수
 * @param {(frame: Object) => void} callbacks.deleteExternalFrame - 외부 프레임 추적 해제 함수
 * @returns {void}
 */
export function registerDefaultCoreHooks(hookBus, {
    getThemeCss,
    isDestroyed,
    isActiveState,
    recordChapterMedia,
    goTo,
    getCurrentFrame,
    getFlow,
    emitRelocate,
    deleteExternalFrame
}) {
    hookBus.on('onFrameMount', (payload) => {
        if (payload?.frame && typeof payload.frame.setThemeStyle === 'function') {
            payload.frame.setThemeStyle(getThemeCss());
        }
    }, { priority: 999, name: 'ewb-default-theme-injector' });

    hookBus.on('onFrameReady', (payload) => {
        if (isDestroyed() || !payload?.frame || payload.frame.isBaseline) return;
        if (typeof payload.frame.hasMedia === 'function') {
            recordChapterMedia(Number(payload.spineIndex), Boolean(payload.frame.hasMedia()));
        }
    }, { priority: 999, name: 'ewb-media-cache-tracker' });

    hookBus.on('onLinkClick', (payload) => {
        if (!payload || payload.isExternal || !payload.href) return;
        const resolvedHref = resolveRelativeHref(payload.href, payload.chapterHref || '');
        goTo(resolvedHref, { behavior: 'instant', source: 'internalLink' });
        return { handled: true };
    }, { priority: 999, name: 'ewb-default-link-handler' });

    hookBus.on('onNativeScrollEnd', (payload) => {
        if (isDestroyed() || !isActiveState()) return;
        const currentFrame = getCurrentFrame();
        if (!payload?.frame || payload.frame !== currentFrame) return;
        if (getFlow() !== 'scrolled') return;
        emitRelocate('nativeScroll', 'nativeTouch');
    }, { priority: 999, name: 'ewb-native-scroll-relocate' });

    hookBus.on('onFrameDestroy', (payload) => {
        if (payload?.frame) {
            deleteExternalFrame(payload.frame);
        }
    }, { priority: 999, name: 'ewb-external-frame-gc' });
}