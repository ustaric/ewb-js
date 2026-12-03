/**
 * 🪟 단일(single) / 트리플(triple) 슬롯 선택 내장 및 0ms 챕터 전환 컨트롤러 (SlotController)
 * - 🎛️ [모드 선택 내장] slotMode: 'single' | 'triple' 옵션으로 경량 1슬롯과 3챕터 사전 대기 자유 전환
 * - ⚡ [0ms 무중단 전환] 대기 중인 Frame이 READY면 DOM 이동 없이 활성화/비활성화 포인터만 스왑
 * - 🎯 [진입 위치 지정] moveChapter(direction, { initialPosition })로 챕터 점프('start')와 페이지 경계 넘김('end') 구분
 * - ⏸️ [절전 프리로드 중단/재개] pausePreload() 시 프리로드 예약·진행 중단 및 대기 슬롯(prev/next) 일괄 해제, resumePreload()로 재개
 * - 🛡️ [연타·레이스 방어] _transitionToken 전환 락 격리, _sessionToken 세대 대조, _promotingFrame 보호, FAILED 프레임 재사용 차단
 * - 🧹 [슬라이딩 GC] 지나간 원거리 슬롯(현재±2 이상)은 유휴 시간에 안전 해제해 메모리 3챕터 이하 유지
 * - 🔬 [온디맨드 진단 스냅샷] diagnostics 활성 시에만 토큰 경합·프리로드 실패 카운터 기록, OFF 시 Pull 스냅샷 외 오버헤드 0%
 * - 📋 [슬롯/프리로드 추적] setSlotMode, mountChapter, moveChapter, pausePreload, resumePreload, scheduleAdjacentPreload 전 구간 4대 컨텍스트 trace 탑재
 * 파일 경로: web/ewb-js/core/SlotController.js
 * @module ewb-js/core/SlotController
 */

import { ChapterFrame, FrameState } from './ChapterFrame.js';

/**
 * 슬롯 생성·전환·프리로드 생명주기를 관리하는 컨트롤러
 */
export class SlotController {
    /**
     * @param {Object} options
     * @param {HTMLElement} options.container - 뷰어 마운트 컨테이너
     * @param {'single'|'triple'} [options.slotMode='triple'] - 슬롯 동작 방식
     * @param {(spineIndex: number) => (string|Promise<string>)} options.loadChapterHtml - 챕터 HTML 공급자
     * @param {(spineIndex: number) => string} [options.getSectionHref] - 챕터 href 조회기
     * @param {() => number} options.getSpineCount - 전체 챕터 수 조회기
     * @param {() => Object} options.getLayoutOptions - 현재 레이아웃 설정 조회기
     * @param {() => string} options.getUserCss - 현재 사용자 스타일 CSS 조회기
     * @param {() => boolean} [options.canPreload] - 프리로드 파이프라인 실행 허용 여부 조회기
     * @param {boolean} [options.diagnostics=false] - 온디맨드 진단 모드 활성 여부
     * @param {(payload: Object) => void|null} [options.onDiagnosticsEvent=null] - 진단 이벤트 중계 콜백
     * @param {Object|null} [options.hookBus=null] - HookBus 중계소
     * @param {Object|null} [options.logger=null] - EngineLogger 또는 child 로거
     */
    constructor(options = {}) {
        this.container = options.container;
        this.slotMode = options.slotMode === 'single' ? 'single' : 'triple';
        this.loadChapterHtml = options.loadChapterHtml;
        this.getSectionHref = options.getSectionHref || (() => '');
        this.getSpineCount = options.getSpineCount || (() => 0);
        this.getLayoutOptions = options.getLayoutOptions || (() => ({}));
        this.getUserCss = options.getUserCss || (() => '');
        this.canPreload = typeof options.canPreload === 'function' ? options.canPreload : (() => true);
        this.hookBus = options.hookBus || null;
        this.logger = options.logger || null;

        this._diagnosticsEnabled = Boolean(options.diagnostics);
        this._onDiagnosticsEvent = typeof options.onDiagnosticsEvent === 'function'
            ? options.onDiagnosticsEvent
            : null;
        this._diagCounters = {
            staleSessionDrops: 0,
            stalePreloadAborts: 0,
            transitionLockSkips: 0,
            preloadFailCount: 0
        };

        /** @type {ChapterFrame|null} */
        this.prevFrame = null;
        /** @type {ChapterFrame|null} */
        this.currentFrame = null;
        /** @type {ChapterFrame|null} */
        this.nextFrame = null;

        this._sessionToken = 0;
        this._preloadToken = 0;
        this._transitionToken = 0;
        this._promotingFrame = null;
        this._preloadTimer = null;
        this._isIdleCallback = false;
        this._isTransitioning = false;
        this._isDestroyed = false;
    }

