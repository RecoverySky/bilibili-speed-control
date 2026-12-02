/**
 * 共享配置：content script、popup、options、service worker 共同使用。
 * 通过 globalThis.BiliSpeed 暴露，避免各页面重复维护默认值。
 */
(() => {
  'use strict';

  const RATE_MIN = 0.1;
  const RATE_MAX = 16;
  const NORMAL_RATE = 1;
  const DEFAULT_CUSTOM_RATE = 1.5;
  const MAX_VIDEO_RECORDS = 250;

  const STORAGE = Object.freeze({
    settings: 'biliSpeedSettings',
    custom: 'biliSpeedCustomRate',
    videos: 'biliSpeedVideoRates',
  });

  const DEFAULT_SETTINGS = Object.freeze({
    autoApply: true,
    memoryScope: 'per-video',
    step: 0.1,
    holdDelay: 350,
    holdInterval: 120,
    showToast: true,
    showBadge: true,
  });

  const PRESET_RATES = Object.freeze([0.75, 1, 1.25, 1.5, 2]);
  const MEMORY_SCOPES = Object.freeze(['per-video', 'global', 'off']);

  const roundRate = (value) => Math.round(Number(value) * 100) / 100;

  const clampNumber = (value, min, max, fallback) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  };

  const clampRate = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return NORMAL_RATE;
    return Math.min(RATE_MAX, Math.max(RATE_MIN, roundRate(number)));
  };

  const isNormal = (value) => Math.abs(Number(value) - NORMAL_RATE) < 0.001;

  const formatRate = (value) => {
    const text = roundRate(value).toFixed(2).replace(/0$/, '');
    return `${text}×`;
  };

  const formatStep = (value) => {
    const rate = clampNumber(value, 0.01, 1, DEFAULT_SETTINGS.step);
    return roundRate(rate).toFixed(2).replace(/0$/, '');
  };

  const formatBadge = (value) => {
    const rate = clampRate(value);
    return roundRate(rate).toString();
  };

  function sanitizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};

    return {
      autoApply: source.autoApply !== false,
      memoryScope: MEMORY_SCOPES.includes(source.memoryScope)
        ? source.memoryScope
        : DEFAULT_SETTINGS.memoryScope,
      step: roundRate(clampNumber(source.step, 0.01, 1, DEFAULT_SETTINGS.step)),
      holdDelay: Math.round(clampNumber(source.holdDelay, 150, 1000, DEFAULT_SETTINGS.holdDelay)),
      holdInterval: Math.round(clampNumber(source.holdInterval, 60, 500, DEFAULT_SETTINGS.holdInterval)),
      showToast: source.showToast !== false,
      showBadge: source.showBadge !== false,
    };
  }

  function sanitizeVideoRates(raw) {
    if (!raw || typeof raw !== 'object') return {};

    const result = {};
    for (const [key, record] of Object.entries(raw)) {
      if (typeof key !== 'string' || !record || typeof record !== 'object') continue;

      const rate = Number(record.rate);
      if (!Number.isFinite(rate)) continue;

      const customRate = Number(record.customRate);
      result[key] = {
        rate: clampRate(rate),
        customRate: Number.isFinite(customRate) ? clampRate(customRate) : clampRate(rate),
        updatedAt: Number.isFinite(Number(record.updatedAt)) ? Number(record.updatedAt) : 0,
      };
    }
    return result;
  }

  function pruneVideoRates(raw) {
    const records = sanitizeVideoRates(raw);
    const entries = Object.entries(records);
    const global = entries.find(([key]) => key === '__global__');
    const rest = entries
      .filter(([key]) => key !== '__global__')
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_VIDEO_RECORDS - (global ? 1 : 0));

    const result = {};
    if (global) result.__global__ = global[1];
    for (const [key, record] of rest) result[key] = record;
    return result;
  }

  globalThis.BiliSpeed = Object.freeze({
    RATE_MIN,
    RATE_MAX,
    NORMAL_RATE,
    DEFAULT_CUSTOM_RATE,
    MAX_VIDEO_RECORDS,
    STORAGE,
    DEFAULT_SETTINGS,
    PRESET_RATES,
    MEMORY_SCOPES,
    roundRate,
    clampRate,
    isNormal,
    formatRate,
    formatStep,
    formatBadge,
    sanitizeSettings,
    sanitizeVideoRates,
    pruneVideoRates,
  });
})();
