/**
 * B站倍速快捷键
 *
 * X  : 播放速度 -0.1（按住连续减速）
 * C  : 播放速度 +0.1（按住连续加速）
 * Z  : 在 1.0 倍与上一次自定义倍速之间切换
 *
 * B 站播放器本身没有“裸键”扩展快捷键，所以这里在页面的捕获阶段监听
 * keydown；只有当前页面确实存在 <video> 时才拦截，输入框内不会触发。
 */
(() => {
  'use strict';

  const STEP = 0.1;
  const MIN_RATE = 0.1;
  const MAX_RATE = 16;
  const NORMAL_RATE = 1;
  const DEFAULT_CUSTOM_RATE = 1.5;
  const STORAGE_KEY = 'biliSpeedCustomRate';
  const TOAST_ID = 'bili-speed-hotkeys-toast';
  const HOLD_DELAY_MS = 350;
  const HOLD_INTERVAL_MS = 120;

  let video = null;
  let desiredRate = null;
  let customRate = DEFAULT_CUSTOM_RATE;
  let customRateTouched = false;
  let holdKey = null;
  let holdDelayTimer = 0;
  let holdIntervalTimer = 0;
  let toastHost = null;
  let toastValue = null;
  let toastNote = null;
  let toastTimer = 0;
  let scanTimer = 0;
  let observer = null;

  const roundRate = (value) => Math.round(value * 100) / 100;

  const clampRate = (value) => {
    if (!Number.isFinite(value)) return NORMAL_RATE;
    return Math.min(MAX_RATE, Math.max(MIN_RATE, roundRate(value)));
  };

  const isNormal = (value) => Math.abs(value - NORMAL_RATE) < 0.001;

  const formatRate = (value) => {
    const text = roundRate(value).toFixed(2).replace(/0$/, '');
    return `${text}×`;
  };

  function isEditableTarget(target) {
    let element = target && target.nodeType === 1 ? target : target?.parentElement;
    const seen = new Set();

    while (element && !seen.has(element)) {
      seen.add(element);

      const tag = element.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (element.isContentEditable) return true;

      const editable = element.getAttribute?.('contenteditable');
      if (editable !== null && editable !== undefined && editable !== 'false') return true;

      const root = element.getRootNode?.();
      if (root?.host) {
        element = root.host;
        continue;
      }
      element = element.parentElement;
    }

    return false;
  }

  function attachVideo(nextVideo) {
    if (video === nextVideo) return;

    if (video) {
      video.removeEventListener('ratechange', onRateChange);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
    }

    video = nextVideo;

    if (video) {
      video.addEventListener('ratechange', onRateChange);
      video.addEventListener('loadedmetadata', onLoadedMetadata);

      // 换集后如果新视频已经加载完成，直接恢复本次会话选中的倍速。
      if (
        desiredRate !== null &&
        !isNormal(desiredRate) &&
        video.readyState >= 1 &&
        Math.abs(video.playbackRate - desiredRate) > 0.001
      ) {
        try {
          video.playbackRate = desiredRate;
        } catch {
          // 下一次按键或 loadedmetadata 会再尝试。
        }
      }
    }
  }

  function findBestVideo() {
    const candidates = Array.from(document.querySelectorAll('video'));
    let best = null;
    let bestScore = -Infinity;

    for (const candidate of candidates) {
      const rect = candidate.getBoundingClientRect();
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      const playing = !candidate.paused && !candidate.ended;
      const ready = candidate.readyState > 0;

      let score = area;
      if (area === 0) score -= 1e9;
      if (playing) score += 1e8;
      if (ready) score += 1e5;
      if (candidate === document.pictureInPictureElement) score += 1e12;

      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }

    return best;
  }

  function getVideo() {
    if (video?.isConnected) {
      const rect = video.getBoundingClientRect();
      if ((rect.width > 0 && rect.height > 0) || !video.paused) return video;
    }

    const nextVideo = findBestVideo();
    attachVideo(nextVideo);
    return nextVideo;
  }

  function persistCustomRate() {
    try {
      chrome.storage.local.set({ [STORAGE_KEY]: customRate }, () => {
        // 读取 lastError 可以避免扩展重载后产生未处理的错误。
        void chrome.runtime.lastError;
      });
    } catch {
      // 扩展被重新加载后，旧页面里的 chrome API 可能已经失效。
    }
  }

  function rememberCustomRate(value) {
    const next = clampRate(value);
    if (isNormal(next)) return;
    customRate = next;
    customRateTouched = true;
    persistCustomRate();
  }

  function loadCustomRate() {
    try {
      chrome.storage.local.get({ [STORAGE_KEY]: DEFAULT_CUSTOM_RATE }, (stored) => {
        if (chrome.runtime.lastError || customRateTouched) return;
        const value = Number(stored?.[STORAGE_KEY]);
        if (Number.isFinite(value)) customRate = clampRate(value);
      });
    } catch {
      // 忽略存储不可用的情况，扩展的快捷键仍然可用。
    }
  }

  function ensureToast() {
    if (toastHost?.isConnected) return toastHost;

    const host = document.createElement('div');
    host.id = TOAST_ID;
    host.setAttribute('aria-live', 'polite');
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'right: 24px',
      'bottom: 104px',
      'z-index: 2147483647',
      'pointer-events: none',
      'opacity: 0',
      'transform: translateY(8px)',
      'transition: opacity 160ms ease, transform 160ms ease',
    ].join(';');

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      .box {
        display: flex;
        align-items: baseline;
        gap: 9px;
        box-sizing: border-box;
        padding: 10px 14px;
        border-radius: 12px;
        border: 1px solid rgba(255, 255, 255, 0.13);
        background: rgba(18, 22, 32, 0.93);
        box-shadow: 0 10px 32px rgba(0, 0, 0, 0.3);
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
        line-height: 1;
        white-space: nowrap;
        backdrop-filter: blur(10px);
      }
      .value {
        font-size: 21px;
        font-weight: 750;
        letter-spacing: 0.02em;
        font-variant-numeric: tabular-nums;
      }
      .note {
        color: rgba(255, 255, 255, 0.68);
        font-size: 12px;
      }
    `;

    const box = document.createElement('div');
    box.className = 'box';

    toastValue = document.createElement('span');
    toastValue.className = 'value';

    toastNote = document.createElement('span');
    toastNote.className = 'note';

    box.append(toastValue, toastNote);
    shadow.append(style, box);
    toastHost = host;
    return host;
  }

  function showToast(rate, note) {
    const host = ensureToast();
    const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
    const parent = fullscreenElement && fullscreenElement.tagName !== 'VIDEO'
      ? fullscreenElement
      : (document.body || document.documentElement);

    if (!parent) return;
    if (host.parentNode !== parent) parent.appendChild(host);

    toastValue.textContent = formatRate(rate);
    toastNote.textContent = note || (isNormal(rate) ? '正常倍速' : '自定义倍速');

    // 强制一次重排，让连续按键时淡入动画也能重新开始。
    void host.offsetWidth;
    host.style.opacity = '1';
    host.style.transform = 'translateY(0)';

    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastTimer = 0;
      host.style.opacity = '0';
      host.style.transform = 'translateY(8px)';
    }, 1400);
  }

  function applyRate(value, options = {}) {
    const currentVideo = getVideo();
    if (!currentVideo) return false;

    const next = clampRate(value);
    const previous = desiredRate;
    desiredRate = next;
    customRateTouched = true;

    try {
      if (Math.abs(currentVideo.playbackRate - next) > 0.0005) {
        currentVideo.playbackRate = next;
      }
    } catch {
      desiredRate = previous;
      showToast(currentVideo.playbackRate, '浏览器拒绝了该倍速');
      return false;
    }

    if (!isNormal(next)) rememberCustomRate(next);
    if (!options.silent) showToast(next, options.note);
    return true;
  }

  function adjustBy(delta) {
    const currentVideo = getVideo();
    if (!currentVideo) return { ok: false, error: '当前页面没有找到视频' };

    const current = roundRate(currentVideo.playbackRate);
    const next = clampRate(Math.round((current + delta) * 10) / 10);

    if (Math.abs(next - current) < 0.0005) {
      showToast(next, delta > 0 ? '已是最大倍速' : '已是最低倍速');
      return { ok: true, limit: true };
    }

    if (!applyRate(next)) return { ok: false, error: '无法修改播放速度' };
    return { ok: true };
  }

  function stopHold() {
    holdKey = null;
    if (holdDelayTimer) {
      window.clearTimeout(holdDelayTimer);
      holdDelayTimer = 0;
    }
    if (holdIntervalTimer) {
      window.clearInterval(holdIntervalTimer);
      holdIntervalTimer = 0;
    }
  }

  function startHold(key) {
    stopHold();
    holdKey = key;

    holdDelayTimer = window.setTimeout(() => {
      holdDelayTimer = 0;
      if (holdKey !== key) return;

      holdIntervalTimer = window.setInterval(() => {
        if (holdKey !== key) return;
        const result = adjustBy(key === 'x' ? -STEP : STEP);
        if (!result.ok || result.limit) stopHold();
      }, HOLD_INTERVAL_MS);
    }, HOLD_DELAY_MS);
  }

  function onKeyUp(event) {
    if (!holdKey) return;

    const key = String(event.key || '').toLowerCase();
    if (key !== holdKey) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    stopHold();
  }

  function toggleRate() {
    const currentVideo = getVideo();
    if (!currentVideo) return { ok: false, error: '当前页面没有找到视频' };

    const current = roundRate(currentVideo.playbackRate);

    if (isNormal(current)) {
      const restore = !isNormal(customRate) && customRate >= MIN_RATE && customRate <= MAX_RATE
        ? customRate
        : DEFAULT_CUSTOM_RATE;
      if (!applyRate(restore)) return { ok: false, error: '无法修改播放速度' };
      return { ok: true };
    }

    rememberCustomRate(current);
    if (!applyRate(NORMAL_RATE, { note: '正常倍速' })) {
      return { ok: false, error: '无法修改播放速度' };
    }
    return { ok: true };
  }

  function onRateChange() {
    if (!video) return;

    const rate = roundRate(video.playbackRate);

    // 切换清晰度/换集时播放器常会短暂把速度重置为 1；
    // 此时先忽略，等 loadedmetadata 后再恢复扩展设置的速度。
    if (video.readyState < 1 && desiredRate !== null && !isNormal(desiredRate)) return;

    desiredRate = rate;
    if (!isNormal(rate)) rememberCustomRate(rate);
  }

  function onLoadedMetadata() {
    if (!video || desiredRate === null) return;
    if (isNormal(desiredRate)) return;
    if (Math.abs(video.playbackRate - desiredRate) < 0.001) return;

    try {
      video.playbackRate = desiredRate;
    } catch {
      // 交给下一次按键或播放器状态变化处理。
    }
  }

  function getState() {
    const currentVideo = getVideo();
    return {
      ok: Boolean(currentVideo),
      hasVideo: Boolean(currentVideo),
      rate: currentVideo ? roundRate(currentVideo.playbackRate) : NORMAL_RATE,
      customRate,
      desiredRate,
      isNormal: currentVideo ? isNormal(currentVideo.playbackRate) : true,
    };
  }

  function onKeyDown(event) {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;

    const key = String(event.key || '').toLowerCase();
    if (key !== 'x' && key !== 'c' && key !== 'z') return;

    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (isEditableTarget(path[0] || event.target)) return;

    // 只在页面真的有视频时接管按键，避免影响 B 站首页、搜索等场景。
    if (!getVideo()) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    // 系统自动重复的 keydown 不直接驱动倍速，
    // 按住后的连续调节由 startHold 的定时器负责。
    if (event.repeat) return;

    if (key === 'z') {
      stopHold();
      toggleRate();
      return;
    }

    stopHold();
    const delta = key === 'x' ? -STEP : STEP;
    const result = adjustBy(delta);
    if (result.ok && !result.limit) startHold(key);
  }

  function onMessage(message, _sender, sendResponse) {
    if (!message || typeof message.type !== 'string') return false;

    switch (message.type) {
      case 'GET_STATE':
        sendResponse(getState());
        return false;

      case 'ADJUST': {
        const delta = Number(message.delta);
        const result = Number.isFinite(delta) ? adjustBy(delta) : { ok: false, error: '无效的调节步长' };
        sendResponse({ ...getState(), ...result });
        return false;
      }

      case 'SET_RATE': {
        const rate = Number(message.rate);
        if (!Number.isFinite(rate)) {
          sendResponse({ ...getState(), ok: false, error: '无效的倍速' });
          return false;
        }
        const ok = applyRate(rate);
        sendResponse({ ...getState(), ok });
        return false;
      }

      case 'TOGGLE': {
        const result = toggleRate();
        sendResponse({ ...getState(), ...result });
        return false;
      }

      case 'RESET': {
        const ok = applyRate(NORMAL_RATE, { note: '正常倍速' });
        sendResponse({ ...getState(), ok });
        return false;
      }

      default:
        return false;
    }
  }

  function scheduleScan() {
    if (scanTimer || (video?.isConnected)) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = 0;
      if (!video?.isConnected) getVideo();
    }, 250);
  }

  function setupDom() {
    getVideo();

    if (!document.documentElement || observer) return;
    observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  try {
    chrome.runtime.onMessage.addListener(onMessage);
  } catch {
    // 非扩展环境（例如本地预览页面）下不注册消息监听。
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', stopHold, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopHold();
  });
  loadCustomRate();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupDom, { once: true });
  } else {
    setupDom();
  }
})();