    /**
     * 진단 모드 활성 시에만 내부 슬롯 경합 카운터 및 진단 이벤트를 기록합니다.
     * @param {string} kind
     * @param {Object} [detail={}]
     * @private
     */
    _emitDiag(kind, detail = {}) {
        if (!this._diagnosticsEnabled) return;
        if (kind === 'staleSessionDrop') this._diagCounters.staleSessionDrops++;
        else if (kind === 'stalePreloadAbort') this._diagCounters.stalePreloadAborts++;
        else if (kind === 'transitionLockSkip') this._diagCounters.transitionLockSkips++;
        else if (kind === 'preloadFail') this._diagCounters.preloadFailCount++;

        if (this._onDiagnosticsEvent) {
            try {
                this._onDiagnosticsEvent({ kind, ...detail });
            } catch (e) {}
        }
    }

    /**
     * 슬롯 컨트롤러 및 보유 프레임의 온디맨드 진단 모드를 전환합니다.
     * @param {boolean} enabled
     */
    setDiagnosticsEnabled(enabled) {
        const next = Boolean(enabled);
        if (next && !this._diagnosticsEnabled) {
            this.resetDiagnosticsStats();
        }
        this._diagnosticsEnabled = next;
        this.forEachFrame((frame) => {
            frame.setDiagnosticsEnabled?.(next);
        });
    }

    /**
     * 누적된 슬롯 경합 카운터를 초기화합니다.
     */
    resetDiagnosticsStats() {
        this._diagCounters.staleSessionDrops = 0;
        this._diagCounters.stalePreloadAborts = 0;
        this._diagCounters.transitionLockSkips = 0;
        this._diagCounters.preloadFailCount = 0;
    }

    /**
     * 현재 슬롯·타이머·프레임·경합 카운터 스냅샷을 읽기 전용으로 반환합니다.
     * @returns {Object}
     */
    getDiagnosticsSnapshot() {
        return {
            slotMode: this.slotMode,
            isTransitioning: this._isTransitioning,
            hasPromotingFrame: Boolean(this._promotingFrame),
            hasPreloadTimer: Boolean(this._preloadTimer),
            activeTimerCount: this._preloadTimer ? 1 : 0,
            sessionToken: this._sessionToken,
            preloadToken: this._preloadToken,
            transitionToken: this._transitionToken,
            frames: {
                prev: this.prevFrame?.getDiagnosticsSnapshot?.() || null,
                current: this.currentFrame?.getDiagnosticsSnapshot?.() || null,
                next: this.nextFrame?.getDiagnosticsSnapshot?.() || null
            },
            counters: { ...this._diagCounters }
        };
    }

    /**
     * 현재 슬롯 모드가 triple이고 외부(엔진) 상태가 프리로드 실행을 허용하는지 판별합니다.
     * @private
     * @returns {boolean}
     */
    _canSchedulePreload() {
        if (this._isDestroyed || this.slotMode !== 'triple') return false;
        try {
            return Boolean(this.canPreload());
        } catch (e) {
            return false;
        }
    }

