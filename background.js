importScripts('common.js');

const { STORAGE, formatRate, formatBadge, isNormal } = globalThis.BiliSpeed;

function clearBadge(tabId) {
  chrome.action.setBadgeText({ tabId, text: '' });
  chrome.action.setTitle({ tabId, title: 'B站倍速快捷键' });
}

function setBadge(tabId, rate, visible) {
  if (!visible || !Number.isFinite(rate) || isNormal(rate)) {
    clearBadge(tabId);
    return;
  }

  const text = formatBadge(rate);
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#00AEEC' });

  if (typeof chrome.action.setBadgeTextColor === 'function') {
    chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' });
  }

  chrome.action.setBadgeText({ tabId, text: text.length > 4 ? text.slice(0, 4) : text });
  chrome.action.setTitle({ tabId, title: `B站倍速 · ${formatRate(rate)}` });
}

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'SPEED_BADGE' || !sender.tab?.id) return;
  setBadge(sender.tab.id, Number(message.rate), message.visible === true);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') clearBadge(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const next = changes[STORAGE.settings]?.newValue;
  if (next && next.showBadge === false) {
    chrome.tabs.query({}, (tabs) => {
      for (const tab of tabs) {
        if (tab.id) clearBadge(tab.id);
      }
    });
  }
});
