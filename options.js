(() => {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    STORAGE,
    sanitizeSettings,
  } = globalThis.BiliSpeed;

  const ui = {
    autoApply: document.getElementById('autoApply'),
    memoryScope: document.getElementById('memoryScope'),
    step: document.getElementById('step'),
    holdDelay: document.getElementById('holdDelay'),
    holdInterval: document.getElementById('holdInterval'),
    showToast: document.getElementById('showToast'),
    showBadge: document.getElementById('showBadge'),
    memoryCount: document.getElementById('memoryCount'),
    clearMemory: document.getElementById('clearMemory'),
    resetDefaults: document.getElementById('resetDefaults'),
    saveStatus: document.getElementById('saveStatus'),
    version: document.getElementById('version'),
  };

  let current = sanitizeSettings(DEFAULT_SETTINGS);
  let saveTimer = 0;
  let statusTimer = 0;

  function setStatus(text, state = 'ok') {
    ui.saveStatus.textContent = text;
    ui.saveStatus.dataset.state = state;

    if (statusTimer) window.clearTimeout(statusTimer);
    if (state !== 'error') {
      statusTimer = window.setTimeout(() => {
        statusTimer = 0;
        ui.saveStatus.textContent = '设置会自动保存';
        ui.saveStatus.dataset.state = 'ok';
      }, 1800);
    }
  }

  function normalizeNumber(input, min, max, fallback, integer = false) {
    if (input.value.trim() === '') {
      input.value = String(fallback);
      return fallback;
    }

    const value = Number(input.value);
    if (!Number.isFinite(value)) {
      input.value = String(fallback);
      return fallback;
    }

    const clamped = Math.min(max, Math.max(min, value));
    const normalized = integer ? Math.round(clamped) : Math.round(clamped * 100) / 100;
    input.value = String(normalized);
    return normalized;
  }

  function render(settings) {
    current = sanitizeSettings(settings);
    ui.autoApply.checked = current.autoApply;
    ui.memoryScope.value = current.memoryScope;
    ui.step.value = String(current.step);
    ui.holdDelay.value = String(current.holdDelay);
    ui.holdInterval.value = String(current.holdInterval);
    ui.showToast.checked = current.showToast;
    ui.showBadge.checked = current.showBadge;
  }

  function readForm() {
    const step = normalizeNumber(ui.step, 0.01, 1, current.step);
    const holdDelay = normalizeNumber(ui.holdDelay, 150, 1000, current.holdDelay, true);
    const holdInterval = normalizeNumber(ui.holdInterval, 60, 500, current.holdInterval, true);

    return sanitizeSettings({
      autoApply: ui.autoApply.checked,
      memoryScope: ui.memoryScope.value,
      step,
      holdDelay,
      holdInterval,
      showToast: ui.showToast.checked,
      showBadge: ui.showBadge.checked,
    });
  }

  function saveSettings() {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }

    const next = readForm();
    setStatus('保存中…', 'pending');

    try {
      chrome.storage.local.set({ [STORAGE.settings]: next }, () => {
        if (chrome.runtime.lastError) {
          setStatus('保存失败，请重试', 'error');
          return;
        }
        current = next;
        setStatus('已保存');
        refreshMemory();
      });
    } catch {
      setStatus('保存失败，请重试', 'error');
    }
  }

  function queueSave() {
    setStatus('保存中…', 'pending');
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveSettings, 180);
  }

  function refreshMemory() {
    try {
      chrome.storage.local.get({ [STORAGE.videos]: {} }, (stored) => {
        const records = stored?.[STORAGE.videos] || {};
        const keys = Object.keys(records);
        const videoCount = keys.filter((key) => key !== '__global__').length;
        const hasGlobal = keys.includes('__global__');

        if (current.memoryScope === 'off') {
          ui.memoryCount.textContent = '视频记忆当前已关闭，不会写入新的记录。';
        } else if (videoCount === 0 && !hasGlobal) {
          ui.memoryCount.textContent = '还没有视频记忆。调过一次倍速后，下次打开会自动恢复。';
        } else {
          const parts = [];
          if (videoCount) parts.push(`已记住 ${videoCount} 个视频`);
          if (hasGlobal) parts.push('全站统一倍速已记录');
          ui.memoryCount.textContent = `${parts.join(' · ')}。`;
        }
      });
    } catch {
      ui.memoryCount.textContent = '暂时无法读取视频记忆。';
    }
  }

  function clearMemory() {
    if (!window.confirm('确定清除所有视频记忆吗？当前视频的速度不会被改变。')) return;

    try {
      chrome.storage.local.set({ [STORAGE.videos]: {} }, () => {
        if (chrome.runtime.lastError) {
          setStatus('清除失败，请重试', 'error');
          return;
        }
        setStatus('视频记忆已清除');
        refreshMemory();
      });
    } catch {
      setStatus('清除失败，请重试', 'error');
    }
  }

  function resetDefaults() {
    render(DEFAULT_SETTINGS);
    saveSettings();
  }

  ui.autoApply.addEventListener('change', queueSave);
  ui.memoryScope.addEventListener('change', () => {
    queueSave();
    refreshMemory();
  });
  ui.step.addEventListener('change', queueSave);
  ui.holdDelay.addEventListener('change', queueSave);
  ui.holdInterval.addEventListener('change', queueSave);
  ui.showToast.addEventListener('change', queueSave);
  ui.showBadge.addEventListener('change', queueSave);
  ui.resetDefaults.addEventListener('click', resetDefaults);
  ui.clearMemory.addEventListener('click', clearMemory);

  try {
    ui.version.textContent = `v${chrome.runtime.getManifest().version}`;
  } catch {
    ui.version.textContent = 'v1.3.0';
  }

  try {
    chrome.storage.local.get({
      [STORAGE.settings]: DEFAULT_SETTINGS,
      [STORAGE.videos]: {},
    }, (stored) => {
      render(stored?.[STORAGE.settings] || DEFAULT_SETTINGS);
      refreshMemory();
    });
  } catch {
    render(DEFAULT_SETTINGS);
    ui.memoryCount.textContent = '暂时无法读取设置。';
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[STORAGE.videos]) refreshMemory();
    });
  } catch {
    // 非扩展环境下不注册监听。
  }
})();