    /**
     * 실행 중 슬롯 모드를 변경합니다. ('single' 전환 시 대기 슬롯 및 진행 중 프리로드 즉시 소독)
     * @param {'single'|'triple'} mode
     */
    setSlotMode(mode) {
        const prevMode = this.slotMode;
        const nextMode = mode === 'single' ? 'single' : 'triple';
        if (prevMode === nextMode) return;
        this.slotMode = nextMode;

        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'setSlotMode',
            caller: 'SlotController:setSlotMode',
            state: this.currentFrame?.state || 'IDLE',
            delta: `${prevMode} -> ${nextMode}`,
            result: nextMode === 'single' ? 'standby frames cleared' : 'adjacent preload check'
        });

        if (nextMode === 'single') {
            this._cancelPreloadSchedule();
            this._destroyFrame(this.prevFrame);
            this._destroyFrame(this.nextFrame);
            this.prevFrame = null;
            this.nextFrame = null;
        } else if (this.currentFrame && this.currentFrame.state === FrameState.READY && this._canSchedulePreload()) {
            this.scheduleAdjacentPreload();
        }
    }

    /**
     * 엔진 절전 또는 일시정지 전환 시 프리로드 예약·진행 파이프라인을 즉시 중단하고,
     * 대기 슬롯(prevFrame, nextFrame)을 완료 여부와 무관하게 전부 해제합니다.
     * - currentFrame 및 승격 중인 _promotingFrame은 보존합니다.
     * @returns {void}
     */
    pausePreload() {
        if (this._isDestroyed) return;
        this._cancelPreloadSchedule();

        let clearedCount = 0;
        if (this.prevFrame && this.prevFrame !== this._promotingFrame) {
            this._destroyFrame(this.prevFrame);
            this.prevFrame = null;
            clearedCount++;
        }
        if (this.nextFrame && this.nextFrame !== this._promotingFrame) {
            this._destroyFrame(this.nextFrame);
            this.nextFrame = null;
            clearedCount++;
        }

        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'pausePreload',
            caller: 'SlotController:pausePreload',
            state: this.currentFrame?.state || 'IDLE',
            delta: `slotMode=${this.slotMode}, clearedStandby=${clearedCount}`,
            result: 'preload halted and standby slots disposed'
        });
    }

    /**
     * 절전 해제 후 현재 프레임이 준비(READY) 상태이고 프리로드가 허용되면 인접 슬롯 프리로드를 재개합니다.
     * @returns {void}
     */
    resumePreload() {
        if (this._isDestroyed) return;
        if (!this.currentFrame || this.currentFrame.isDestroyed || this.currentFrame.state !== FrameState.READY) {
            return;
        }
        if (!this._canSchedulePreload()) {
            return;
        }

        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'resumePreload',
            caller: 'SlotController:resumePreload',
            state: this.currentFrame.state,
            delta: `slotMode=${this.slotMode}, current=${this.currentFrame.spineIndex}`,
            result: 'scheduleAdjacentPreload'
        });

        this.scheduleAdjacentPreload();
    }

    /**
     * 진행 중인 마운트·프리로드 예약과 모든 슬롯 자원을 즉시 무효화하고 회수합니다.
     * @returns {void}
     */
    cancelAllPending() {
        if (this._isDestroyed) return;
        this._sessionToken++;
        this._transitionToken++;
        this._promotingFrame = null;
        this._isTransitioning = false;
        this._cancelPreloadSchedule();
        this._destroyAllFrames();

        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'cancelAllPending',
            caller: 'SlotController:cancelAllPending',
            state: 'IDLE',
            delta: `slotMode=${this.slotMode}`,
            result: 'pending timers and slots cleared'
        });
    }

    /**
     * 현재 화면에 표시 중인 활성 프레임을 반환합니다.
     * @returns {ChapterFrame|null}
     */
    getCurrentFrame() {
        return this.currentFrame;
    }

    /**
     * 현재 활성 프레임을 포함한 모든 유효 슬롯 프레임을 순회합니다.
     * @param {(frame: ChapterFrame, role: 'prev'|'current'|'next') => void} callback
     */
    forEachFrame(callback) {
        if (typeof callback !== 'function') return;
        if (this.prevFrame && !this.prevFrame.isDestroyed) callback(this.prevFrame, 'prev');
        if (this.currentFrame && !this.currentFrame.isDestroyed) callback(this.currentFrame, 'current');
        if (this.nextFrame && !this.nextFrame.isDestroyed) callback(this.nextFrame, 'next');
    }

    /**
     * 지정된 챕터 인덱스로 즉시 이동·마운트합니다. (초기 진입 및 목차/CFI 점프용)
     * @param {number} spineIndex - 목표 챕터 인덱스
     * @param {'start'|'end'} [initialPosition='start'] - 초기 안착 위치
     * @returns {Promise<ChapterFrame|null>}
     */
    async mountChapter(spineIndex, initialPosition = 'start') {
        if (this._isDestroyed) return null;

        const spineCount = this.getSpineCount();
        const targetIdx = Math.min(Math.max(0, Number(spineIndex) || 0), Math.max(0, spineCount - 1));
        const token = ++this._sessionToken;

        this._cancelPreloadSchedule();

        // 이미 대기 중인 슬롯에 목표 챕터가 일치하고 실패 상태가 아니면 재사용 (0ms 승격)
        if (
            this.currentFrame &&
            this.currentFrame.spineIndex === targetIdx &&
            !this.currentFrame.isDestroyed &&
            this.currentFrame.state !== FrameState.FAILED
        ) {
            await this.currentFrame.ready();
            if (token !== this._sessionToken || this._isDestroyed || this.currentFrame.isDestroyed || this.currentFrame.state === FrameState.FAILED) {
                if (!this._isDestroyed && token !== this._sessionToken) {
                    this._emitDiag('staleSessionDrop', { caller: 'mountChapter:currentReuse', targetIdx });
                }
                return null;
            }
            this.currentFrame.activate();
            if (initialPosition === 'end') this.currentFrame.goToEnd();
            else this.currentFrame.goToPage(0, 'instant');
            this.logger?.trace?.({
                scope: 'SlotController',
                action: 'mountChapter',
                caller: 'SlotController:mountChapter',
                state: this.currentFrame.state,
                delta: `slotMode=${this.slotMode}, spine=${targetIdx}, pos=${initialPosition}`,
                result: 'hit currentFrame (reused)'
            });
            this.scheduleAdjacentPreload();
            return this.currentFrame;
        }

        if (
            this.nextFrame &&
            this.nextFrame.spineIndex === targetIdx &&
            !this.nextFrame.isDestroyed &&
            this.nextFrame.state !== FrameState.FAILED
        ) {
            return this._promoteSlot('next', initialPosition, token);
        }

        if (
            this.prevFrame &&
            this.prevFrame.spineIndex === targetIdx &&
            !this.prevFrame.isDestroyed &&
            this.prevFrame.state !== FrameState.FAILED
        ) {
            return this._promoteSlot('prev', initialPosition, token);
        }

        // 원거리 점프: 기존 슬롯 정리 후 새 currentFrame 마운트
        this._destroyAllFrames();

        const frame = this._createFrame(targetIdx);
        this.currentFrame = frame;

        try {
            await frame.mount({
                htmlSource: () => this.loadChapterHtml(targetIdx),
                layoutOptions: this.getLayoutOptions(),
                userCss: this.getUserCss(),
                active: true,
                initialPosition
            });
        } catch (err) {
            if (this.currentFrame === frame) {
                this.currentFrame = null;
            }
            this._destroyFrame(frame);
            throw err;
        }

        if (token !== this._sessionToken || this._isDestroyed || frame.isDestroyed || frame.state !== FrameState.READY) {
            if (!this._isDestroyed && token !== this._sessionToken) {
                this._emitDiag('staleSessionDrop', { caller: 'mountChapter:freshMount', targetIdx });
            }
            if (this.currentFrame === frame) {
                this.currentFrame = null;
            }
            this._destroyFrame(frame);
            return null;
        }

        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'mountChapter',
            caller: 'SlotController:mountChapter',
            state: frame.state,
            delta: `slotMode=${this.slotMode}, spine=${targetIdx}, pos=${initialPosition}`,
            result: 'fresh mount completed -> schedule preload'
        });

        this.scheduleAdjacentPreload();
        return frame;
    }

    /**
     * 챕터 경계 도달 또는 챕터 단위 이동 시 다음 또는 이전 챕터로 전환합니다.
     * - onBoundaryReached가 { handled: true }로 가로채거나, 대기 중 다른 이동이 세션을 선점하면 null을 반환합니다.
     * @param {'next'|'prev'} direction
     * @param {Object} [options={}]
     * @param {'start'|'end'} [options.initialPosition] - 진입 위치 강제 지정 (생략 시 next='start', prev='end')
     * @returns {Promise<ChapterFrame|null>}
     */
    async moveChapter(direction, options = {}) {
        if (this._isDestroyed || !this.currentFrame) return null;
        if (this._isTransitioning) {
            this._emitDiag('transitionLockSkip', { direction, currentIdx: this.currentFrame.spineIndex });
            return null;
        }

        const currentIdx = this.currentFrame.spineIndex;
        const spineCount = this.getSpineCount();
        const targetIdx = direction === 'next' ? currentIdx + 1 : currentIdx - 1;

        if (targetIdx < 0 || targetIdx >= spineCount) {
            return null;
        }

        this._isTransitioning = true;
        const myTransitionToken = ++this._transitionToken;
        const preHookSessionToken = this._sessionToken;

        try {
            // 외부 모드(HookBus)가 경계 전환을 가로채고 싶은 경우 양보
            if (this.hookBus && typeof this.hookBus.emitAsync === 'function') {
                const hookResult = await this.hookBus.emitAsync('onBoundaryReached', {
                    direction,
                    currentIndex: currentIdx,
                    targetIndex: targetIdx,
                    currentFrame: this.currentFrame
                });
                if (this._isDestroyed || preHookSessionToken !== this._sessionToken) {
                    if (!this._isDestroyed && preHookSessionToken !== this._sessionToken) {
                        this._emitDiag('staleSessionDrop', { caller: 'moveChapter:afterHook', direction, currentIdx, targetIdx });
                    }
                    return null;
                }
                if (hookResult && hookResult.handled) {
                    return null;
                }
                if (!this.currentFrame || this.currentFrame.spineIndex !== currentIdx) {
                    this._emitDiag('staleSessionDrop', { caller: 'moveChapter:frameChanged', direction, currentIdx, targetIdx });
                    return null;
                }
            }

            const token = ++this._sessionToken;
            this._cancelPreloadSchedule();

            const candidate = direction === 'next' ? this.nextFrame : this.prevFrame;
            const defaultPos = direction === 'next' ? 'start' : 'end';
            const targetPos = (options.initialPosition === 'start' || options.initialPosition === 'end')
                ? options.initialPosition
                : defaultPos;

            if (
                candidate &&
                candidate.spineIndex === targetIdx &&
                !candidate.isDestroyed &&
                candidate.state !== FrameState.FAILED
            ) {
                this.logger?.trace?.({
                    scope: 'SlotController',
                    action: 'moveChapter',
                    caller: `SlotController:${direction}`,
                    state: candidate.state,
                    delta: `slotMode=${this.slotMode}, ${currentIdx} -> ${targetIdx}, pos=${targetPos}`,
                    result: 'candidate slot hit -> promote'
                });
                const promoted = await this._promoteSlot(direction, targetPos, token);
                return promoted;
            }

            this.logger?.trace?.({
                scope: 'SlotController',
                action: 'moveChapter',
                caller: `SlotController:${direction}`,
                state: 'MOUNTING',
                delta: `slotMode=${this.slotMode}, ${currentIdx} -> ${targetIdx}, pos=${targetPos}`,
                result: 'no standby candidate -> mountChapter'
            });

            // single 모드 또는 아직 준비되지 않은 챕터 진입
            return await this.mountChapter(targetIdx, targetPos);
        } finally {
            if (this._transitionToken === myTransitionToken) {
                this._isTransitioning = false;
            }
        }
    }

    /**
     * 대기 중이던 prev/next 슬롯을 current로 승격시키고 나머지 슬롯을 재정렬합니다.
     * @private
     */
    async _promoteSlot(role, initialPosition, token) {
        const candidate = role === 'next' ? this.nextFrame : this.prevFrame;
        if (!candidate || candidate.isDestroyed || candidate.state === FrameState.FAILED) return null;

        // 아직 마운트/렌더링 중이면 ready() 완료까지 대기 (빈 화면 및 runPreload 조기 파기 방지)
        if (candidate.state !== FrameState.READY) {
            this._promotingFrame = candidate;
            try {
                await candidate.ready();
            } finally {
                if (this._promotingFrame === candidate) {
                    this._promotingFrame = null;
                }
            }
        }
        if (
            token !== this._sessionToken ||
            this._isDestroyed ||
            candidate.isDestroyed ||
            candidate.state !== FrameState.READY
        ) {
            if (!this._isDestroyed && token !== this._sessionToken) {
                this._emitDiag('staleSessionDrop', { caller: '_promoteSlot', role, spineIndex: candidate.spineIndex });
            }
            return null;
        }

        const oldCurrent = this.currentFrame;
        let slotToDispose = null;

        if (role === 'next') {
            slotToDispose = this.prevFrame;
            this.prevFrame = oldCurrent;
            this.currentFrame = candidate;
            this.nextFrame = null;
        } else {
            slotToDispose = this.nextFrame;
            this.nextFrame = oldCurrent;
            this.currentFrame = candidate;
            this.prevFrame = null;
        }

        if (initialPosition === 'end') {
            candidate.goToEnd();
        } else {
            candidate.goToPage(0, 'instant');
        }

        candidate.activate();
        if (oldCurrent && !oldCurrent.isDestroyed) {
            oldCurrent.deactivate();
            // 이전 슬롯으로 밀려난 옛 챕터는 다음에 역방향 진입 시 마지막 페이지에 바로 서도록 정렬
            if (role === 'next') {
                oldCurrent.goToEnd();
            } else {
                oldCurrent.goToPage(0, 'instant');
            }
        }

        if (slotToDispose) {
            this._destroyFrame(slotToDispose);
        }

        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'promoteSlot',
            caller: `SlotController:${role}`,
            state: 'ACTIVE',
            delta: `slotMode=${this.slotMode}, spine=${candidate.spineIndex}, pos=${initialPosition}`,
            result: '0ms promoted'
        });

        this.scheduleAdjacentPreload();
        return candidate;
    }

    /**
     * triple 모드이고 엔진이 활성(미일시정지) 상태일 때 현재 챕터의 앞/뒤 챕터를 유휴 시간에 미리 렌더링 대기시킵니다.
     */
    scheduleAdjacentPreload() {
        if (this._isDestroyed || !this.currentFrame) return;

        if (!this._canSchedulePreload()) {
            this.logger?.trace?.({
                scope: 'SlotController',
                action: 'preloadSkip',
                caller: 'SlotController:scheduleAdjacentPreload',
                state: this.currentFrame.state,
                delta: `slotMode=${this.slotMode}, current=${this.currentFrame.spineIndex}`,
                result: this.slotMode !== 'triple' ? 'skipped (single slot mode)' : 'skipped (preload paused/suspended)'
            });
            return;
        }

        this._cancelPreloadSchedule();
        const token = this._sessionToken;
        const preloadToken = this._preloadToken;
        const currentIdx = this.currentFrame.spineIndex;
        const spineCount = this.getSpineCount();

        const isPreloadStillValid = () => (
            !this._isDestroyed &&
            token === this._sessionToken &&
            preloadToken === this._preloadToken &&
            this._canSchedulePreload()
        );

        const runPreload = async () => {
            this._preloadTimer = null;
            if (!isPreloadStillValid()) {
                if (!this._isDestroyed) {
                    this._emitDiag('stalePreloadAbort', { stage: 'entry', currentIdx });
                }
                this.logger?.trace?.({
                    scope: 'SlotController',
                    action: 'preloadAbort',
                    caller: 'SlotController:runPreload',
                    state: 'CANCELLED',
                    delta: `slotMode=${this.slotMode}, current=${currentIdx}`,
                    result: 'stale token, slotMode changed, suspended, or destroyed'
                });
                return;
            }

            this.logger?.trace?.({
                scope: 'SlotController',
                action: 'preloadRun',
                caller: 'SlotController:runPreload',
                state: 'RUNNING',
                delta: `slotMode=${this.slotMode}, current=${currentIdx}`,
                result: 'adjacent slot pipeline started'
            });

            // 1순위: 다음 챕터 첫 페이지 대기
            const nextIdx = currentIdx + 1;
            if (nextIdx < spineCount && (!this.nextFrame || this.nextFrame.spineIndex !== nextIdx || this.nextFrame.isDestroyed)) {
                this._destroyFrame(this.nextFrame);
                const nextF = this._createFrame(nextIdx);
                this.nextFrame = nextF;
                try {
                    await nextF.mount({
                        htmlSource: () => this.loadChapterHtml(nextIdx),
                        layoutOptions: this.getLayoutOptions(),
                        userCss: this.getUserCss(),
                        active: false,
                        initialPosition: 'start'
                    });
                    if (!isPreloadStillValid()) {
                        if (!this._isDestroyed) {
                            this._emitDiag('stalePreloadAbort', { stage: 'nextReady', spineIndex: nextIdx });
                        }
                        const isBeingPromoted = this._promotingFrame === nextF || this.currentFrame === nextF;
                        if (!isBeingPromoted) {
                            if (this.nextFrame === nextF) this.nextFrame = null;
                            this._destroyFrame(nextF);
                        }
                        return;
                    }
                    this.logger?.trace?.({
                        scope: 'SlotController',
                        action: 'preloadNextReady',
                        caller: 'SlotController:runPreload',
                        state: nextF.state,
                        delta: `slotMode=${this.slotMode}, next=${nextIdx}`,
                        result: 'next slot preloaded'
                    });
                } catch (e) {
                    if (this.nextFrame === nextF) this.nextFrame = null;
                    this._destroyFrame(nextF);
                    this._emitDiag('preloadFail', { role: 'next', spineIndex: nextIdx, message: e?.message || 'mount failed' });
                    this.logger?.trace?.({
                        scope: 'SlotController',
                        action: 'preloadNextFail',
                        caller: 'SlotController:runPreload',
                        state: 'FAILED',
                        delta: `slotMode=${this.slotMode}, next=${nextIdx}`,
                        result: e?.message || 'mount failed'
                    });
                }
            }

            if (!isPreloadStillValid()) {
                if (!this._isDestroyed) {
                    this._emitDiag('stalePreloadAbort', { stage: 'beforePrev', currentIdx });
                }
                return;
            }

            // 2순위: 이전 챕터 마지막 페이지 대기
            const prevIdx = currentIdx - 1;
            if (prevIdx >= 0 && (!this.prevFrame || this.prevFrame.spineIndex !== prevIdx || this.prevFrame.isDestroyed)) {
                this._destroyFrame(this.prevFrame);
                const prevF = this._createFrame(prevIdx);
                this.prevFrame = prevF;
                try {
                    await prevF.mount({
                        htmlSource: () => this.loadChapterHtml(prevIdx),
                        layoutOptions: this.getLayoutOptions(),
                        userCss: this.getUserCss(),
                        active: false,
                        initialPosition: 'end'
                    });
                    if (!isPreloadStillValid()) {
                        if (!this._isDestroyed) {
                            this._emitDiag('stalePreloadAbort', { stage: 'prevReady', spineIndex: prevIdx });
                        }
                        const isBeingPromoted = this._promotingFrame === prevF || this.currentFrame === prevF;
                        if (!isBeingPromoted) {
                            if (this.prevFrame === prevF) this.prevFrame = null;
                            this._destroyFrame(prevF);
                        }
                        return;
                    }
                    this.logger?.trace?.({
                        scope: 'SlotController',
                        action: 'preloadPrevReady',
                        caller: 'SlotController:runPreload',
                        state: prevF.state,
                        delta: `slotMode=${this.slotMode}, prev=${prevIdx}`,
                        result: 'prev slot preloaded'
                    });
                } catch (e) {
                    if (this.prevFrame === prevF) this.prevFrame = null;
                    this._destroyFrame(prevF);
                    this._emitDiag('preloadFail', { role: 'prev', spineIndex: prevIdx, message: e?.message || 'mount failed' });
                    this.logger?.trace?.({
                        scope: 'SlotController',
                        action: 'preloadPrevFail',
                        caller: 'SlotController:runPreload',
                        state: 'FAILED',
                        delta: `slotMode=${this.slotMode}, prev=${prevIdx}`,
                        result: e?.message || 'mount failed'
                    });
                }
            }
        };

        const hasIdleCallback = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function';
        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'preloadSchedule',
            caller: 'SlotController:scheduleAdjacentPreload',
            state: 'SCHEDULED',
            delta: `slotMode=${this.slotMode}, current=${currentIdx}/${Math.max(0, spineCount - 1)}, via=${hasIdleCallback ? 'requestIdleCallback(1200ms)' : 'setTimeout(120ms)'}`,
            result: `queued next=${currentIdx + 1 < spineCount ? currentIdx + 1 : 'none'}, prev=${currentIdx - 1 >= 0 ? currentIdx - 1 : 'none'}`
        });

        if (hasIdleCallback) {
            this._isIdleCallback = true;
            this._preloadTimer = window.requestIdleCallback(runPreload, { timeout: 1200 });
        } else {
            this._isIdleCallback = false;
            this._preloadTimer = setTimeout(runPreload, 120);
        }
    }

    /**
     * 설정/뷰포트 변경 시 활성 및 대기 슬롯 전체에 스타일과 레이아웃을 재반영합니다.
     * @param {Object} layoutOptions
     * @param {string} userCss
     * @param {Range|Element|null} [currentAnchorTarget=null]
     */
    relayoutAll(layoutOptions, userCss, currentAnchorTarget = null) {
        if (this._isDestroyed) return;

        if (this.currentFrame && !this.currentFrame.isDestroyed) {
            this.currentFrame.setUserStyle(userCss);
            this.currentFrame.relayout(layoutOptions, currentAnchorTarget);
        }
        if (this.nextFrame && !this.nextFrame.isDestroyed) {
            this.nextFrame.setUserStyle(userCss);
            if (this.nextFrame.state === FrameState.READY) {
                this.nextFrame.relayout(layoutOptions, null);
                this.nextFrame.goToPage(0, 'instant');
            } else {
                this.nextFrame.setPendingLayoutOptions?.(layoutOptions);
            }
        }
        if (this.prevFrame && !this.prevFrame.isDestroyed) {
            this.prevFrame.setUserStyle(userCss);
            if (this.prevFrame.state === FrameState.READY) {
                this.prevFrame.relayout(layoutOptions, null);
                this.prevFrame.goToEnd();
            } else {
                this.prevFrame.setPendingLayoutOptions?.(layoutOptions);
            }
        }
    }

    /**
     * 새 ChapterFrame 인스턴스를 생성합니다.
     * @private
     */
    _createFrame(spineIndex) {
        return new ChapterFrame({
            spineIndex,
            href: this.getSectionHref(spineIndex),
            container: this.container,
            hookBus: this.hookBus,
            logger: this.logger,
            diagnostics: this._diagnosticsEnabled
        });
    }

    /**
     * 예약된 프리로드 타이머를 취소하고 진행 중 프리로드 토큰을 무효화합니다.
     * @private
     */
    _cancelPreloadSchedule() {
        this._preloadToken++;
        if (!this._preloadTimer) return;
        if (this._isIdleCallback && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
            window.cancelIdleCallback(this._preloadTimer);
        } else {
            clearTimeout(this._preloadTimer);
        }
        this._preloadTimer = null;
        this._isIdleCallback = false;
    }

    /**
     * 단일 프레임을 안전 해제합니다.
     * @private
     */
    _destroyFrame(frame) {
        if (!frame) return;
        try { frame.destroy(); } catch (e) {}
    }

    /**
     * 3개 슬롯 전체를 안전 해제합니다.
     * @private
     */
    _destroyAllFrames() {
        this._destroyFrame(this.prevFrame);
        this._destroyFrame(this.currentFrame);
        this._destroyFrame(this.nextFrame);
        this.prevFrame = null;
        this.currentFrame = null;
        this.nextFrame = null;
    }

    /**
     * 🧹 컨트롤러와 모든 슬롯 자원을 완전 해제합니다.
     */
    destroy() {
        if (this._isDestroyed) return;
        this._isDestroyed = true;
        this._sessionToken++;
        this._transitionToken++;
        this._promotingFrame = null;
        this._isTransitioning = false;
        this.logger?.trace?.({
            scope: 'SlotController',
            action: 'destroy',
            caller: 'SlotController:destroy',
            state: 'DESTROYED',
            delta: `slotMode=${this.slotMode}`,
            result: 'all slots disposed'
        });
        this._cancelPreloadSchedule();
        this._destroyAllFrames();
    }
}