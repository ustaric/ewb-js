/**
 * 📡 EWB 엔진 온디맨드 진단 스냅샷 조합 순수 헬퍼
 * - 🔍 [0% 상시 부하] 호출 시점의 라이브 객체 크기·토큰·Blob URL·타이머 상태만 읽기 전용 집계
 * 파일 경로: web/ewb-js/core/engine/engineDiagnosticsHelper.js
 * @module ewb-js/core/engine/engineDiagnosticsHelper
 */

/**
 * 엔진 내부 리소스(프레임·타이머·Blob URL·옵저버·슬롯 토큰·구간 타이밍) 스냅샷을 읽기 전용으로 조합합니다.
 * @param {Object} params - 엔진 내부 상태 스냅샷 원시 데이터
 * @returns {Object} EngineDiagnosticsSnapshot 객체
 */
export function buildEngineDiagnosticsSnapshot({
    enabled,
    state,
    isDestroyed,
    isSuspended,
    openToken,
    installedModCount,
    eventListeners,
    externalFrames,
    container,
    hasResizeObserver,
    hasResizeTimer,
    ownsBookResources,
    book,
    slots,
    diagTimings
}) {
    const slotSnap = slots?.getDiagnosticsSnapshot?.() || null;
    const resolverStats = (typeof book?.resolver?.getStats === 'function')
        ? book.resolver.getStats()
        : null;

    let listenerCount = 0;
    eventListeners.forEach((set) => {
        listenerCount += set.size;
    });

    let frameBlobCount = 0;
    let frameTimerCount = 0;
    const inspectFrame = (fSnap) => {
        if (!fSnap || fSnap.isDestroyed) return;
        if (fSnap.hasBlobUrl) frameBlobCount++;
        if (fSnap.hasNativeScrollTimer) frameTimerCount++;
        if (fSnap.hasLateImageTimer) frameTimerCount++;
    };
    if (slotSnap?.frames) {
        inspectFrame(slotSnap.frames.prev);
        inspectFrame(slotSnap.frames.current);
        inspectFrame(slotSnap.frames.next);
    }
    for (const extFrame of externalFrames) {
        if (extFrame && !extFrame.isDestroyed) {
            inspectFrame(extFrame.getDiagnosticsSnapshot?.());
        }
    }

    const domIframeCount = (container && typeof container.querySelectorAll === 'function')
        ? container.querySelectorAll('iframe.ewb-chapter-frame').length
        : 0;

    const activeTimerCount = (hasResizeTimer ? 1 : 0)
        + (slotSnap?.activeTimerCount || 0)
        + frameTimerCount;

    const resolverBlobCount = resolverStats ? Number(resolverStats.totalBlobCount || 0) : 0;
    const activeBlobUrlCount = resolverBlobCount + frameBlobCount;

    return {
        enabled,
        state,
        isDestroyed,
        isSuspended,
        openToken,
        installedModCount,
        eventListenerCount: listenerCount,
        externalFrameCount: externalFrames.size,
        domIframeCount,
        hasResizeObserver,
        hasResizeTimer,
        ownsBookResources,
        resolverStats,
        slots: slotSnap,
        activeTimerCount,
        activeBlobUrlCount,
        timings: enabled ? { ...diagTimings } : null
    };
}