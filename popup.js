(() => {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    PRESET_RATES,
    formatStep,
  } = globalThis.BiliSpeed;

  const ui = {
    status: document.getElementById('status'),
    statusText: document.getElementById('statusText'),
    videoInfo: document.getElementById('videoInfo'),
    videoTitle: document.getElementById('videoTitle'),
    videoKeyLabel: document.getElementById('videoKeyLabel'),
    memoryLabel: document.getElementById('memoryLabel'),
    speedValue: document.getElementById('speedValue'),
    speedHint: document.getElementById('speedHint'),
    decrease: document.getElementById('decrease'),
    decreaseMain: document.getElementById('decreaseMain'),
    reset: document.getElementById('reset'),
    increase: document.getElementById('increase'),
    increaseMain: document.getElementById('increaseMain'),
    keyDecrease: document.getElementById('keyDecrease'),
    keyIncrease: document.getElementById('keyIncrease'),
    presetList: document.getElementById('presetList'),
    toggle: document.getElementById('toggle'),
    notice: document.getElementById('notice'),
    noticeText: document.getElementById('noticeText'),
    reloadPage: document.getElementById('reloadPage'),
    openSettings: document.getElementById('openSettings'),
  };

  const presetButtons = new Map();
  let activeTabId = null;
  let state = null;
  let requestSeq = 0;

  function formatSpeed(value) {
    const rate = Number(value);
    if (!Number.isFinite(rate)) return '--';
    return (Math.round(rate * 100) / 100).toFixed(2).replace(/0$/, '');
  }

  function isBilibiliUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      return parsed.hostname === 'bilibili.com' || parsed.hostname.endsWith('.bilibili.com');
    } catch {
      return false;
    }
  }

  function setStatus(kind, text) {
    ui.status.dataset.state = kind;
    ui.statusText.textContent = text;
  }

  function setControlsEnabled(enabled) {
    ui.decrease.disabled = !enabled;
    ui.reset.disabled = !enabled;
    ui.increase.disabled = !enabled;
    ui.toggle.disabled = !enabled;
    for (const button of presetButtons.values()) button.disabled = !enabled;
  }

  function setNotice(message, options = {}) {
    if (!message) {
      ui.notice.hidden = true;
      ui.noticeText.textContent = '';
      ui.reloadPage.hidden = true;
      return;
    }

    ui.notice.hidden = false;
    ui.noticeText.textContent = message;
    ui.reloadPage.hidden = options.reload !== true;
  }

  function hideVideoInfo() {
    ui.videoInfo.hidden = true;
    ui.videoTitle.textContent = '';
    ui.videoTitle.removeAttribute('title');
    ui.videoKeyLabel.textContent = '';
    ui.memoryLabel.textContent = '未记忆';
    ui.memoryLabel.dataset.state = 'empty';
    setPresetActive(null);
  }

  function setPresetActive(rate) {
    for (const [presetRate, button] of presetButtons) {
      const active = Number.isFinite(rate) && Math.abs(presetRate - rate) < 0.001;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function renderMemory(state) {
    const memoryRate = Number(state.memoryRate);

    if (state.isMemoryRecord && Number.isFinite(memoryRate)) {
      if (state.autoApplied) {
        ui.memoryLabel.textContent = `已恢复 ${formatSpeed(memoryRate)}×`;
        ui.memoryLabel.dataset.state = 'auto';
      } else {
        ui.memoryLabel.textContent = `已记住 ${formatSpeed(memoryRate)}×`;
        ui.memoryLabel.dataset.state = 'saved';
      }
      return;
    }

    ui.memoryLabel.textContent = state.settings?.memoryScope === 'off' ? '记忆已关闭' : '未记忆';
    ui.memoryLabel.dataset.state = 'empty';
  }

  function renderOutsideBilibili() {
    state = null;
    hideVideoInfo();
    setControlsEnabled(false);
    setStatus('off', '未连接');
    ui.speedValue.textContent = '--';
    ui.speedHint.textContent = '请先打开 B 站视频页面';
    setNotice('这个扩展只在 bilibili.com 的视频页生效。');
  }

  function renderNotInjected() {
    state = null;
    hideVideoInfo();
    setControlsEnabled(false);
    setStatus('warn', '待刷新');
    ui.speedValue.textContent = '--';
    ui.speedHint.textContent = '页面还没有加载扩展脚本';
    setNotice('安装或更新扩展后，需要刷新已打开的 B 站页面。', { reload: true });
  }

  function renderState(nextState) {
    state = nextState || null;

    if (!state || !state.hasVideo) {
      hideVideoInfo();
      setControlsEnabled(false);
      setStatus('warn', '无视频');
      ui.speedValue.textContent = '--';
      ui.speedHint.textContent = '当前页面没有可调节的视频';
      setNotice('打开任意 B 站视频播放页后，再回来试试。');
      return;
    }

    const rate = Number(state.rate);
    const customRate = Number(state.customRate);
    const step = Number(state.step) || DEFAULT_SETTINGS.step;

    setControlsEnabled(true);
    setStatus('ready', '已连接');

    ui.videoInfo.hidden = false;
    ui.videoTitle.textContent = state.title || '当前 B 站视频';
    ui.videoTitle.title = state.title || '';
    ui.videoKeyLabel.textContent = state.videoLabel || '';
    renderMemory(state);

    ui.speedValue.textContent = formatSpeed(rate);
    ui.decreaseMain.textContent = `−${formatStep(step)}`;
    ui.increaseMain.textContent = `+${formatStep(step)}`;
    ui.keyDecrease.textContent = `减速 ${formatStep(step)}×`;
    ui.keyIncrease.textContent = `提速 ${formatStep(step)}×`;
    setPresetActive(rate);

    if (state.isNormal) {
      ui.speedHint.textContent = Number.isFinite(customRate) && Math.abs(customRate - 1) > 0.001
        ? `正常倍速 · 按 Z 切到 ${formatSpeed(customRate)}×`
        : '正常倍速 · 按 Z 切换到自定义倍速';
    } else {
      ui.speedHint.textContent = `自定义倍速 · 按 Z 回到 ${formatSpeed(1)}×`;
    }

    setNotice('');
  }

  function sendToTab(payload) {
    return new Promise((resolve, reject) => {
      if (!activeTabId) {
        reject(new Error('没有可用的标签页'));
        return;
      }

      try {
        chrome.tabs.sendMessage(activeTabId, payload, { frameId: 0 }, (response) => {
          const error = chrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  async function run(payload) {
    if (!activeTabId) return;

    const seq = ++requestSeq;
    try {
      const response = await sendToTab(payload);
      if (!response) throw new Error('没有收到页面响应');
      if (seq !== requestSeq) return;
      renderState(response);
      if (response.error) setNotice(response.error);
    } catch {
      if (seq === requestSeq) renderNotInjected();
    }
  }

  function onPopupKeyDown(event) {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.repeat || !state?.hasVideo) return;

    const key = String(event.key || '').toLowerCase();
    if (key !== 'x' && key !== 'c' && key !== 'z') return;

    event.preventDefault();

    if (key === 'x') {
      run({ type: 'ADJUST', direction: -1 });
    } else if (key === 'c') {
      run({ type: 'ADJUST', direction: 1 });
    } else {
      run({ type: 'TOGGLE' });
    }
  }

  function queryActiveTab() {
    return new Promise((resolve) => {
      chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
        resolve(tabs?.[0] || null);
      });
    });
  }

  async function init() {
    if (!globalThis.chrome?.tabs?.query || !globalThis.chrome?.runtime?.id) {
      renderOutsideBilibili();
      return;
    }

    const tab = await queryActiveTab();
    if (!tab?.id) {
      renderOutsideBilibili();
      return;
    }

    activeTabId = tab.id;
    const url = tab.url || tab.pendingUrl || '';

    if (!url || !isBilibiliUrl(url)) {
      renderOutsideBilibili();
      return;
    }

    try {
      const response = await sendToTab({ type: 'GET_STATE' });
      if (!response) throw new Error('没有收到页面响应');
      renderState(response);
    } catch {
      renderNotInjected();
    }
  }

  for (const rate of PRESET_RATES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preset';
    button.dataset.rate = String(rate);
    button.textContent = `${formatSpeed(rate)}×`;
    button.setAttribute('aria-label', `切换到 ${formatSpeed(rate)} 倍速`);
    button.setAttribute('aria-pressed', 'false');
    button.disabled = true;
    button.addEventListener('click', () => run({ type: 'SET_RATE', rate }));
    ui.presetList.appendChild(button);
    presetButtons.set(rate, button);
  }

  ui.decrease.addEventListener('click', () => {
    run({ type: 'ADJUST', direction: -1 });
  });

  ui.reset.addEventListener('click', () => {
    run({ type: 'SET_RATE', rate: 1 });
  });

  ui.increase.addEventListener('click', () => {
    run({ type: 'ADJUST', direction: 1 });
  });

  ui.toggle.addEventListener('click', () => {
    run({ type: 'TOGGLE' });
  });

  ui.openSettings.addEventListener('click', () => {
    try {
      chrome.runtime.openOptionsPage();
      window.close();
    } catch {
      setNotice('无法打开设置页，请从扩展详情中进入选项。');
    }
  });

  ui.reloadPage.addEventListener('click', () => {
    if (!activeTabId) return;
    try {
      chrome.tabs.reload(activeTabId);
      window.close();
    } catch {
      setNotice('刷新失败，请手动刷新当前页面。');
    }
  });

  document.addEventListener('keydown', onPopupKeyDown);
  init();
})();
