/**
 * B站倍速快捷键
 *
 * X  : 播放速度 -设定的步长（按住连续减速）
 * C  : 播放速度 +设定的步长（按住连续加速）
 * Z  : 在 1.0 倍与上一次自定义倍速之间切换
 *
 * 支持按视频记忆、自动恢复、可配置步长/按住参数、工具栏倍速徽标。
 */
(() => {
  'use strict';

  const {
    RATE_MIN,
    RATE_MAX,
    NORMAL_RATE,
    DEFAULT_CUSTOM_RATE,
    STORAGE,
    DEFAULT_SETTINGS,
    roundRate,
    clampRate,
    isNormal,
    formatRate,
    sanitizeSettings,
    sanitizeVideoRates,
    pruneVideoRates,
  } = globalThis.BiliSpeed;

  let settings = sanitizeSettings(DEFAULT_SETTINGS);
  let videoRates = {};
  let settingsLoaded = false;
  let videoRatesLoaded = false;
  let customRate = DEFAULT_CUSTOM_RATE;
  let customRateTouched = false;
  let userHasAdjusted = false;
  let lastAutoApplied = false;
  let currentVideoKey = '';
  let lastHref = location.href;

  let video = null;
  let desiredRate = null;
  let suppressAutoRateChangeUntil = 0;

  let toastHost = null;
  let toastValue = null;
  let toastNote = null;
  let toastTimer = 0;

  let holdKey = null;
  let holdDelayTimer = 0;
  let holdIntervalTimer = 0;

  let videoRatesSaveTimer = 0;
  let locationPollTimer = 0;
  let badgePublishTimer = 0;
  let observer = null;
  let scanTimer = 0;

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

  function getVideoKey() {
    try {
      const url = new URL(location.href);
      const path = url.pathname;
      const page = url.searchParams.get('p');
      const part = page && /^\d+$/.test(page) && page !== '1' ? `:p${page}` : '';

      const bv = path.match(/\/video\/(BV[0-9A-Za-z]+)/i);
      if (bv) return `bv:${bv[1].toUpperCase()}${part}`;

      const av = path.match(/\/video\/av(\d+)/i);
      if (av) return `av:${av[1]}${part}`;

      const ep = path.match(/\/(?:bangumi|cheese)\/play\/(ep\d+)/i);
      if (ep) return `ep:${ep[1].toLowerCase()}`;

      const ss = path.match(/\/(?:bangumi|cheese)\/play\/(ss\d+)/i);
      if (ss) return `ss:${ss[1].toLowerCase()}`;

      const bvid = url.searchParams.get('bvid');
      if (bvid && /^BV[0-9A-Za-z]+$/i.test(bvid)) {
        return `bv:${bvid.toUpperCase()}${part}`;
      }

      return `page:${url.hostname}${path}`;
    } catch {
      return '';
    }
  }

  function getVideoKeyLabel(key) {
    if (!key) return '';
    if (key === '__global__') return '全站统一';

    if (key.startsWith('bv:')) {
      const [, bv, part] = key.split(':');
      return `${bv}${part ? ` · ${part.toUpperCase()}` : ''}`;
    }
    if (key.startsWith('av:')) return `av${key.slice(3)}`;
    if (key.startsWith('ep:')) return key.slice(3).toUpperCase();
    if (key.startsWith('ss:')) return key.slice(3).toUpperCase();
    return '当前页面';
  }

  function getVideoTitle() {
    const title = String(document.title || '')
      .replace(/\s*[_\-|]\s*哔哩哔哩.*$/i, '')
      .trim();
    if (title) return title.slice(0, 160);

    const heading = document.querySelector('h1')?.textContent?.trim();
    return heading ? heading.slice(0, 160) : '';
  }

  function getActiveRecord() {
    if (settings.memoryScope === 'off' || !currentVideoKey) return null;
    const key = settings.memoryScope === 'global' ? '__global__' : currentVideoKey;
    return videoRates[key] || null;
  }

  function syncVideoContext() {
    const key = getVideoKey();
    if (key === currentVideoKey) return false;

    currentVideoKey = key;
    userHasAdjusted = false;
    lastAutoApplied = false;
    return true;
  }

  function restoreForCurrentVideo() {
    if (!settingsLoaded || !videoRatesLoaded || !video || !currentVideoKey) return false;
    if (userHasAdjusted) return false;

    const record = getActiveRecord();
    if (!record) return false;

    if (Number.isFinite(Number(record.customRate))) {
      customRate = clampRate(record.customRate);
      customRateTouched = true;
    }

    if (!settings.autoApply) return false;

    const rate = clampRate(record.rate);
    desiredRate = rate;
    suppressAutoRateChangeUntil = Date.now() + 600;

    try {
      if (Math.abs(video.playbackRate - rate) > 0.0005) {
        video.playbackRate = rate;
      }
    } catch {
      return false;
    }

    lastAutoApplied = true;
    publishBadge();
    return true;
  }

  function applyCarryRate() {
    if (!video || desiredRate === null || isNormal(desiredRate)) return;
    if (Math.abs(video.playbackRate - desiredRate) < 0.001) return;

    suppressAutoRateChangeUntil = Date.now() + 600;
    try {
      video.playbackRate = desiredRate;
    } catch {
      // 下一次按键或元数据事件再尝试。
    }
  }

  function ensureVideoContext() {
    if (!video) return;

    const changed = syncVideoContext();
    if (!changed) return;

    const restored = restoreForCurrentVideo();
    if (!restored) applyCarryRate();
    publishBadge();
  }

  function attachVideo(nextVideo) {
    if (video === nextVideo) return;

    if (video) {
      video.removeEventListener('ratechange', onRateChange);
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
    }

    video = nextVideo;

    if (!video) {
      publishBadge();
      return;
    }

    video.addEventListener('ratechange', onRateChange);
    video.addEventListener('loadedmetadata', onLoadedMetadata);

    const changed = syncVideoContext();
    const restored = changed ? restoreForCurrentVideo() : false;
    if (!restored) applyCarryRate();
    publishBadge();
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
      chrome.storage.local.set({ [STORAGE.custom]: customRate }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // 扩展被重新加载后，旧页面里的 chrome API 可能已经失效。
    }
  }

  function recordCurrentVideo(rate, custom) {
    if (!settingsLoaded || settings.memoryScope === 'off') return;

    const key = settings.memoryScope === 'global' ? '__global__' : currentVideoKey;
    if (!key) return;

    videoRates[key] = {
      rate: clampRate(rate),
      customRate: clampRate(custom),
      updatedAt: Date.now(),
    };
    scheduleVideoRatesSave();
  }

  function flushVideoRates() {
    if (!videoRatesLoaded) return;

    if (videoRatesSaveTimer) {
      window.clearTimeout(videoRatesSaveTimer);
      videoRatesSaveTimer = 0;
    }

    const snapshot = pruneVideoRates(videoRates);
    videoRates = snapshot;

    try {
      chrome.storage.local.set({ [STORAGE.videos]: snapshot }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // 忽略失效的扩展上下文。
    }
  }

  function scheduleVideoRatesSave() {
    if (!videoRatesLoaded) return;
    if (videoRatesSaveTimer) window.clearTimeout(videoRatesSaveTimer);
    videoRatesSaveTimer = window.setTimeout(flushVideoRates, 350);
  }

  function rememberCustomRate(value) {
    const next = clampRate(value);
    if (isNormal(next)) return;
    customRate = next;
    customRateTouched = true;
    persistCustomRate();
  }

  function loadStorage() {
    const defaults = {
      [STORAGE.settings]: DEFAULT_SETTINGS,
      [STORAGE.custom]: DEFAULT_CUSTOM_RATE,
      [STORAGE.videos]: {},
    };

    try {
      chrome.storage.local.get(defaults, (stored) => {
        if (!chrome.runtime.lastError) {
          settings = sanitizeSettings(stored[STORAGE.settings]);

          if (!customRateTouched) {
            const legacy = Number(stored[STORAGE.custom]);
            if (Number.isFinite(legacy)) customRate = clampRate(legacy);
          }

          videoRates = sanitizeVideoRates(stored[STORAGE.videos]);
        }

        if (settingsLoaded && videoRatesLoaded) return;
        settingsLoaded = true;
        videoRatesLoaded = true;

        if (video) {
          const restored = restoreForCurrentVideo();
          if (!restored) applyCarryRate();
        }
        publishBadge();
      });
    } catch {
      settingsLoaded = true;
      videoRatesLoaded = true;
    }
  }

  function hideToast() {
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = 0;
    }
    if (toastHost) {
      toastHost.style.opacity = '0';
      toastHost.style.transform = 'translateY(8px)';
    }
  }

  function ensureToast() {
    if (toastHost?.isConnected) return toastHost;

    const host = document.createElement('div');
    host.id = 'bili-speed-hotkeys-toast';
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
    if (!settings.showToast) return;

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

  function publishBadge() {
    if (!settingsLoaded) return;

    if (badgePublishTimer) window.clearTimeout(badgePublishTimer);
    badgePublishTimer = window.setTimeout(() => {
      badgePublishTimer = 0;
      const rate = video ? roundRate(video.playbackRate) : NORMAL_RATE;
      const visible = settings.showBadge && Boolean(video);
      try {
        chrome.runtime.sendMessage({ type: 'SPEED_BADGE', rate, visible }, () => {
          void chrome.runtime.lastError;
        });
      } catch {
        // 忽略扩展上下文失效。
      }
    }, 80);
  }

  function applyRate(value, options = {}) {
    const currentVideo = getVideo();
    if (!currentVideo) return false;

    const next = clampRate(value);
    const userInitiated = options.userInitiated !== false;
    const previous = desiredRate;

    desiredRate = next;
    if (userInitiated) {
      userHasAdjusted = true;
      customRateTouched = true;
      lastAutoApplied = false;
    }

    try {
      if (Math.abs(currentVideo.playbackRate - next) > 0.0005) {
        currentVideo.playbackRate = next;
      }
    } catch {
      desiredRate = previous;
      showToast(currentVideo.playbackRate, '浏览器拒绝了该倍速');
      return false;
    }

    if (!isNormal(next)) {
      customRate = next;
      customRateTouched = true;
      persistCustomRate();
    }

    if (userInitiated) {
      recordCurrentVideo(next, customRate);
    }

    if (!options.silent) showToast(next, options.note);
    publishBadge();
    return true;
  }

  function adjustBy(delta) {
    const currentVideo = getVideo();
    if (!currentVideo) return { ok: false, error: '当前页面没有找到视频' };

    const current = roundRate(currentVideo.playbackRate);
    const next = clampRate(roundRate(current + delta));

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
    if (videoRatesSaveTimer) flushVideoRates();
  }

  function startHold(key) {
    stopHold();
    holdKey = key;

    holdDelayTimer = window.setTimeout(() => {
      holdDelayTimer = 0;
      if (holdKey !== key) return;

      holdIntervalTimer = window.setInterval(() => {
        if (holdKey !== key) return;
        const delta = key === 'x' ? -settings.step : settings.step;
        const result = adjustBy(delta);
        if (!result.ok || result.limit) stopHold();
      }, settings.holdInterval);
    }, settings.holdDelay);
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
      const restore = !isNormal(customRate) && customRate >= RATE_MIN && customRate <= RATE_MAX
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
    const quiet = Date.now() < suppressAutoRateChangeUntil;

    // 切换清晰度/换集时播放器常会短暂把速度重置为 1；
    // 此时先忽略，等 loadedmetadata 后再恢复扩展设置的速度。
    if (video.readyState < 1 && desiredRate !== null && !isNormal(desiredRate)) return;

    desiredRate = rate;
    if (!quiet) {
      userHasAdjusted = true;
      lastAutoApplied = false;
    }

    if (!isNormal(rate)) rememberCustomRate(rate);
    recordCurrentVideo(rate, customRate);
    publishBadge();
  }

  function onLoadedMetadata() {
    if (!video || desiredRate === null) return;
    if (isNormal(desiredRate)) return;
    if (Math.abs(video.playbackRate - desiredRate) < 0.001) return;

    suppressAutoRateChangeUntil = Date.now() + 600;
    try {
      video.playbackRate = desiredRate;
    } catch {
      // 交给下一次按键或播放器状态变化处理。
    }
  }

  function getState() {
    ensureVideoContext();

    const currentVideo = video;
    const record = getActiveRecord();
    return {
      ok: Boolean(currentVideo),
      hasVideo: Boolean(currentVideo),
      rate: currentVideo ? roundRate(currentVideo.playbackRate) : NORMAL_RATE,
      customRate,
      desiredRate,
      isNormal: currentVideo ? isNormal(currentVideo.playbackRate) : true,
      title: getVideoTitle(),
      videoKey: currentVideoKey,
      videoLabel: getVideoKeyLabel(currentVideoKey),
      memoryRate: record ? record.rate : null,
      memoryCustomRate: record ? record.customRate : null,
      isMemoryRecord: Boolean(record),
      autoApplied: lastAutoApplied,
      step: settings.step,
      autoApply: settings.autoApply,
      memoryScope: settings.memoryScope,
      settings: { ...settings },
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

    ensureVideoContext();

    if (key === 'z') {
      stopHold();
      toggleRate();
      return;
    }

    stopHold();
    const delta = key === 'x' ? -settings.step : settings.step;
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
        ensureVideoContext();
        const direction = Number(message.direction);
        const rawDelta = Number(message.delta);
        const delta = direction === 1 || direction === -1
          ? direction * settings.step
          : rawDelta;

        const result = Number.isFinite(delta)
          ? adjustBy(delta)
          : { ok: false, error: '无效的调节步长' };
        sendResponse({ ...getState(), ...result });
        return false;
      }

      case 'SET_RATE': {
        ensureVideoContext();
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
        ensureVideoContext();
        const result = toggleRate();
        sendResponse({ ...getState(), ...result });
        return false;
      }

      case 'RESET': {
        ensureVideoContext();
        const ok = applyRate(NORMAL_RATE, { note: '正常倍速' });
        sendResponse({ ...getState(), ok });
        return false;
      }

      default:
        return false;
    }
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local') return;

    if (changes[STORAGE.settings]) {
      const previous = settings;
      settings = sanitizeSettings(changes[STORAGE.settings].newValue);

      if (!settings.showToast) hideToast();
      publishBadge();

      if (settings.autoApply && !previous.autoApply && video && !userHasAdjusted) {
        const restored = restoreForCurrentVideo();
        if (!restored) applyCarryRate();
      }
    }

    if (changes[STORAGE.custom] && !customRateTouched) {
      const value = Number(changes[STORAGE.custom].newValue);
      if (Number.isFinite(value)) customRate = clampRate(value);
    }

    if (changes[STORAGE.videos]) {
      const next = sanitizeVideoRates(changes[STORAGE.videos].newValue);
      if (Object.keys(next).length === 0) {
        videoRates = {};
        if (videoRatesSaveTimer) {
          window.clearTimeout(videoRatesSaveTimer);
          videoRatesSaveTimer = 0;
        }
      } else if (!videoRatesSaveTimer) {
        videoRates = next;
      }
    }
  }

  function checkLocation() {
    if (location.href === lastHref) return;
    lastHref = location.href;

    if (!video) return;

    const changed = syncVideoContext();
    if (!changed) return;

    const restored = restoreForCurrentVideo();
    if (!restored) applyCarryRate();
    publishBadge();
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

    if (document.documentElement && !observer) {
      observer = new MutationObserver(scheduleScan);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    if (!locationPollTimer) {
      locationPollTimer = window.setInterval(checkLocation, 1000);
    }
  }

  try {
    chrome.runtime.onMessage.addListener(onMessage);
    chrome.storage.onChanged.addListener(onStorageChanged);
  } catch {
    // 非扩展环境（例如本地预览页面）下不注册扩展监听。
  }

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', stopHold, true);
  window.addEventListener('pagehide', flushVideoRates, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopHold();
      flushVideoRates();
    }
  });

  loadStorage();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupDom, { once: true });
  } else {
    setupDom();
  }
})();
