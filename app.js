"use strict";

// Demo market data. Quotes are simulated by the existing market feed.
const markets = [
  { id: "XAU", name: "Gold", symbol: "XAUUSD", price: 4726.40, change: 0.18, dayOpen: 4717.91, dayHigh: 4742.85, dayLow: 4709.30, icon: "Au", iconClass: "xau", color: "#e7c96f", volatility: 0.0007, volumeUnit: "oz" },
  { id: "EURUSD", name: "Euro / US Dollar", symbol: "EURUSD", price: 1.0853, change: -0.12, icon: "€", iconClass: "eur", color: "#78aefe", volatility: 0.00035, volumeUnit: "EUR", dayVolume: 2300000, pricePrecision: 5 },
  { id: "BTCUSD", name: "Bitcoin / US Dollar", symbol: "BTCUSD", price: 96500, change: 0.42, icon: "₿", iconClass: "btc", color: "#f7a94b", volatility: 0.0015, volumeUnit: "BTC", dayVolume: 1850 },
];

const legacyMarkets = [
  { id: "EUR", name: "Euro (legacy)", symbol: "EUR/KES", price: 151.346, change: 0, icon: "€", iconClass: "eur", color: "#78aefe", volatility: 0.0005, volumeUnit: "EUR" },
  { id: "GBP", name: "Pound (legacy)", symbol: "GBP/KES", price: 173.81, change: 0, icon: "£", iconClass: "gbp", color: "#c1a8ff", volatility: 0.00055, volumeUnit: "GBP" },
];

const state = {
  activeMarket: "XAU",
  timeframe: "15sec",
  balance: 76.85, realTestBalance: 0,
  realTestTransactions: [],
  realTestPositions: [],
  realTestHistory: [],
  fundsAction: "deposit",
  userId: null,
  userPhone: "",
  accountMode: "demo",
  positions: [],
  history: [],
  demoDeposits: [],
  watchlist: ["XAU", "EURUSD", "BTCUSD"],
  showingHistory: false,
  candles: [],
  visibleCandles: 72,
  candleOffset: 0,
  priceZoom: 1,
  priceOffset: 0,
  isSubmittingTrade: false,
  isSubmittingTransfer: false,
  tradeDisplay: null,
  tradeResultTimeout: null,
  pendingMegapayDeposit: null,
  megapayStatusPollTimer: null,
  megapayStatusPollAttempts: 0,
  isMegapayStatusPolling: false,
  quoteErrorNotified: false,
  marketQuoteLoading: false,
  initialized: false,
  marketUpdateInterval: null,
  sentimentInterval: null,
  candleTimerInterval: null,
  liveTickInterval: null,
};

markets.forEach((market) => {
  market.dayOpen = market.price / (1 + market.change / 100);
  market.dayHigh = market.price * 1.0097;
  market.dayLow = market.price * 0.9904;
  market.dayVolume = market.dayVolume || 128400;
});

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));
const marketById = (id) => markets.find((market) => market.id === id) || legacyMarkets.find((market) => market.id === id);
const activeMarket = () => marketById(state.activeMarket);
const amountInput = $("#trade-amount");
const compactCurrency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
// AI Auto Trade is additive and routes every order through the existing placeTrade() flow.
let aiAutoTradeSession = null;
let aiAutoTradeAudioContext = null;

let aiAutoTradeOverlayPlaceholder = null;
let aiAutoTradeOverlayTimer = null;

function showAiAutoTradePositionsOverlay() {
  const view = $("#ai-position-view");
  if (!view) return;

  if (!aiAutoTradeOverlayPlaceholder) {
    aiAutoTradeOverlayPlaceholder = document.createComment("ai-position-view-location");
    view.parentNode?.insertBefore(aiAutoTradeOverlayPlaceholder, view);
  }

  if (view.parentNode !== document.body) {
    document.body.appendChild(view);
  }

  if (aiAutoTradeOverlayTimer) {
    clearTimeout(aiAutoTradeOverlayTimer);
    aiAutoTradeOverlayTimer = null;
  }

  document.body.classList.add("ai-auto-trade-overlay-active");
  view.classList.add("ai-position-overlay");
}

function hideAiAutoTradePositionsOverlay() {
  const view = $("#ai-position-view");

  document.body.classList.remove("ai-auto-trade-overlay-active");
  view?.classList.remove("ai-position-overlay");

  if (view && aiAutoTradeOverlayPlaceholder?.parentNode) {
    aiAutoTradeOverlayPlaceholder.parentNode.insertBefore(
      view,
      aiAutoTradeOverlayPlaceholder
    );
    aiAutoTradeOverlayPlaceholder.remove();
  }

  aiAutoTradeOverlayPlaceholder = null;
  aiAutoTradeOverlayTimer = null;
}

const timeframeDurations = {
  "15sec": 15_000,
  "30sec": 30_000,
  "1min": 60_000
};
const KES_PER_USD = 130.12;
const DISPLAY_CURRENCY_STORAGE_KEY = "nexatrade-display-currency";
let displayCurrency = (() => {
  try {
    return localStorage.getItem(DISPLAY_CURRENCY_STORAGE_KEY) === "USD" ? "USD" : "KES";
  } catch (_) {
    return "KES";
  }
})();
const kesCurrencyFormatter = new Intl.NumberFormat("en-KE", {
  style: "currency",
  currency: "KES",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const MEGAPAY_STATUS_POLL_INTERVAL_MS = 12_000;
const MEGAPAY_STATUS_MAX_POLLS = 20;
const supabaseConfig = window.NEXATRADE_SUPABASE_CONFIG || {};
let supabaseClient = null;
let supabaseSetupError = "";
let pendingBankWithdrawalRequest = null;

let chartCanvas = null;
let chartCtx = null;
let chartResizeObserver = null;
let chartRefreshTimer = null;
let chartNeedsRedraw = true;
let chartPointer = { down: false, x: 0, y: 0, offset: 0, priceOffset: 0, moved: false };
const chartActivePointers = new Map();
let chartPinchState = null;

function getChartContainer() {
  return $("#index-chart")?.parentElement || $(".im-chart-wrap") || $(".chart-container");
}

function getChartCanvas() {
  return $("#index-chart");
}

function resizeChartCanvas() {
  const canvas = getChartCanvas();
  const container = getChartContainer();
  if (!canvas || !container) return null;
  const width = Math.max(320, Math.floor(container.clientWidth || 600));
  const height = Math.max(220, Math.floor(container.clientHeight || 390));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const pixelWidth = Math.floor(width * dpr);
  const pixelHeight = Math.floor(height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  chartCanvas = canvas;
  chartCtx = ctx;
  return { canvas, ctx, width, height, dpr };
}

function refreshChartDisplay() {
  chartNeedsRedraw = true;
  drawChart();
}

function scheduleChartRefresh(delay = 60) {
  if (chartRefreshTimer) clearTimeout(chartRefreshTimer);
  chartRefreshTimer = setTimeout(() => {
    chartRefreshTimer = null;
    try { refreshChartDisplay(); } catch (_) { }
  }, delay);
}

if (!window.supabase) {
  supabaseSetupError = "Supabase’s browser library did not load. Check your internet connection and reload.";
} else if (!supabaseConfig.url || !supabaseConfig.publishableKey) {
  supabaseSetupError = "Supabase isn’t configured. Add your project URL and public publishable key to supabase-config.js.";
} else {
  try {
    supabaseClient = window.supabase.createClient(
      supabaseConfig.url,
      supabaseConfig.publishableKey,
      {
        global: {
          headers: {
            apikey: supabaseConfig.publishableKey
          }
        }
      }
    );
  } catch (error) {
    supabaseSetupError = `Supabase configuration is invalid: ${error instanceof Error ? error.message : "check the project URL and public key."}`;
  }
}

function formatExactPrice(market, value) {
  const digits = market && Number.isInteger(market.pricePrecision)
    ? market.pricePrecision
    : Math.abs(value) < 10 ? 4 : 2;
  return `$${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value)}`;
}

function formatChange(value) {
  return `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}%`;
}

function formatMarketVolume(market) {
  const volume = Number(market.dayVolume || 0);
  const formatted = volume >= 1000000
    ? `${(volume / 1000000).toFixed(1)}M`
    : volume >= 1000
      ? `${(volume / 1000).toFixed(1)}K`
      : `${Math.round(volume)}`;
  return `${formatted} ${market.volumeUnit || "units"}`;
}

function money(value) {
  const amount = Number(value) || 0;
  return displayCurrency === "KES"
    ? kesCurrencyFormatter.format(amount * KES_PER_USD)
    : compactCurrency.format(amount);
}

function usdToDisplayAmount(value) {
  const amount = Number(value) || 0;
  return displayCurrency === "KES" ? amount * KES_PER_USD : amount;
}

function displayAmountToUsd(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? (displayCurrency === "KES" ? amount / KES_PER_USD : amount)
    : NaN;
}

function syncDisplayCurrencyInputs() {
  const symbol = displayCurrency === "KES" ? "KSh" : "$";

  const currencyLabel = $("#trade-currency-label");
  if (currencyLabel) currencyLabel.textContent = displayCurrency;

  const currencySymbol = $("#trade-currency-symbol");
  if (currencySymbol) currencySymbol.textContent = symbol;

  const profitLabel = $("#ai-auto-profit-target")?.closest("label")?.querySelector("span");
  if (profitLabel) profitLabel.textContent = `PROFIT TARGET (${displayCurrency})`;

  const stopLabel = $("#ai-auto-stop-loss")?.closest("label")?.querySelector("span");
  if (stopLabel) stopLabel.textContent = `STOP LOSS (${displayCurrency})`;

  const fundsAmountSymbol = $("#funds-amount-symbol");
  if (fundsAmountSymbol) fundsAmountSymbol.textContent = symbol;
  const fundsAmountInput = $("#funds-amount");
  if (fundsAmountInput) {
    fundsAmountInput.setAttribute("aria-label", `Deposit or withdrawal amount in ${displayCurrency}`);
    const fundsAction = $("#funds-action")?.value || "deposit";
    const minimumUsd = fundsAction === "set" ? 0 : fundsAction === "withdrawal" ? 4.62 : 0.77;
    fundsAmountInput.min = (Math.ceil(usdToDisplayAmount(minimumUsd) * 100) / 100).toFixed(2);
  }
  const fundsAmountLabel = document.querySelector("#funds-amount-field label");
  if (fundsAmountLabel) {
    const fundsAction = $("#funds-action")?.value || "deposit";
    fundsAmountLabel.textContent = fundsAction === "set"
      ? `NEW DEMO BALANCE IN ${displayCurrency}`
      : state.accountMode === "demo"
        ? `DEMO AMOUNT IN ${displayCurrency}`
        : `AMOUNT IN ${displayCurrency}`;
  }

  if (amountInput) {
    amountInput.min = (Math.ceil(usdToDisplayAmount(MIN_POSITION) * 100) / 100).toFixed(2);
    amountInput.setAttribute("aria-label", `Trade amount in ${displayCurrency}`);
  }

  $$(".amount-presets button").forEach((button) => {
    if (button.dataset.amount !== "max") {
      button.textContent = money(Number(button.dataset.amount));
    }
  });
}

function syncDisplayCurrencyButtons() {
  $$("[data-display-currency]").forEach((button) => {
    const selected = button.dataset.displayCurrency === displayCurrency;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

function setDisplayCurrency(currency) {
  const nextCurrency = currency === "KES" ? "KES" : "USD";

  if (nextCurrency !== displayCurrency) {
    const factor = nextCurrency === "KES" ? KES_PER_USD : 1 / KES_PER_USD;

    [amountInput, $("#ai-auto-profit-target"), $("#ai-auto-stop-loss"), $("#funds-amount")]
      .filter(Boolean)
      .forEach((input) => {
        if (input.value.trim() !== "") {
          input.value = (Number(input.value) * factor).toFixed(2);
        }
      });
  }

  displayCurrency = nextCurrency;

  try {
    localStorage.setItem(DISPLAY_CURRENCY_STORAGE_KEY, displayCurrency);
  } catch (error) {
    console.warn("Could not save display currency preference.", error);
  }

  syncDisplayCurrencyButtons();
  syncDisplayCurrencyInputs();

  renderBalance();
  updateOrderEstimate();
  renderPositions();
  renderDemoDeposits();
  renderTradeResult();
  renderAiAutoTradePositions();
  updateAiAutoTradeDisplay();
}

function getErrorMessage(error, fallback) {
  if (error instanceof Error) return error.message;
  if (error && typeof error.message === "string" && error.message) return error.message;
  return fallback;
}

function getTimeframeInterval() {
  const interval = timeframeDurations[state.timeframe];
  if (!interval) throw new Error(`Unsupported chart timeframe: ${state.timeframe}`);
  return interval;
}

function formatChartAxisPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  const abs = Math.abs(number);
  const digits = abs >= 1000 ? 2 : abs >= 10 ? 2 : abs >= 1 ? 4 : 6;
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(number);
}

function formatChartTimeLabel(startedAt, includeSeconds = true) {
  const date = new Date(Number(startedAt));
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(includeSeconds ? { second: "2-digit" } : {}),
    hour12: false,
  });
}

function getChartReferencePrice(market) {
  const candidates = [];
  const pushValue = (value) => {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) candidates.push(n);
  };

  if (market && market.id === state.activeMarket) {
    (state.candles || []).slice(-40).forEach((candle) => {
      if (!candle) return;
      pushValue(candle.open);
      pushValue(candle.high);
      pushValue(candle.low);
      pushValue(candle.close);
    });
  }

  if (candidates.length) {
    const sorted = [...candidates].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const inliers = candidates.filter((value) => value >= median / 4 && value <= median * 4);
    const pool = inliers.length ? inliers : candidates;
    const poolSorted = [...pool].sort((a, b) => a - b);
    const ref = poolSorted[Math.floor(poolSorted.length / 2)];
    const dayOpen = Number(market?.dayOpen);
    if (Number.isFinite(dayOpen) && dayOpen > 0 && (ref > dayOpen * 5 || ref < dayOpen / 5)) {
      return dayOpen;
    }
    if (Number.isFinite(ref) && ref > 0) return ref;
  }

  const dayOpen = Number(market?.dayOpen);
  if (Number.isFinite(dayOpen) && dayOpen > 0) return dayOpen;
  const price = Number(market?.price);
  if (Number.isFinite(price) && price > 0 && price < 100000) return price;
  return 4726.4;
}

function isPlausibleMarketPrice(price, reference) {
  const n = Number(price);
  const ref = Number(reference);
  return Number.isFinite(n) && n > 0 && Number.isFinite(ref) && ref > 0 && n >= ref / 4 && n <= ref * 4;
}

function sanitizeMarketPrice(price, market, reference = getChartReferencePrice(market)) {
  const n = Number(price);
  if (isPlausibleMarketPrice(n, reference)) return n;
  return reference;
}

function repairMarketChartState(market = activeMarket()) {
  if (!market) return getChartReferencePrice(market);
  const reference = getChartReferencePrice(market);
  let lastSaneClose = reference;

  (state.candles || []).forEach((candle) => {
    if (!candle) return;
    const raw = [candle.open, candle.high, candle.low, candle.close].map((value) => Number(value));
    const finite = raw.filter((value) => Number.isFinite(value) && value > 0);
    const pool = finite.filter((value) => isPlausibleMarketPrice(value, reference));
    const base = pool.length ? pool[pool.length - 1] : lastSaneClose;
    const open = isPlausibleMarketPrice(candle.open, reference) ? Number(candle.open) : base;
    const close = isPlausibleMarketPrice(candle.close, reference) ? Number(candle.close) : open;
    let high = isPlausibleMarketPrice(candle.high, reference) ? Number(candle.high) : Math.max(open, close);
    let low = isPlausibleMarketPrice(candle.low, reference) ? Number(candle.low) : Math.min(open, close);
    high = Math.max(high, open, close);
    low = Math.min(low, open, close);
    candle.open = open;
    candle.high = high;
    candle.low = Math.max(0.0001, low);
    candle.close = close;
    lastSaneClose = close;
  });

  market.price = sanitizeMarketPrice(market.price, market, lastSaneClose || reference);
  const dayOpen = Number(market.dayOpen);
  if (!Number.isFinite(dayOpen) || dayOpen <= 0 || !isPlausibleMarketPrice(dayOpen, reference)) {
    market.dayOpen = reference / (1 + (Number(market.change) || 0) / 100);
  }
  if (!isPlausibleMarketPrice(market.dayHigh, reference)) {
    market.dayHigh = market.price;
  }
  if (!isPlausibleMarketPrice(market.dayLow, reference)) {
    market.dayLow = market.price;
  }
  market.dayHigh = Math.max(market.dayHigh, market.price);
  market.dayLow = Math.min(market.dayLow, market.price);
  market.change = (market.price / Math.max(0.0001, market.dayOpen) - 1) * 100;
  return market.price;
}

function getVisibleChartSlice() {
  const candles = state.candles || [];
  const total = candles.length;
  if (!total) return { candles: [], start: 0, end: 0 };
  const count = Math.max(12, Math.min(total, Math.round(state.visibleCandles || 48)));
  const maxOffset = Math.max(0, total - count);
  state.candleOffset = Math.max(0, Math.min(maxOffset, Math.round(state.candleOffset || 0)));
  const end = total - state.candleOffset;
  const start = Math.max(0, end - count);
  return { candles: candles.slice(start, end), start, end };
}

function getChartPriceBounds(visibleCandles) {
  const market = activeMarket();
  const values = [];
  (visibleCandles || []).forEach((c) => {
    if (!c) return;
    [c.open, c.high, c.low, c.close].forEach((v) => {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) values.push(n);
    });
  });
  if (!values.length) {
    const price = Number(market?.price) || 1;
    const high = price * 1.001;
    const low = price * 0.999;
    const span = (high - low) / Math.max(0.4, state.priceZoom || 1);
    const mid = ((high + low) / 2) + (state.priceOffset || 0) * span;
    const padded = span * 0.12;
    return { min: mid - span / 2 - padded, max: mid + span / 2 + padded };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const minRef = median / 4;
  const maxRef = median * 4;
  let filtered = values.filter((v) => v >= minRef && v <= maxRef);
  if (!filtered.length) filtered = values;

  let high = -Infinity;
  let low = Infinity;
  filtered.forEach((v) => {
    if (v > high) high = v;
    if (v < low) low = v;
  });

  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    const price = Number(market?.price) || 1;
    high = price * 1.001;
    low = price * 0.999;
  }
  if (high <= low) high = low + Math.max(Math.abs(low) * 0.0002, 0.01);
  const span = (high - low) / Math.max(0.4, state.priceZoom || 1);
  const mid = ((high + low) / 2) + (state.priceOffset || 0) * span;
  const padded = span * 0.12;
  return { min: mid - span / 2 - padded, max: mid + span / 2 + padded };
}

function ensureChart() {
  const setup = resizeChartCanvas();
  if (!setup) return null;
  if (!chartResizeObserver && typeof ResizeObserver !== "undefined") {
    const container = getChartContainer();
    if (container) {
      chartResizeObserver = new ResizeObserver(() => scheduleChartRefresh(40));
      chartResizeObserver.observe(container);
    }
  }
  const canvas = getChartCanvas();
  if (canvas && !canvas.dataset.imChartBound) {
    canvas.dataset.imChartBound = "1";
    const getPinchDistance = (points) => {
      if (points.length < 2) return 0;
      const dx = points[0].x - points[1].x;
      const dy = points[0].y - points[1].y;
      return Math.hypot(dx, dy);
    };

    canvas.addEventListener("pointerdown", (event) => {
      chartActivePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      try { canvas.setPointerCapture(event.pointerId); } catch (_) { }
      const points = Array.from(chartActivePointers.values());
      if (points.length >= 2) {
        chartPinchState = {
          distance: getPinchDistance(points),
          visibleCandles: state.visibleCandles || 72,
          priceZoom: state.priceZoom || 1,
        };
        chartPointer.down = false;
      } else {
        chartPinchState = null;
        chartPointer.down = true;
        chartPointer.moved = false;
        chartPointer.x = event.clientX;
        chartPointer.y = event.clientY;
        chartPointer.offset = state.candleOffset || 0;
        chartPointer.priceOffset = state.priceOffset || 0;
      }
    });

    canvas.addEventListener("pointermove", (event) => {
      if (!chartActivePointers.has(event.pointerId)) return;
      chartActivePointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const points = Array.from(chartActivePointers.values());

      if (points.length >= 2) {
        const distance = getPinchDistance(points);
        if (!chartPinchState || !chartPinchState.distance) {
          chartPinchState = {
            distance: distance || 1,
            visibleCandles: state.visibleCandles || 72,
            priceZoom: state.priceZoom || 1,
          };
          return;
        }
        const ratio = distance / chartPinchState.distance;
        if (Number.isFinite(ratio) && ratio > 0) {
          const total = (state.candles || []).length || 300;
          const nextVisible = Math.max(20, Math.min(total, Math.round(chartPinchState.visibleCandles / ratio)));
          state.visibleCandles = nextVisible;
          drawChart();
        }
        return;
      }

      if (!chartPointer.down) return;
      const dx = event.clientX - chartPointer.x;
      const dy = event.clientY - chartPointer.y;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) chartPointer.moved = true;
      const { candles } = getVisibleChartSlice();
      const barWidth = Math.max(6, (canvas.clientWidth - 78) / Math.max(1, candles.length || state.visibleCandles || 48));
      const deltaBars = Math.round(dx / barWidth);
      state.candleOffset = Math.max(0, chartPointer.offset + deltaBars);
      const plotH = Math.max(20, (canvas.clientHeight || 0) - 24);
      state.priceOffset = Math.max(-6, Math.min(6, (chartPointer.priceOffset || 0) + (dy / Math.max(plotH, 1))));
      drawChart();
    });

    const endPointer = (event) => {
      chartActivePointers.delete(event.pointerId);
      try { canvas.releasePointerCapture(event.pointerId); } catch (_) { }
      const points = Array.from(chartActivePointers.values());
      if (points.length >= 2) {
        chartPinchState = {
          distance: getPinchDistance(points),
          visibleCandles: state.visibleCandles || 72,
          priceZoom: state.priceZoom || 1,
        };
        chartPointer.down = false;
        return;
      }
      chartPinchState = null;
      if (points.length === 1) {
        chartPointer.down = true;
        chartPointer.moved = false;
        chartPointer.x = points[0].x;
        chartPointer.y = points[0].y;
        chartPointer.offset = state.candleOffset || 0;
        chartPointer.priceOffset = state.priceOffset || 0;
      } else {
        chartPointer.down = false;
      }
    };

    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("pointerleave", (event) => {
      if (event.pointerId != null) chartActivePointers.delete(event.pointerId);
      if (chartActivePointers.size === 0) {
        chartPointer.down = false;
        chartPinchState = null;
      }
    });
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      const direction = event.deltaY < 0 ? 1 : -1;
      if (event.shiftKey) {
        zoomChartPrice(direction);
      } else {
        zoomChartTime(direction);
      }
    }, { passive: false });
  }
  return setup;
}

function setChartData() {
  chartNeedsRedraw = true;
  drawChart();
}

function updateChartLastCandle() {
  chartNeedsRedraw = true;
  drawChart();
}

function refreshChartViewport() {
  chartNeedsRedraw = true;
  drawChart();
}

function zoomChartTime(direction = 1) {
  const dir = Number(direction) >= 0 ? 1 : -1;
  const factor = dir > 0 ? 0.9 : 1.111;
  state.visibleCandles = Math.max(12, Math.min(240, Math.round((state.visibleCandles || 48) * factor)));
  drawChart();
}

function zoomChartPrice(direction = 1) {
  const dir = Number(direction) >= 0 ? 1 : -1;
  state.priceZoom = Math.max(0.5, Math.min(8, (state.priceZoom || 1) * (dir > 0 ? 1.18 : 0.86)));
  drawChart();
}

function resetChartViewport() {
  state.visibleCandles = 48;
  state.candleOffset = 0;
  state.priceZoom = 1;
  state.priceOffset = 0;
  drawChart();
}

function drawChart() {
  const setup = ensureChart();
  if (!setup) return;

  const { ctx, width, height } = setup;
  const { candles } = getVisibleChartSlice();
  const market = activeMarket();

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#131722";
  ctx.fillRect(0, 0, width, height);

  const left = 8;
  const right = 66;
  const top = 12;
  const bottom = 28;
  const plotW = Math.max(20, width - left - right);
  const plotH = Math.max(20, height - top - bottom);
  const scaleX = left + plotW;

  // Price scale background
  ctx.fillStyle = "#131722";
  ctx.fillRect(scaleX, 0, right, height);

  // Axis separator
  ctx.strokeStyle = "#2a2e39";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(scaleX + 0.5, 0);
  ctx.lineTo(scaleX + 0.5, height);
  ctx.stroke();

  if (!candles.length) {
    ctx.fillStyle = "#787b86";
    ctx.font = '12px "IBM Plex Sans", sans-serif';
    ctx.textAlign = "left";
    ctx.fillText("Waiting for feed...", 14, 24);
    chartNeedsRedraw = false;
    return;
  }

  const bounds = getChartPriceBounds(candles);
  const priceRange = Math.max(bounds.max - bounds.min, 0.000001);

  const priceToY = (price) =>
    top + ((bounds.max - price) / priceRange) * plotH;

  const slot = plotW / candles.length;
  const bodyW = Math.max(1, Math.min(18, slot * 0.72));

  // Horizontal price grid and labels
  ctx.font = '10px "IBM Plex Mono", monospace';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";

  const yTicks = 6;

  for (let i = 0; i <= yTicks; i++) {
    const y = top + (plotH / yTicks) * i;
    const price = bounds.max - (priceRange / yTicks) * i;

    ctx.strokeStyle = "#252a36";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, Math.round(y) + 0.5);
    ctx.lineTo(scaleX, Math.round(y) + 0.5);
    ctx.stroke();

    ctx.fillStyle = "#9598a1";
    ctx.fillText(formatChartAxisPrice(price), scaleX + 7, y);
  }

  // Vertical time grid
  const xTicks = Math.min(6, Math.max(2, Math.floor(candles.length / 12)));

  for (let i = 0; i <= xTicks; i++) {
    const idx = Math.min(
      candles.length - 1,
      Math.floor((candles.length - 1) * (i / xTicks))
    );

    const candle = candles[idx];
    const x = left + idx * slot + slot / 2;

    ctx.strokeStyle = "#202532";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, top);
    ctx.lineTo(Math.round(x) + 0.5, top + plotH);
    ctx.stroke();

    ctx.fillStyle = "#9598a1";
    ctx.font = '9px "IBM Plex Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(
      formatChartTimeLabel(candle.startedAt, true),
      x,
      top + plotH + 7
    );
  }

  // Candlestick plotting area
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, plotW, plotH);
  ctx.clip();

  candles.forEach((candle, index) => {
    if (!candle) return;

    const o = Number(candle.open);
    const c = Number(candle.close);
    const h = Number(candle.high);
    const l = Number(candle.low);

    if (![o, c, h, l].every(Number.isFinite)) return;

    const x = left + index * slot + slot / 2;

    const openY = priceToY(o);
    const closeY = priceToY(c);
    const highY = priceToY(h);
    const lowY = priceToY(l);

    const bullish = c >= o;
    const candleColor = bullish ? "#089981" : "#F23645";

    const bodyTop = Math.min(openY, closeY);
    const bodyHeight = Math.max(1, Math.abs(closeY - openY));

    // Full upper and lower wicks
    ctx.strokeStyle = candleColor;
    ctx.lineWidth = Math.max(1, Math.min(1.5, slot * 0.12));
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, highY);
    ctx.lineTo(Math.round(x) + 0.5, lowY);
    ctx.stroke();

    // Candle body
    ctx.fillStyle = candleColor;
    ctx.fillRect(
      Math.round(x - bodyW / 2),
      bodyTop,
      Math.max(1, Math.round(bodyW)),
      bodyHeight
    );
  });

  // Current market price
  const last = candles[candles.length - 1];
  const rawCurrent = market ? Number(market.price) : Number(last.close);
  const current = Number.isFinite(rawCurrent)
    ? rawCurrent
    : Number(last.close) || 0;

  const currentY = priceToY(current);
  const bullishNow = current >= Number(last.open || current);
  const currentColor = bullishNow ? "#089981" : "#F23645";

  // Dashed current-price line
  ctx.strokeStyle = currentColor;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(left, currentY);
  ctx.lineTo(scaleX, currentY);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.restore();

  // Current-price label on the right scale
  const label = formatChartAxisPrice(current);
  ctx.font = 'bold 10px "IBM Plex Mono", monospace';

  const labelW = Math.min(
    right - 3,
    Math.ceil(ctx.measureText(label).width) + 12
  );

  const labelH = 20;
  const labelX = scaleX + 1;
  const labelY = Math.max(
    1,
    Math.min(height - labelH - 1, currentY - labelH / 2)
  );

  ctx.fillStyle = currentColor;
  ctx.fillRect(labelX, labelY, labelW, labelH);

  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(
    label,
    labelX + labelW / 2,
    labelY + labelH / 2
  );

  const overlay = $("#chart-y-axis-label");
  if (overlay) {
    overlay.textContent = "";
    overlay.style.display = "none";
  }

  chartNeedsRedraw = false;
}
const THEME_KEY = "nexatrade-theme";

function getSavedTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

function applyTheme(theme) {
  const resolvedTheme = theme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = resolvedTheme;
  const metaTheme = $("#meta-theme-color");
  if (metaTheme) metaTheme.setAttribute("content", resolvedTheme === "light" ? "#f4f7fb" : "#090d12");
  $$(".theme-option").forEach((button) => {
    button.classList.toggle("active", button.dataset.themeChoice === resolvedTheme);
  });
  try { drawChart(); } catch (_) { }
}

function setTheme(theme) {
  const resolvedTheme = theme === "light" ? "light" : "dark";
  applyTheme(resolvedTheme);
  try {
    localStorage.setItem(THEME_KEY, resolvedTheme);
  } catch {
    // Ignore storage failures.
  }
}

function initTheme() {
  setTheme(getSavedTheme() || document.documentElement.dataset.theme || "dark");
}


function generateCandles(market) {
  const candles = [];
  const interval = getTimeframeInterval();
  const historyCount = 300;
  const targetPrice = Number(market.price) || 1;
  const baseVol = Math.max(
    0.00008,
    (market.volatility || 0.0007) * (interval === 15000 ? 0.8 : 1.05)
  );
  const lastIntervalStart = Math.floor(Date.now() / interval) * interval;

  let close = targetPrice;
  let trendDirection = Math.random() < 0.5 ? -1 : 1;
  let trendStrength = baseVol * 0.2;
  let trendCandlesRemaining = 0;
  let previousCandle = null;

  for (let index = 0; index < historyCount; index += 1) {
    const open = close;

    if (trendCandlesRemaining <= 0) {
      trendDirection = Math.random() < 0.5 ? -1 : 1;
      trendStrength = baseVol * (0.12 + Math.random() * 0.24);
      trendCandlesRemaining = 3 + Math.floor(Math.random() * 7);
    }

    if (Math.random() < 0.09) {
      trendDirection *= -1;
      trendStrength = baseVol * (0.14 + Math.random() * 0.2);
    }

    const drift = ((targetPrice - open) / targetPrice) * 0.025;
    const noise = (Math.random() - 0.5) * baseVol * 0.72;
    const marketBias = (Number(market.change) || 0) * 0.000003;

    let movement = trendDirection * trendStrength + noise + drift + marketBias;
    movement = Math.max(-baseVol * 0.55, Math.min(baseVol * 0.55, movement));

    close = Math.max(0.0001, open * (1 + movement));

    const isDoji = Math.random() < 0.065;
    const isEngulfing = previousCandle && Math.random() < 0.055;

    if (isDoji) {
      close = open * (1 + (Math.random() - 0.5) * baseVol * 0.07);
    } else if (isEngulfing) {
      const previousBody = Math.abs(previousCandle.close - previousCandle.open);
      const direction = previousCandle.close >= previousCandle.open ? -1 : 1;
      const bodySize = Math.min(
        targetPrice * baseVol * 0.45,
        Math.max(previousBody * 1.2, targetPrice * baseVol * 0.12)
      );
      close = open + direction * bodySize;
    }

    close = Math.max(0.0001, close);

    const bodyHigh = Math.max(open, close);
    const bodyLow = Math.min(open, close);
    const bodySize = Math.abs(close - open);

    const wickUp = targetPrice * baseVol * (0.025 + Math.random() * 0.09)
      + bodySize * (0.06 + Math.random() * 0.18);
    const wickDown = targetPrice * baseVol * (0.025 + Math.random() * 0.09)
      + bodySize * (0.06 + Math.random() * 0.18);

    const maxWick = targetPrice * baseVol * 0.22;

    const candle = {
      open,
      close,
      high: bodyHigh + Math.min(wickUp, maxWick),
      low: Math.max(0.0001, bodyLow - Math.min(wickDown, maxWick)),
      startedAt: lastIntervalStart - (historyCount - 1 - index) * interval,
    };

    candles.push(candle);
    previousCandle = candle;
    trendCandlesRemaining -= 1;
  }

  // Align the generated history to the actual market price smoothly.
  const last = candles[candles.length - 1];
  const priceAdjustment = targetPrice - last.close;

  candles.forEach((candle) => {
    candle.open = Math.max(0.0001, candle.open + priceAdjustment);
    candle.close = Math.max(0.0001, candle.close + priceAdjustment);
    candle.high = Math.max(candle.open, candle.close, candle.high + priceAdjustment);
    candle.low = Math.max(
      0.0001,
      Math.min(candle.open, candle.close, candle.low + priceAdjustment)
    );
  });

  last.close = targetPrice;
  last.high = Math.max(last.high, last.open, targetPrice);
  last.low = Math.min(last.low, last.open, targetPrice);

  state.candles = candles;
  state.visibleCandles = Math.min(48, candles.length);
  state.candleOffset = 0;
  state.priceZoom = 1;
  state.priceOffset = 0;

  if (!Number.isFinite(market.dayVolume)) {
    market.dayVolume = 128400 + Math.random() * 9000;
  }
}

function renderWatchlist() {
  const container = $("#watchlist");
  container.replaceChildren();
  state.watchlist.forEach((id) => {
    const market = marketById(id);
    if (!market) return;
    const button = document.createElement("button");
    button.className = `watch-item${id === state.activeMarket ? " selected" : ""}`;
    button.dataset.market = id;
    button.setAttribute("aria-label", `Show ${market.name} chart`);
    button.innerHTML = `
      <span class="watch-coin coin-${market.iconClass}">${market.icon}</span>
      <span class="watch-copy"><strong class="watch-symbol">${market.symbol}</strong><span class="watch-name">${market.name}</span></span>
      <span class="watch-price"><strong>${formatExactPrice(market, market.price)}</strong><span class="${market.change >= 0 ? "positive" : "negative"}">${formatChange(market.change)}</span></span>`;
    button.addEventListener("click", () => selectMarket(id));
    container.append(button);
  });
  const isWatched = state.watchlist.includes(state.activeMarket);
  $("#add-watch").title = isWatched ? "Remove current market from watchlist" : "Add current market to watchlist";
  $("#add-watch").setAttribute("aria-label", $("#add-watch").title);
  $("#add-watch").textContent = isWatched ? "−" : "+";
}

function renderMarketStrip() {
  const market = marketById("XAU") || markets[0];
  if (market) {
    const priceEl = $("#xau-price");
    const changeEl = $("#xau-change");
    if (priceEl) priceEl.textContent = formatExactPrice(market, market.price);
    if (changeEl) {
      changeEl.textContent = formatChange(market.change);
      changeEl.className = `change ${market.change >= 0 ? "positive" : "negative"}`;
    }
  }
  const lastUpdated = $("#last-updated");
  if (lastUpdated) lastUpdated.textContent = "just now";
}


function renderChartLabels() {
  // Custom canvas chart renders its own axes.
}

function renderCandleCountdown() {
  const candle = state.candles[state.candles.length - 1];
  const countdown = $("#candle-countdown");
  const feed = $("#chart-feed-status");
  if (!candle) {
    if (countdown) countdown.textContent = "NEXT CANDLE IN --:--";
    if (feed) {
      feed.textContent = "WAITING FOR FEED";
      feed.classList.remove("live");
    }
    return;
  }
  const remainingMs = Math.max(0, candle.startedAt + getTimeframeInterval() - Date.now());
  const remaining = Math.ceil(remainingMs / 1000);
  const minutes = String(Math.floor(remaining / 60)).padStart(2, "0");
  const seconds = String(remaining % 60).padStart(2, "0");
  if (countdown) countdown.textContent = `NEXT CANDLE IN ${minutes}:${seconds}`;
  if (feed) {
    feed.textContent = "LIVE FEED";
    feed.classList.add("live");
  }
}

function isLatestCandleBullish() {
  const candle = state.candles[state.candles.length - 1];
  return !candle || Number(candle.close) >= Number(candle.open);
}

function syncActiveMarketCandle(price) {
  if (!state.candles.length) return;
  const market = activeMarket();
  if (!market) return;
  const interval = Number(getTimeframeInterval());
  if (!Number.isFinite(interval) || interval <= 0) return;

  const reference = getChartReferencePrice(market);
  const safePrice = sanitizeMarketPrice(price, market, reference);
  if (!Number.isFinite(safePrice) || safePrice <= 0) return;

  let candle = state.candles[state.candles.length - 1];
  if (!candle) return;

  let guard = 0;
  while (Date.now() >= candle.startedAt + interval && guard < 500) {
    const nextOpen = sanitizeMarketPrice(candle.close, market, reference);
    const startedAt = candle.startedAt + interval;
    candle = {
      open: nextOpen,
      close: nextOpen,
      high: nextOpen,
      low: nextOpen,
      startedAt,
    };
    state.candles.push(candle);
    if (state.candles.length > 2000) {
      state.candles.shift();
    }
    guard += 1;
  }

  // Smooth price movement during candle formation to avoid sudden spikes.
  const prevClose = Number(candle.close);
  const smoothBase = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : (Number(candle.open) || safePrice);
  const maxStep = Math.max(smoothBase * 0.00008, safePrice * 0.00004);
  const formedPrice = sanitizeMarketPrice(
    smoothBase + Math.max(-maxStep, Math.min(maxStep, safePrice - smoothBase)),
    market,
    reference
  );

  candle.close = formedPrice;
  const open = Number(candle.open) || formedPrice;
  const bodyHigh = Math.max(open, formedPrice);
  const bodyLow = Math.min(open, formedPrice);
  const body = Math.max(Math.abs(open - formedPrice), formedPrice * 0.00003);
  const wickCap = Math.max(body * 0.12, formedPrice * 0.00006);
  candle.high = Math.min(Math.max(Number(candle.high) || bodyHigh, bodyHigh), bodyHigh + wickCap);
  candle.low = Math.max(Math.min(Number(candle.low) || bodyLow, bodyLow), Math.max(0.0001, bodyLow - wickCap));
  market.price = formedPrice;
  if (!isPlausibleMarketPrice(market.dayOpen, reference)) {
    market.dayOpen = reference;
  }
  if (!isPlausibleMarketPrice(market.dayHigh, reference)) market.dayHigh = formedPrice;
  if (!isPlausibleMarketPrice(market.dayLow, reference)) market.dayLow = formedPrice;
  market.dayHigh = Math.max(market.dayHigh, formedPrice);
  market.dayLow = Math.min(market.dayLow, formedPrice);
  market.change = (market.price / Math.max(0.0001, market.dayOpen) - 1) * 100;
}

function tickLiveChart() {
  if (!state.initialized || !state.candles.length) return;
  const market = activeMarket();
  if (!market) return;

  repairMarketChartState(market);
  const last = state.candles[state.candles.length - 1];
  if (!last) return;
  const interval = getTimeframeInterval();
  const progress = interval > 0 ? Math.max(0, Math.min(1, (Date.now() - last.startedAt) / interval)) : 0;
  const baseVol = Math.max(0.00002, (market.volatility || 0.0007) * 0.3);
  const noise = (Math.random() - 0.5) * baseVol;
  const pulse = Math.sin(Date.now() / 2400) * baseVol * 0.08;
  const revert = ((market.dayOpen - market.price) / Math.max(market.dayOpen, 0.0001)) * 0.008 * baseVol;
  const momentum = ((Number(last.close) - Number(last.open)) / Math.max(Number(last.open) || market.price, 0.0001)) * 0.05 * baseVol;
  const delta = Math.max(-baseVol * 0.55, Math.min(baseVol * 0.55, noise + pulse + revert + momentum));
  const reference = getChartReferencePrice(market);
  const basePrice = sanitizeMarketPrice(market.price, market, reference);
  const nextPrice = sanitizeMarketPrice(basePrice * (1 + delta), market, reference);

  syncActiveMarketCandle(nextPrice);
  market.dayVolume = (market.dayVolume || 128400) + Math.round(20 + Math.random() * 140 + progress * 30);

  renderCandleCountdown();
  renderMarketStrip();
  renderWatchlist();

  const chartPrice = $("#chart-price");
  const chartChange = $("#chart-change");
  const chartHigh = $("#chart-high");
  const chartLow = $("#chart-low");
  const chartVolume = $("#chart-volume");
  const orderPrice = $("#order-market-price");
  const displayPrice = sanitizeMarketPrice(market.price, market, reference);
  const changePct = Number(market.change || 0);
  if (chartPrice) {
    chartPrice.textContent = formatExactPrice(market, displayPrice);
    chartPrice.classList.toggle("down", !isLatestCandleBullish());
  }
  if (chartChange) {
    chartChange.textContent = `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%`;
    chartChange.className = `im-change chart-price-change ${changePct >= 0 ? "positive" : "negative"}`;
  }
  if (chartHigh) chartHigh.textContent = formatExactPrice(market, Math.max(Number(market.dayHigh) || displayPrice, displayPrice));
  if (chartLow) chartLow.textContent = formatExactPrice(market, Math.min(Number(market.dayLow) || displayPrice, displayPrice));
  if (chartVolume) {
    chartVolume.textContent = formatMarketVolume(market);
  }
  if (orderPrice) orderPrice.textContent = formatExactPrice(market, market.price);
  updateOrderEstimate();
  updateChartLastCandle();
}

function renderChart() {
  const market = activeMarket();
  if (!market) return;

  const chartMarketName = $("#chart-market-name");
  const marketSelect = $("#market-select");
  const selectedCoinIcon = $("#selected-coin-icon");
  const chartPrice = $("#chart-price");
  const chartChange = $("#chart-change");
  const chartHigh = $("#chart-high");
  const chartLow = $("#chart-low");
  const chartVolume = $("#chart-volume");
  const intervalLabel = $("#chart-interval-label");
  const feedStatus = $("#chart-feed-status");
  const orderCoin = $("#order-coin");
  const orderMarketName = $("#order-market-name");
  const orderMarketPrice = $("#order-market-price");
  const sentimentSymbol = $(".sentiment-heading > span");
  const buyButton = $("#buy-trade");
  const sellButton = $("#sell-trade");
  const favoriteButton = $("#favorite-button");

  if (chartMarketName) chartMarketName.textContent = market.name;
  if (marketSelect) marketSelect.value = market.id;
  if (selectedCoinIcon) {
    selectedCoinIcon.textContent = market.icon;
    selectedCoinIcon.style.color = market.color;
    selectedCoinIcon.style.background = `${market.color}24`;
  }

  repairMarketChartState(market);
  const reference = getChartReferencePrice(market);
  const displayPrice = sanitizeMarketPrice(market.price, market, reference);
  const changePct = Number(market.change || 0);
  if (chartPrice) {
    chartPrice.textContent = formatExactPrice(market, displayPrice);
    chartPrice.classList.toggle("down", !isLatestCandleBullish());
  }
  if (chartChange) {
    chartChange.textContent = `${changePct >= 0 ? "+" : ""}${changePct.toFixed(2)}%`;
    chartChange.className = `im-change chart-price-change ${changePct >= 0 ? "positive" : "negative"}`;
  }
  if (chartHigh) chartHigh.textContent = formatExactPrice(market, Math.max(Number(market.dayHigh) || displayPrice, displayPrice));
  if (chartLow) chartLow.textContent = formatExactPrice(market, Math.min(Number(market.dayLow) || displayPrice, displayPrice));
  if (chartVolume) {
    chartVolume.textContent = formatMarketVolume(market);
  }
  if (intervalLabel) intervalLabel.textContent = "15s";
  if (feedStatus) {
    feedStatus.textContent = state.initialized ? "LIVE FEED" : "CONNECTING FEED";
    feedStatus.classList.toggle("live", !!state.initialized);
  }

  if (orderCoin) {
    orderCoin.textContent = market.icon;
    orderCoin.style.color = market.color;
    orderCoin.style.background = `${market.color}24`;
  }
  if (orderMarketName) orderMarketName.textContent = "";
  if (orderMarketPrice) orderMarketPrice.textContent = formatExactPrice(market, displayPrice);
  if (sentimentSymbol) sentimentSymbol.textContent = market.symbol;
  if (buyButton) {
    if (buyButton.dataset.market !== market.id) buyButton.innerHTML = `Buy ${market.symbol} <span>↗</span>`;
    buyButton.dataset.market = market.id;
  }
  if (sellButton) {
    if (sellButton.dataset.market !== market.id) sellButton.innerHTML = `Sell ${market.symbol} <span>↘</span>`;
    sellButton.dataset.market = market.id;
  }
  if (favoriteButton) {
    favoriteButton.classList.toggle("active", state.watchlist.includes(market.id));
    favoriteButton.textContent = state.watchlist.includes(market.id) ? "★" : "☆";
  }

  updateOrderEstimate();
  ensureChart();
  drawChart();
}


function updateOrderEstimate() {
  const market = activeMarket();
  const amount = Math.max(0, displayAmountToUsd(amountInput.value) || 0);
  const quantity = amount / market.price;
  const precision = market.price < 10 ? 4 : 6;
  $("#estimated-position").textContent = `${quantity.toFixed(precision)} ${market.id}`;
  $("#estimated-fee").textContent = money(0);
  $("#available-balance").textContent = state.accountMode === "demo"
    ? money(state.balance)
    : money(state.realTestBalance);
}

function renderBalance() {
  const isDemo = state.accountMode === "demo";

  const balance = isDemo
    ? state.balance
    : state.realTestBalance;

  $("#balance-value").textContent = money(balance);
  $("#available-balance").textContent = money(balance);
}

function renderAccountMode() {
  const isDemo = state.accountMode === "demo";

  $(".account-overview").classList.toggle("is-real", !isDemo);

  $$(".account-tab").forEach((button) => {
    button.classList.toggle(
      "active",
      button.dataset.accountMode === state.accountMode
    );
  });

  $("#balance-label").innerHTML = isDemo
    ? 'DEMO BALANCE <span class="info-tip" title="Demo funds only">i</span>'
    : 'REAL ACCOUNT BALANCE <span class="info-tip" title="No real money">i</span>';

  $("#account-status").textContent = isDemo
    ? "DEMO · No real money involved"
    : "";

  const depositButton = $("#balance-deposit");
  if (depositButton) {
    depositButton.textContent = isDemo ? "Reset balance" : "Deposit";
    depositButton.setAttribute("aria-label", isDemo ? "Reset demo balance to $76.85" : "Deposit funds");
  }

  $("#order-mode-description").textContent = isDemo
    ? "Demo position · server-priced execution"
    : "Market order";

  const orderModeTag = $("#order-mode-tag");
  if (orderModeTag) {
    orderModeTag.hidden = !isDemo;
    orderModeTag.textContent = "DEMO";
  }

  $("#available-balance-label").textContent = isDemo
    ? "Available demo funds"
    : "Available funds";


  $$("#trade-amount").forEach((field) => {
    field.disabled = false;
  });

  $$(".amount-presets button").forEach((button) => {
    button.disabled = false;
  });

  $$(".trade-action").forEach((button) => {
    button.disabled = state.isSubmittingTrade;
  });

  $$(".close-position").forEach((button) => {
    button.disabled = state.isSubmittingTrade;
  });

  $("#balance-withdraw").hidden = isDemo;

  renderBalance();
  updateOrderEstimate();
}

async function loadDemoBalance() {
  const { data, error } = await supabaseClient
    .from("demo_accounts")
    .select("balance")
    .eq("user_id", state.userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    throw new Error("The demo account was not created. Run the Supabase setup script and try again.");
  }
  const balance = Number(data.balance);
  if (!Number.isFinite(balance) || balance < 0) {
    throw new Error("The demo account balance is missing or invalid.");
  }
  state.balance = balance;
  return balance;
}

async function loadRealTestBalance() {
  const { data, error } = await supabaseClient
    .from("real_test_accounts")
    .select("balance")
    .eq("user_id", state.userId)
    .maybeSingle();

  if (error) throw error;

  if (!data) {
    throw new Error("Real Test Account was not created.");
  }

  const balance = Number(data.balance);

  if (!Number.isFinite(balance) || balance < 0) {
    throw new Error("Invalid Real Test Account balance.");
  }

  return balance;
}

function mapPositionRow(row) {
  return {
    id: row.id,
    marketId: row.market,
    side: row.side,
    amount: Number(row.amount),
    quantity: Number(row.quantity),
    entryPrice: Number(row.entry_price),
    entryFee: Number(row.entry_fee),
    exitPrice: row.exit_price === null ? null : Number(row.exit_price),
    pnl: row.pnl === null ? null : Number(row.pnl),
    pnlMultiplier: Number(row.pnl_multiplier ?? 1),
    outcome: row.pnl === null ? null : Number(row.pnl) > 0 ? "win" : Number(row.pnl) < 0 ? "loss" : "push",
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
  };
}

async function loadDemoPositions() {
  const { data, error } = await supabaseClient
    .from("demo_positions")
    .select("id,market,side,amount,quantity,entry_price,entry_fee,exit_price,pnl,pnl_multiplier,status,opened_at,closed_at")
    .eq("user_id", state.userId)
    .order("opened_at", { ascending: false })
    .limit(500);

  if (error) throw error;

  const positions = (data || []).map(mapPositionRow);

  state.positions = positions.filter((position) => position.status === "open");
  state.history = positions.filter((position) => position.status === "closed");

  renderPositions();
}

async function loadDemoDeposits() {
  const { data, error } = await supabaseClient
    .from("demo_transactions")
    .select("id,amount,balance_after,created_at")
    .eq("user_id", state.userId)
    .eq("transaction_type", "deposit")
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw error;
  state.demoDeposits = data || [];
  renderDemoDeposits();
}

async function loadRealTestTransactions() {
  const { data, error } = await supabaseClient
    .from("real_test_transactions")
    .select("id,transaction_type,amount,balance_after,counterparty_identifier,counterparty_email,created_at")
    .eq("user_id", state.userId)
    .order("created_at", { ascending: false })
    .limit(500);

  if (error) throw error;

  state.realTestTransactions = data || [];
  renderDemoDeposits();
}

async function loadRealTestPositions() {
  const { data, error } = await supabaseClient
    .from("real_test_positions")
    .select("id,market,side,amount,quantity,entry_price,entry_fee,exit_price,pnl,pnl_multiplier,status,opened_at,closed_at")
    .eq("user_id", state.userId)
    .order("opened_at", { ascending: false })
    .limit(500);

  if (error) throw error;

  const positions = (data || []).map(mapPositionRow);

  state.realTestPositions = positions.filter((position) => position.status === "open");
  state.realTestHistory = positions.filter((position) => position.status === "closed");
}


function renderPositions() {
  const isDemo = state.accountMode === "demo";
  const positions = isDemo
    ? (state.showingHistory ? state.history : state.positions)
    : (state.showingHistory ? state.realTestHistory : state.realTestPositions);

  $("#positions-title").textContent = state.showingHistory ? "Completed trades" : "Open positions";
  const pnlHeading = $("#pnl-heading");
  if (pnlHeading) pnlHeading.textContent = state.showingHistory ? "REALIZED P&L" : "UNREALIZED P&L";
  $("#position-count").textContent = String(positions.length);
  $("#view-all-positions").innerHTML = state.showingHistory ? "View open positions <span>↗</span>" : "View completed trades <span>↗</span>";

  const body = $("#positions-body");
  body.replaceChildren();

  if (!positions.length) {
    const row = document.createElement("tr");
    row.className = "empty-row";
    row.innerHTML = `<td colspan="5"><span class="empty-icon">○</span><strong>${state.showingHistory ? "No closed trades yet" : "No open positions yet"}</strong><span>${state.showingHistory ? "Closed trades will appear here." : "Place a trade to see it here."}</span></td>`;
    body.append(row);
    return;
  }

  positions.slice().reverse().forEach((position) => {
    const market = marketById(position.marketId);
    const currentPrice = market.price;
    const rawPnl = (currentPrice - position.entryPrice) * position.quantity * (position.side === "buy" ? 1 : -1);
    const pnl = state.showingHistory ? position.pnl : rawPnl;
    const quantityPrecision = market.price < 10 ? 4 : 6;
    const row = document.createElement("tr");

    const multiplier = Number(position.pnlMultiplier || 1);

    const outcomeLabel = position.outcome === "win"
      ? `WIN ×${multiplier}`
      : position.outcome
        ? position.outcome.toUpperCase()
        : "CLOSED";

    row.innerHTML = `
      <td><span class="position-market"><span class="watch-coin coin-${market.iconClass}">${market.icon}</span><span class="position-market-copy"><strong class="position-symbol">${market.symbol}</strong><span class="position-name">${market.name}</span></span></span></td>
      <td><span class="side-pill ${position.side}">${position.side === "buy" ? "BUY / LONG" : "SELL / SHORT"}</span></td>
      <td><strong>${position.quantity.toFixed(quantityPrecision)} ${market.id}</strong><br><span>${money(position.amount)}</span></td>
      <td class="${pnl >= 0 ? "positive" : "negative"}">${pnl >= 0 ? "+" : "−"}${money(Math.abs(pnl))}</td>
      <td>${state.showingHistory ? `<span class="result-tag ${position.outcome || "closed"}">${outcomeLabel}</span>` : `<button class="close-position" data-position="${position.id}">Close</button>`}</td>`;

    if (!state.showingHistory) {
      const closeButton = row.querySelector(".close-position");
      closeButton.disabled = state.isSubmittingTrade;
      closeButton.addEventListener("click", () => closePosition(position.id));
    }

    body.append(row);
  });
}
function renderDemoDeposits() {
  const body = $("#demo-transactions-body");
  const isDemo = state.accountMode === "demo";

  const records = isDemo
    ? state.demoDeposits
    : state.realTestTransactions;

  $("#transactions-title").textContent = "Transaction history";
  const transactionsModeTag = $("#transactions-mode-tag");
  if (transactionsModeTag) transactionsModeTag.textContent = "";

  body.replaceChildren();

  if (!records.length) {
    const row = document.createElement("tr");
    row.className = "empty-row";

    row.innerHTML = '<td colspan="5"><span class="empty-icon">＋</span><strong>No transactions yet</strong><span>Your deposits and withdrawals will appear here.</span></td>';

    body.append(row);
    return;
  }

  records.forEach((record) => {
    const row = document.createElement("tr");

    const date = document.createElement("td");
    date.textContent = new Date(record.created_at).toLocaleString(
      undefined,
      { dateStyle: "short", timeStyle: "short" }
    );

    const transaction = document.createElement("td");
    const transactionType = isDemo ? "deposit" : record.transaction_type;
    const isTransfer = transactionType === "transfer_sent" || transactionType === "transfer_received";
    const isBankWithdrawal = transactionType === "bank_withdrawal";

    transaction.textContent = isDemo
      ? "Demo deposit"
      : transactionType === "withdrawal"
        ? "Withdrawal"
        : isBankWithdrawal
          ? "Bank withdrawal"
          : transactionType === "transfer_sent"
          ? `Transfer to ${record.counterparty_identifier || record.counterparty_email || "NexaTrade user"}`
          : transactionType === "transfer_received"
            ? `Transfer from ${record.counterparty_identifier || record.counterparty_email || "NexaTrade user"}`
            : "Deposit";

    const amount = document.createElement("td");
    const prefix = transactionType === "withdrawal" || isBankWithdrawal || transactionType === "transfer_sent" ? "-" : "+";
    amount.textContent = `${prefix}${money(Number(record.amount))}`;

    const balance = document.createElement("td");
    balance.textContent = money(Number(record.balance_after));

    const type = document.createElement("td");
    type.textContent = isTransfer ? "Internal transfer" : isBankWithdrawal ? "Bank withdrawal" : transactionType === "withdrawal" ? "Withdrawal" : "Deposit";

    row.append(date, transaction, amount, balance, type);
    body.append(row);
  });
}

function unrealizedPnl(position) {
  const market = marketById(position.marketId);
  if (!market) return 0;
  const direction = position.side === "buy" ? 1 : -1;
  const gross = (market.price - position.entryPrice) * position.quantity * direction;
  return gross;
}


function renderTradeResult() {
  const display = state.tradeDisplay;
  const panel = $("#trade-result");
  const notice = $("#result-notice-message");
  const tag = $("#result-tag");
  const amount = $("#result-outcome-amount");
  const details = $("#trade-result-details");
  const continueButton = $("#continue-trading-button");

  const isPending = Boolean(display && display.status === "pending");
  panel.hidden = !display || isPending;
  $("#result-executing").hidden = !isPending;

  if (notice) {
    notice.hidden = true;
    notice.textContent = "";
  }

  if (tag) tag.hidden = true;
  if (amount) amount.hidden = true;
  if (details) details.hidden = true;
  if (continueButton) continueButton.hidden = true;

  const withdrawalConfirmation = $("#withdrawal-confirmation");
  if (withdrawalConfirmation) withdrawalConfirmation.hidden = true;

  if (!display || isPending) return;

  $("#dismiss-trade-result").hidden = false;

  if (display.kind === "notice") {
    const isWithdrawal = display.isWithdrawalConfirmation;
    const confirmation = $("#withdrawal-confirmation");

    panel.className = `trade-result is-notice ${display.tone === "error" ? "is-error" : "is-win"}${isWithdrawal ? " is-withdrawal-confirmation" : ""}`;

    $("#result-status").textContent = display.title || "Notice";

    if (confirmation) {
      confirmation.hidden = !isWithdrawal;
    }

    if (notice) {
      notice.textContent = display.message || "";
      notice.hidden = isWithdrawal || !display.message;
    }

    if (isWithdrawal) {
      $("#withdrawal-balance").textContent =
        `Real balance: ${money(state.realTestBalance)}`;

      $("#withdrawal-reference").textContent =
        `Reference: ${display.withdrawalReference}`;

      const confirmationTitle = confirmation ? confirmation.querySelector("h2") : null;
      const confirmationMessage = confirmation
        ? confirmation.querySelector("p:not(.withdrawal-reference)")
        : null;

      if (confirmationTitle) confirmationTitle.textContent = display.withdrawalTitle || "Withdrawal Submitted";
      if (confirmationMessage) confirmationMessage.textContent =
        display.withdrawalMessage || "Your withdrawal was completed.";

      $("#withdrawal-close-button").onclick = () => {
        $("#dismiss-trade-result").click();
      };
    }

    return;
  }

  const isOpen = display.status === "open";
  const isClosed = display.status === "closed";
  const isLive = isOpen && display.position;
  const position = display.position || {};

  const pnl = isClosed
    ? Number(position.pnl || 0)
    : isLive
      ? unrealizedPnl(position)
      : 0;

  const multiplier = Number(position.pnlMultiplier || 1);

  panel.className = `trade-result ${isClosed || isLive
    ? pnl >= 0 ? "is-win" : "is-loss"
    : "is-error"
    }`;

  $("#result-status").textContent = isClosed
    ? pnl > 0
      ? `TRADE CLOSED · WIN ×${multiplier}`
      : pnl < 0
        ? "TRADE CLOSED · LOSS"
        : "TRADE CLOSED · BREAK EVEN"
    : isLive
      ? "POSITION OPEN · LIVE P&L"
      : "TRADE NOT EXECUTED";

  if (amount) {
    amount.hidden = !isClosed && !isLive;

    if (isClosed || isLive) {
      amount.textContent =
        `${pnl > 0 ? "+" : pnl < 0 ? "−" : ""}${money(Math.abs(pnl))}`;
    }
  }

  if (isClosed || isLive) {
    if (details) {
      details.hidden = false;

      $("#result-type").textContent =
        String(position.side || display.side || "buy").toUpperCase();

      const market = marketById(position.marketId || display.marketId);
      $("#result-asset").textContent =
        market?.symbol || market?.name || position.marketId || display.marketId || "—";

      $("#result-stake").textContent =
        money(Number(position.amount || 0));

      $("#result-account").textContent =
        state.accountMode === "demo" ? "Demo" : "Real";
    }

    if (continueButton) continueButton.hidden = false;
  }

  if (notice && display.status === "error") {
    notice.textContent = display.message || "The trade could not be executed.";
    notice.hidden = false;
  }
}

function showTradeResult(display) {
  if (state.tradeResultTimeout) window.clearTimeout(state.tradeResultTimeout);
  state.tradeResultTimeout = null;
  state.tradeDisplay = display;
  renderTradeResult();
  if (display.status !== "pending" && display.status !== "open") {
    state.tradeResultTimeout = window.setTimeout(() => {
      state.tradeResultTimeout = null;
      state.tradeDisplay = null;
      renderTradeResult();
    }, 6000);
  }
}

function waitForMinimumExecutionTime(startedAt) {
  const duration = 3000;
  const endTime = startedAt + duration;

  return new Promise((resolve) => {
    const message = $("#result-executing-message");

    function updateCountdown() {
      const remaining = Math.max(0, endTime - Date.now());
      const seconds = Math.ceil(remaining / 1000);

      if (remaining > 0) {
        message.textContent = `Executing order · ${seconds}`;
        setTimeout(updateCountdown, 100);
      } else {
        message.textContent = "Confirming execution...";
        resolve();
      }
    }

    updateCountdown();
  });
}

function dismissTradeResult() {
  if (state.tradeResultTimeout) window.clearTimeout(state.tradeResultTimeout);
  state.tradeResultTimeout = null;
  state.tradeDisplay = null;
  renderTradeResult();
}

function setSentiment() {
  const buyers = Math.floor(52 + Math.random() * 20);
  $("#sentiment-buy").textContent = `${buyers}%`;
  $("#sentiment-sell").textContent = `${100 - buyers}%`;
  $("#sentiment-buy-bar").style.width = `${buyers}%`;
}

function selectMarket(id) {
  if (!marketById(id)) return;
  const chartViewport = {
    visibleCandles: state.visibleCandles,
    candleOffset: state.candleOffset,
    priceZoom: state.priceZoom,
    priceOffset: state.priceOffset,
  };
  state.activeMarket = id;
  generateCandles(activeMarket());
  state.visibleCandles = Math.max(12, Math.min(
    state.candles.length,
    Math.round(chartViewport.visibleCandles || 48),
  ));
  state.candleOffset = Math.max(0, Math.min(
    state.candles.length - state.visibleCandles,
    Math.round(chartViewport.candleOffset || 0),
  ));
  state.priceZoom = chartViewport.priceZoom || 1;
  state.priceOffset = chartViewport.priceOffset || 0;
  resetAiScanSignal();
  renderWatchlist();
  renderChart();
  renderPositions();
  renderTradeResult();
  setNavigationMenuOpen(false);
}

function toast(message, isError = false) {
  const item = document.createElement("div");
  item.className = `toast${isError ? " error" : ""}`;
  item.textContent = message;
  $("#toast-region").append(item);
  window.setTimeout(() => item.remove(), 3500);
}


function showAiAutoTradeMilestone(type, amount) {
  const region = $("#toast-region");
  if (!region) return;

  const isProfit = type === "profit";
  const item = document.createElement("div");

  item.className = `toast ai-trade-alert ${isProfit ? "ai-trade-profit" : "ai-trade-loss"}`;
  item.setAttribute("role", "alert");

  const heading = document.createElement("strong");
  heading.className = "ai-trade-alert-title";
  heading.textContent = isProfit
    ? "🎉 Congratulations!"
    : "🛡️ Stop Loss Hit";

  const message = document.createElement("p");
  message.className = "ai-trade-alert-message";
  message.textContent = isProfit
    ? `Your Take Profit of ${money(amount)} has been hit!`
    : `Your Stop Loss of ${money(amount)} has been hit.`;

  const encouragement = document.createElement("p");
  encouragement.className = "ai-trade-alert-encouragement";
  encouragement.textContent = isProfit
    ? "Another target achieved! Your patience and discipline are paying off. Keep pushing, keep winning! 🚀"
    : "Every setback is a lesson. Protect your capital, stay disciplined and come back stronger. Your next opportunity awaits! 💪";

  const close = document.createElement("button");
  close.type = "button";
  close.className = "ai-trade-alert-close";
  close.textContent = "×";
  close.setAttribute("aria-label", "Close notification");
  close.addEventListener("click", () => item.remove());

  item.append(heading, message, encouragement, close);
  region.append(item);

  window.setTimeout(() => item.remove(), 10000);
}
const MIN_POSITION = 1.54;

function availableBalance() {
  return state.accountMode === "demo" ? state.balance : state.realTestBalance;
}

function maxAffordableAmount() {
  const balance = availableBalance();
  const value = Math.floor(balance * 100) / 100;
  return value > 0 ? value : 0;
}

function friendlyTradeError(message) {
  if (/could not find the function|schema cache|PGRST20[25]/i.test(message)) {
    return "The trading functions are outdated. Run step8-trading-without-stop-take.sql for an existing 1:200 setup, or rerun supabase-demo-accounts.sql and supabase-real-test-trading.sql for the standard setup, then reload this page.";
  }
  return message;
}

async function placeTrade(side, options = {}) {
  if (state.isSubmittingTrade) return;
  if (aiAutoTradeSession?.active && !options.fromAuto) return;

  const isDemo = state.accountMode === "demo";
  const enteredAmount = options.fromAuto && aiAutoTradeSession
    ? aiAutoTradeSession.amount
    : displayAmountToUsd(amountInput.value);

  if (!Number.isFinite(enteredAmount) || enteredAmount < MIN_POSITION) {
    toast(`Enter a position amount of at least ${money(MIN_POSITION)}.`, true);
    amountInput.focus();
    return;
  }

  const amount = Math.round((enteredAmount + Number.EPSILON) * 100) / 100;

  if (amount < MIN_POSITION) {
    toast(`Enter a position amount of at least ${money(MIN_POSITION)}.`, true);
    amountInput.focus();
    return;
  }

  const market = activeMarket();


  const requiredMargin = amount;
  const balance = availableBalance();

  if (requiredMargin > balance) {
    toast(`This position needs ${money(requiredMargin)}, but your balance is ${money(balance)}. Lower the amount or deposit more.`, true);
    amountInput.focus();
    return;
  }

  const executionStartedAt = Date.now();
  state.isSubmittingTrade = true;
  showTradeResult({ status: "pending", side, marketId: market.id, operation: "open" });
  renderAccountMode();

  let resultDisplay = null;
  let notification;
  let notificationIsError = false;

  try {
    const tradeParams = {
      p_market: market.id,
      p_side: side,
      p_amount: amount,
    };

    const { data, error } = await supabaseClient.rpc(
      isDemo ? "demo_open_position" : "real_test_open_position",
      tradeParams
    );

    if (error) throw error;
    if (!data || !data.position) throw new Error("The server did not return the opened position.");

    const openedPosition = mapPositionRow(data.position);

    state.showingHistory = false;

    if (isDemo) {
      // Immediately settle the newly opened demo trade.
      const { data: closeData, error: closeError } = await supabaseClient.rpc(
        "demo_close_position",
        { p_position_id: openedPosition.id }
      );

      if (closeError) throw closeError;

      if (!closeData || !closeData.position) {
        throw new Error("The server did not return the settled trade.");
      }

      const position = mapPositionRow(closeData.position);
      const balance = Number(closeData.balance_after);

      if (!Number.isFinite(balance) || balance < 0) {
        throw new Error("The server returned an invalid balance.");
      }

      state.balance = balance;

      await loadDemoPositions();

      resultDisplay = {
        status: "closed",
        side: position.side,
        marketId: position.marketId,
        position,
        outcome: position.outcome,
      };

      notification = `Trade ${position.outcome.toUpperCase()}: ${position.pnl >= 0 ? "+" : "−"
        }${money(Math.abs(position.pnl))}.`;

    } else {
      // Immediately settle the real-test trade.
      const { data: closeData, error: closeError } = await supabaseClient.rpc(
        "real_test_close_position",
        { p_position_id: openedPosition.id }
      );

      if (closeError) throw closeError;

      if (!closeData || !closeData.position) {
        throw new Error("The server did not return the settled trade.");
      }

      const position = mapPositionRow(closeData.position);
      const balance = Number(closeData.balance_after);

      if (!Number.isFinite(balance) || balance < 0) {
        throw new Error("The server returned an invalid balance.");
      }

      state.realTestBalance = balance;

      await loadRealTestPositions();

      resultDisplay = {
        status: "closed",
        side: position.side,
        marketId: position.marketId,
        position,
        outcome: position.outcome,
      };

      notification = `Trade ${position.outcome.toUpperCase()}: ${position.pnl >= 0 ? "+" : "−"
        }${money(Math.abs(position.pnl))}.`;
    }

    renderBalance();
    renderPositions();
  } catch (error) {
    const message = friendlyTradeError(getErrorMessage(error, "Supabase request failed."));
    resultDisplay = { status: "error", side, marketId: market.id, message };
    notification = `Could not open position: ${message}`;
    notificationIsError = true;
  } finally {
    await waitForMinimumExecutionTime(executionStartedAt);
    state.isSubmittingTrade = false;
    if (resultDisplay) {
      showTradeResult(resultDisplay);
    } else {
      dismissTradeResult();
    }
    renderAccountMode();
    toast(notification, notificationIsError);
  }

  return resultDisplay;
}

async function closePosition(id) {
  if (state.isSubmittingTrade) return;

  const isDemo = state.accountMode === "demo";
  const source = isDemo ? state.positions : state.realTestPositions;
  const positionToClose = source.find((position) => position.id === id);

  const executionStartedAt = Date.now();
  state.isSubmittingTrade = true;
  showTradeResult({
    status: "pending",
    side: positionToClose ? positionToClose.side : "buy",
    marketId: positionToClose ? positionToClose.marketId : state.activeMarket,
    operation: "close",
  });
  renderAccountMode();

  let resultDisplay;
  let notification;
  let notificationIsError = false;

  try {
    const { data, error } = await supabaseClient.rpc(
      isDemo ? "demo_close_position" : "real_test_close_position",
      { p_position_id: id }
    );

    if (error) throw error;
    if (!data || !data.position) throw new Error("The server did not return the closed position.");

    const position = mapPositionRow(data.position);
    const balance = Number(data.balance_after);
    if (!Number.isFinite(balance) || balance < 0) throw new Error("The server returned an invalid balance.");

    if (isDemo) {
      state.balance = balance;
      await loadDemoPositions();
    } else {
      state.realTestBalance = balance;
      await loadRealTestPositions();
      renderPositions();
    }

    resultDisplay = {
      status: "closed",
      side: position.side,
      marketId: position.marketId,
      position,
      outcome: position.outcome,
    };

    renderBalance();

    const market = marketById(position.marketId);
    notification = `Position closed at ${formatExactPrice(market, position.exitPrice)}. P&L: ${position.pnl >= 0 ? "+" : "−"}${money(Math.abs(position.pnl))}.`;
  } catch (error) {
    const message = friendlyTradeError(getErrorMessage(error, "Supabase request failed."));
    resultDisplay = {
      status: "error",
      side: positionToClose ? positionToClose.side : "buy",
      marketId: positionToClose ? positionToClose.marketId : state.activeMarket,
      message,
    };
    notification = `Could not close position: ${message}`;
    notificationIsError = true;
  } finally {
    await waitForMinimumExecutionTime(executionStartedAt);
    state.isSubmittingTrade = false;
    showTradeResult(resultDisplay);
    renderAccountMode();
    toast(notification, notificationIsError);
  }
}

async function updateMarkets() {
  if (!supabaseClient || !state.userId || state.marketQuoteLoading) return;
  state.marketQuoteLoading = true;

  const isDemo = state.accountMode === "demo";

  try {
    const openPositionsBeforeUpdate = new Map(
      (isDemo ? state.positions : state.realTestPositions).map((position) => [position.id, position]),
    );

    const { data, error } = await supabaseClient.rpc(
      isDemo ? "get_demo_market_prices" : "real_test_market_prices",
    );
    if (error) throw error;

    (data || []).forEach((quote) => {
      const market = marketById(quote.market);
      if (!market) return;
      const reference = getChartReferencePrice(market);
      const safePrice = sanitizeMarketPrice(Number(quote.price), market, reference);
      market.price = safePrice;
      if (!isPlausibleMarketPrice(market.dayOpen, reference)) market.dayOpen = reference;
      if (!isPlausibleMarketPrice(market.dayHigh, reference)) market.dayHigh = safePrice;
      if (!isPlausibleMarketPrice(market.dayLow, reference)) market.dayLow = safePrice;
      market.dayHigh = Math.max(market.dayHigh, safePrice);
      market.dayLow = Math.min(market.dayLow, safePrice);
      market.change = (market.price / Math.max(0.0001, market.dayOpen) - 1) * 100;
    });

    if (isDemo) {
      await loadDemoPositions();
      state.balance = await loadDemoBalance();
    } else {
      await loadRealTestPositions();
      state.realTestBalance = await loadRealTestBalance();
      renderPositions();
    }

    const closedNow = isDemo ? state.history : state.realTestHistory;
    const justClosed = Array.from(openPositionsBeforeUpdate.keys())
      .map((id) => closedNow.find((position) => position.id === id))
      .filter(Boolean);

    if (justClosed.length) {
      const position = justClosed[justClosed.length - 1];
      showTradeResult({
        status: "closed",
        side: position.side,
        marketId: position.marketId,
        position,
        outcome: position.outcome,
      });
    } else if (state.tradeDisplay && state.tradeDisplay.status === "open") {
      const openPosition = (isDemo ? state.positions : state.realTestPositions)
        .find((position) => position.id === state.tradeDisplay.position.id);
      if (openPosition) state.tradeDisplay.position = openPosition;
    }

    renderBalance();
    state.quoteErrorNotified = false;
  } catch (error) {
    markets.forEach((market) => {
      const reference = getChartReferencePrice(market);
      const basePrice = sanitizeMarketPrice(market.price, market, reference);
      const drift = (Math.random() - 0.5) * market.volatility * 1.6;
      market.price = sanitizeMarketPrice(basePrice * (1 + drift), market, reference);
      if (!isPlausibleMarketPrice(market.dayOpen, reference)) market.dayOpen = reference;
      if (!isPlausibleMarketPrice(market.dayHigh, reference)) market.dayHigh = market.price;
      if (!isPlausibleMarketPrice(market.dayLow, reference)) market.dayLow = market.price;
      market.dayHigh = Math.max(market.dayHigh, market.price);
      market.dayLow = Math.min(market.dayLow, market.price);
      market.change = (market.price / Math.max(0.0001, market.dayOpen) - 1) * 100;
    });
    if (!state.quoteErrorNotified) {
      toast(`Could not update market prices from server. Showing simulated movement.`, true);
      state.quoteErrorNotified = true;
    }
  } finally {
    state.marketQuoteLoading = false;
  }

  const active = activeMarket();
  if (active) syncActiveMarketCandle(active.price);

  renderMarketStrip();
  renderWatchlist();
  renderChart();
  renderPositions();
  renderTradeResult();
}


async function selectAccountMode(mode) {
  if (mode !== "demo" && mode !== "real") return;

  if (state.isSubmittingTrade) {
    toast("Wait for the current trade request to finish.", true);
    return;
  }

  state.accountMode = mode;
  renderDemoDeposits();
  renderAccountMode();
  renderPositions();

  try {
    if (mode === "demo") {
      state.balance = await loadDemoBalance();
      await loadDemoPositions();
    } else {
      state.realTestBalance = await loadRealTestBalance();
      await Promise.all([loadRealTestTransactions(), loadRealTestPositions()]);
      renderPositions();
    }

    renderAccountMode();
  } catch (error) {
    toast(
      `Could not load account: ${getErrorMessage(error, "Account loading failed.")}`,
      true
    );
  }
}

function fundsActionChoices(isDemo) {
  return isDemo
    ? [["deposit", "Deposit"], ["set", "Set balance"]]
    : [["deposit", "Deposit"], ["withdrawal", "Withdraw"]];
}

function getDepositProviders() {
  const api = window.NexaTradePayments;
  if (!api || typeof api.getDepositProviders !== "function") return [];
  return api.getDepositProviders();
}

function renderFundsProviderOptions() {
  const select = $("#funds-provider");
  if (!select) return;
  const providers = getDepositProviders();
  const options = providers.map((provider) => [provider.id, provider.label || provider.id]);

  select.replaceChildren(...options.map(([value, label]) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    return option;
  }));

  if (providers.length && !providers.some((provider) => provider.id === select.value)) {
    select.value = providers[0].id;
  }
}

function setFundsCheckoutResult(message, isError, status) {
  const box = $("#funds-checkout-result");
  const modal = $("#funds-modal");
  const icon = $("#funds-status-icon");
  const title = $("#funds-status-title");
  const detail = $("#funds-status-message");
  const action = $("#funds-status-action");
  if (!message) {
    box.hidden = true;
    box.className = "funds-checkout-result";
    modal.classList.remove("payment-status-active");
    icon.textContent = "";
    title.textContent = "";
    detail.textContent = "";
    action.hidden = true;
    action.dataset.action = "";
    return;
  }

  const statusType = status || (isError ? "failed" : "info");
  const isStatusCard = ["pending", "success", "failed"].includes(statusType);
  const statusTitles = {
    pending: "Waiting for payment",
    success: "Payment successful",
    failed: "Payment failed",
  };
  const errorClass = isError && statusType === "info" ? " error" : "";

  box.hidden = false;
  box.className = `funds-checkout-result ${statusType}${errorClass}`;
  modal.classList.toggle("payment-status-active", isStatusCard);
  icon.textContent = statusType === "success" ? "✓" : statusType === "failed" ? "×" : "";
  title.textContent = statusTitles[statusType] || "";
  detail.textContent = message;
  action.hidden = !isStatusCard;
  action.dataset.action = statusType === "pending" ? "stop" : "continue";
  action.textContent = statusType === "pending" ? "Stop checking" : "Continue";
}

function stopMegapayStatusPolling() {
  if (state.megapayStatusPollTimer) window.clearTimeout(state.megapayStatusPollTimer);
  state.megapayStatusPollTimer = null;
  state.megapayStatusPollAttempts = 0;
  state.isMegapayStatusPolling = false;
}

function scheduleMegapayStatusPoll() {
  if (!state.isMegapayStatusPolling || !state.pendingMegapayDeposit || state.megapayStatusPollTimer) return;
  if (state.megapayStatusPollAttempts >= MEGAPAY_STATUS_MAX_POLLS) {
    toast("M-Pesa confirmation is still pending. Your balance will refresh after the provider confirms payment.", true);
    return;
  }

  state.megapayStatusPollTimer = window.setTimeout(async () => {
    state.megapayStatusPollTimer = null;
    if (!state.pendingMegapayDeposit) return;
    state.megapayStatusPollAttempts += 1;
    const result = await checkMegapayDepositStatus();
    if (!state.isMegapayStatusPolling) return;
    if (result && ["completed", "failed", "cancelled", "missing"].includes(result.status)) return;
    scheduleMegapayStatusPoll();
  }, MEGAPAY_STATUS_POLL_INTERVAL_MS);
}

function startMegapayStatusPolling() {
  stopMegapayStatusPolling();
  state.isMegapayStatusPolling = true;
  scheduleMegapayStatusPoll();
}

async function checkMegapayDepositStatus() {
  const pending = state.pendingMegapayDeposit;
  const checkingUserId = state.userId;
  if (!pending) return { status: "missing" };

  const api = window.NexaTradePayments;
  if (!api || typeof api.checkStatus !== "function") {
    console.warn("Payment status check is not available.");
    return { status: "error" };
  }

  try {
    let accessToken = null;
    if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.getSession === "function") {
      const { data, error } = await supabaseClient.auth.getSession();
      if (error) throw error;
      accessToken = data && data.session ? data.session.access_token : null;
    }

    const result = await api.checkStatus(pending.providerId, {
      transactionRequestId: pending.transactionRequestId,
      reference: pending.reference,
      email: pending.email || null,
      accessToken: accessToken,
      apikey: supabaseConfig && supabaseConfig.publishableKey ? supabaseConfig.publishableKey : null,
    });

    if (!result || !result.ok) {
      throw new Error((result && result.error) || "Could not check payment status.");
    }
    if (state.userId !== checkingUserId || state.pendingMegapayDeposit !== pending) {
      return { status: "stale" };
    }

    const response = result.raw && typeof result.raw === "object" ? result.raw : {};
    const providerStatus = String(response.status || response.payment_status || response.state || "").toLowerCase();
    const verified = response.verified === true;

    if (!result.localTest && verified
      && (providerStatus === "completed" || response.credited === true || response.already_credited === true)) {
      state.pendingMegapayDeposit = null;
      stopMegapayStatusPolling();
      try {
        state.realTestBalance = await loadRealTestBalance();
        await loadRealTestTransactions();
        renderBalance();
        setFundsCheckoutResult(
          "Your M-Pesa payment was confirmed and your balance has been credited.",
          false,
          "success",
        );
        toast("Payment verified and credited. Your balance and transactions have been refreshed.");
      } catch (error) {
        console.error("Payment was verified, but the account display could not be refreshed:", error);
        setFundsCheckoutResult(
          "Your M-Pesa payment was confirmed. Reload the page if your balance has not refreshed.",
          false,
          "success",
        );
        toast(`Payment verified, but the account display could not be refreshed: ${getErrorMessage(error, "refresh failed.")}`, true);
      }
      return { status: "completed" };
    }

    if (!result.localTest && verified && ["failed", "cancelled"].includes(providerStatus)) {
      state.pendingMegapayDeposit = null;
      stopMegapayStatusPolling();
      const message = providerStatus === "cancelled"
        ? "The M-Pesa prompt was rejected or cancelled. No balance was credited."
        : "The M-Pesa payment failed. No balance was credited.";
      setFundsCheckoutResult(message, true, "failed");
      toast(`M-Pesa payment ${providerStatus}. No deposit was credited.`, true);
      return { status: providerStatus };
    }

    return { status: verified ? (providerStatus || "pending") : "pending" };
  } catch (error) {
    console.warn("Could not check M-Pesa deposit status:", error);
    return { status: "error", error: error };
  }
}

async function resumePendingMegapayDeposit() {
  if (!supabaseClient || !state.userId) return;
  const userId = state.userId;
  const { data, error } = await supabaseClient
    .from("megapay_deposits")
    .select("reference, transaction_request_id, amount, email")
    .eq("user_id", userId)
    .in("status", ["pending", "processing"])
    .order("created_at", { ascending: false })
    .limit(1);

  if (error) throw error;
  if (state.userId !== userId) return;
  const deposit = data && data[0];
  if (!deposit) return;

  state.pendingMegapayDeposit = {
    providerId: "megapay",
    transactionRequestId: String(deposit.transaction_request_id || deposit.reference),
    reference: String(deposit.reference),
    email: deposit.email || "",
    amount: Number(deposit.amount) || 0,
  };
  startMegapayStatusPolling();
}

function openFundsModal(preferredAction) {
  const isDemo = state.accountMode === "demo";

  $("#funds-title").textContent = isDemo
    ? "Deposit demo funds"
    : "Manage account";

  const fundsDescription = isDemo
    ? "Add demo funds for training, or set an exact demo balance. No real money is involved."
    : "";
  $("#funds-description").textContent = fundsDescription;
  $("#funds-description").hidden = !fundsDescription;

  const actionSelect = $("#funds-action");
  actionSelect.replaceChildren(...fundsActionChoices(isDemo).map(([value, label]) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    return option;
  }));

  if (typeof preferredAction === "string"
    && fundsActionChoices(isDemo).some(([value]) => value === preferredAction)) {
    actionSelect.value = preferredAction;
  }

  renderFundsProviderOptions();
  setFundsCheckoutResult("", false);
  if (state.pendingMegapayDeposit) startMegapayStatusPolling();

  $("#funds-amount-field").hidden = false;
  $("#funds-action-field").hidden = false;

  $("#funds-amount").min = (Math.ceil(usdToDisplayAmount(isDemo ? 0 : 0.77) * 100) / 100).toFixed(2);
  $("#funds-amount").step = "0.01";
  $("#funds-amount").value = usdToDisplayAmount(7.69).toFixed(2);

  const withdrawalPhone = $("#funds-withdrawal-phone");
  if (withdrawalPhone) {
    const normalized = normalizeMsisdn(state.userPhone || "");
    setPhoneInputValue(withdrawalPhone, normalized || state.userPhone || "");
  }

  $("#confirm-funds").hidden = false;
  $("#confirm-funds").className = "trade-submit buy-submit";
  $("#confirm-funds").disabled = false;

  updateFundsActionButton();

  $("#funds-modal").hidden = false;
  $("#funds-amount").focus();
}

function closeFundsModal() {
  $("#funds-modal").hidden = true;
  setFundsCheckoutResult("", false);
}

function setWithdrawalMethod(method) {
  if (method !== "mpesa" && method !== "bank") return;

  const methodInput = $("#withdrawal-method");
  if (methodInput) methodInput.value = method;

  document.querySelectorAll("[data-withdrawal-method]").forEach((button) => {
    const selected = button.dataset.withdrawalMethod === method;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });

  updateFundsActionButton();
}

function updateFundsActionButton() {
  const isDemo = state.accountMode === "demo";
  const action = $("#funds-action").value;
  const button = $("#confirm-funds");
  const label = document.querySelector("#funds-amount-field label");
  const providerField = $("#funds-provider-field");
  const providerNote = $("#funds-provider-note");
  const providers = getDepositProviders();
  const provider = $("#funds-provider") ? $("#funds-provider").value : "";
  const isRealDeposit = !isDemo && action === "deposit";
  const isRealWithdrawal = !isDemo && action === "withdrawal";
  const usingExternalProvider = isRealDeposit && Boolean(provider);

  const providerDetails = $("#funds-provider-details");
  const withdrawalDetails = $("#funds-withdrawal-details");
  const withdrawalMethod = $("#withdrawal-method") ? $("#withdrawal-method").value : "mpesa";
  const mpesaWithdrawalDetails = $("#funds-withdrawal-mpesa-details");
  const bankWithdrawalDetails = $("#funds-withdrawal-bank-details");

  if (providerField) providerField.hidden = !isRealDeposit;
  if (providerDetails) providerDetails.hidden = !usingExternalProvider;
  if (withdrawalDetails) withdrawalDetails.hidden = !isRealWithdrawal;
  if (mpesaWithdrawalDetails) mpesaWithdrawalDetails.hidden = !isRealWithdrawal || withdrawalMethod !== "mpesa";
  if (bankWithdrawalDetails) bankWithdrawalDetails.hidden = !isRealWithdrawal || withdrawalMethod !== "bank";

  if (!isRealDeposit) {
    if (providerNote) providerNote.textContent = "";
  } else if (!providers.length) {
    if (providerNote) providerNote.textContent = "M-Pesa deposits are not configured right now.";
  } else {
    if (providerNote) providerNote.textContent = "Real account deposits use M-Pesa STK push only. Switch to Demo mode for test deposits.";
    const emailInput = $("#funds-email");
    const profileEmail = $("#profile-email") ? $("#profile-email").value.trim() : "";
    const fallbackEmail = profileEmail || state.userEmail || "";
    if (emailInput && !emailInput.value && fallbackEmail.includes("@")) {
      emailInput.value = fallbackEmail;
    }
  }

  const amountInput = $("#funds-amount");
  const minimumUsd = action === "set" ? 0 : action === "withdrawal" ? 4.62 : 0.77;
  if (amountInput) {
    amountInput.min = (Math.ceil(usdToDisplayAmount(minimumUsd) * 100) / 100).toFixed(2);
  }

  if (action === "set") {
    button.innerHTML = 'Set demo balance <span>→</span>';
    if (label) label.textContent = `NEW DEMO BALANCE IN ${displayCurrency}`;
    if (amountInput) amountInput.value = usdToDisplayAmount(Number(state.balance || 0)).toFixed(2);
    setFundsCheckoutResult("", false);
    return;
  }

  if (action === "withdrawal") {
    button.innerHTML = 'Withdraw funds <span>→</span>';
    if (label) label.textContent = `AMOUNT IN ${displayCurrency}`;
    setFundsCheckoutResult("", false);
    return;
  }

  if (usingExternalProvider) {
    button.innerHTML = 'Continue to payment <span>→</span>';
    if (label) label.textContent = `AMOUNT IN ${displayCurrency}`;
  } else {
    button.innerHTML = isDemo
      ? 'Deposit demo funds <span>→</span>'
      : 'Deposit funds <span>→</span>';
    if (label) label.textContent = isDemo
      ? `DEMO AMOUNT IN ${displayCurrency}`
      : `AMOUNT IN ${displayCurrency}`;
  }
}

function setNavigationMenuOpen(isOpen) {
  document.body.classList.toggle("menu-open", isOpen);
  $("#menu-backdrop").hidden = !isOpen;
  $("#menu-toggle").setAttribute("aria-expanded", String(isOpen));
  $("#menu-toggle").setAttribute("aria-label", isOpen ? "Close navigation menu" : "Open navigation menu");
}

async function refreshInternalTransferBalance() {
  if (!state.userId || !supabaseClient) {
    toast("Sign in to transfer funds.", true);
    return;
  }

  try {
    state.realTestBalance = await loadRealTestBalance();
    $("#internal-transfer-balance").textContent = money(state.realTestBalance);
  } catch (error) {
    toast(`Could not load transfer balance: ${getErrorMessage(error, "Account loading failed.")}`, true);
  }
}

function isValidTransferPhoneNumber(identifier) {
  const value = String(identifier || "").trim();
  if (!/^\+?[0-9\s().-]+$/.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

function transferRecipientLabel(identifier) {
  const digits = String(identifier || "").replace(/\D/g, "");
  return digits.slice(-4);
}

async function submitInternalTransfer(event) {
  event.preventDefault();
  if (state.isSubmittingTransfer) return;
  if (!supabaseClient || !state.userId) {
    toast("Sign in to transfer funds.", true);
    return;
  }

  const recipientIdentifier = getPhoneInputValue($("#transfer-recipient-identifier"));
  const amount = Number($("#transfer-amount").value);
  const recipientInput = $("#transfer-recipient-identifier");
  const amountInput = $("#transfer-amount");
  const errorBox = $("#internal-transfer-error");
  const submitButton = $("#submit-internal-transfer");
  errorBox.hidden = true;
  errorBox.textContent = "";

  if (!isValidTransferPhoneNumber(recipientIdentifier)) {
    errorBox.textContent = "Enter a valid phone number registered to a NexaTrade account.";
    errorBox.hidden = false;
    recipientInput.focus();
    return;
  }

  if (!Number.isFinite(amount) || amount <= 0 || Number(amount.toFixed(2)) !== amount) {
    errorBox.textContent = "Enter an amount greater than zero with no more than two decimal places.";
    errorBox.hidden = false;
    return;
  }
  state.isSubmittingTransfer = true;
  submitButton.disabled = true;
  submitButton.textContent = "Checking recipient...";
  recipientInput.disabled = true;
  amountInput.disabled = true;

  try {
    const { data: verification, error: verificationError } = await supabaseClient.rpc("real_test_internal_transfer", {
      p_recipient_identifier: recipientIdentifier,
      p_amount: amount,
      p_confirm_only: true
    });
    if (verificationError) throw verificationError;
    if (verification?.recipient_found !== true || verification?.recipient_has_account !== true) {
      throw new Error("User not registered.");
    }

    const confirmed = window.confirm(
      `Send ${money(amount)} to the NexaTrade account with phone ending ${transferRecipientLabel(recipientIdentifier)}?`
    );
    if (!confirmed) return;

    submitButton.textContent = "Sending transfer...";
    const { data, error } = await supabaseClient.rpc("real_test_internal_transfer", {
      p_recipient_identifier: recipientIdentifier,
      p_amount: amount,
      p_confirm_only: false
    });
    if (error) throw error;

    const updatedBalance = Number(data?.balance);
    if (Number.isFinite(updatedBalance) && updatedBalance >= 0) state.realTestBalance = updatedBalance;
    $("#internal-transfer-balance").textContent = money(state.realTestBalance);
    setPhoneInputValue(recipientInput, "");
    amountInput.value = "";
    toast(`Transfer of ${money(amount)} sent to phone ending ${transferRecipientLabel(recipientIdentifier)}.`);

    try {
      const [balance] = await Promise.all([loadRealTestBalance(), loadRealTestTransactions()]);
      state.realTestBalance = balance;
      $("#internal-transfer-balance").textContent = money(balance);
    } catch (refreshError) {
      toast(`Transfer sent, but account details could not be refreshed: ${getErrorMessage(refreshError, "Refresh failed.")}`, true);
    }
  } catch (error) {
    const errorMessage = getErrorMessage(error, "Could not complete the transfer.");
    const message = /user not registered|no nexatrade account matches/i.test(errorMessage)
      ? "User not registered."
      : errorMessage;
    errorBox.textContent = message;
    errorBox.hidden = false;
    toast(message === "User not registered." ? message : `Transfer failed: ${message}`, true);
  } finally {
    state.isSubmittingTransfer = false;
    submitButton.disabled = false;
    submitButton.innerHTML = "Send funds <span>→</span>";
    recipientInput.disabled = false;
    amountInput.disabled = false;
  }
}

function selectView(view) {
  const panel = $(`[data-view-panel="${view}"]`);
  if (!panel) return;
  $$("[data-view-panel]").forEach((item) => { item.hidden = item !== panel; });
  $$(".nav-link[data-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });
  $("#page-title").textContent = view === "Transfer" ? "Transfer Funds" : view;
  if (view === "Markets") renderMarketStrip();
  if (view === "History") {
    state.showingHistory = true;
    renderPositions();
  }
  if (view === "Trade") renderChart();
  if (view === "Transfer") refreshInternalTransferBalance();
  setNavigationMenuOpen(false);
  window.scrollTo({ top: 0 });
}

function toggleProfileDetails() {
  const details = $("#profile-details");
  details.hidden = !details.hidden;
  $("#profile-button").setAttribute("aria-expanded", String(!details.hidden));
}

function setProfileMessage(message = "", type = "") {
  const element = $("#profile-message");
  if (!element) return;
  element.textContent = message;
  element.classList.remove("error", "success");
  if (type) element.classList.add(type);
}

async function saveProfile(event) {
  if (event) event.preventDefault();
  if (!supabaseClient) {
    setProfileMessage("Supabase is not configured.", "error");
    return;
  }

  const saveButton = $("#profile-save");
  const nameInput = $("#profile-name");
  const emailInput = $("#profile-email");
  const phoneInput = $("#profile-phone");
  const fullName = nameInput ? nameInput.value.trim() : "";
  const email = emailInput ? emailInput.value.trim().toLowerCase() : "";
  const phoneValue = getPhoneInputValue(phoneInput);
  const normalizedPhone = phoneValue ? normalizeMsisdn(phoneValue) : "";
  if (!fullName) {
    setProfileMessage("Enter your name.", "error");
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setProfileMessage("Enter a valid email address.", "error");
    return;
  }
  if (phoneValue && !/^0\d{9}$/.test(normalizedPhone)) {
    setProfileMessage("Enter a valid phone number (e.g. 0712345678) or leave it blank.", "error");
    return;
  }

  const payload = { data: { full_name: fullName, phone: normalizedPhone || phoneValue } };
  const emailChanged = email !== (state.userEmail || "").trim().toLowerCase();
  if (emailChanged) payload.email = email;

  if (saveButton) saveButton.disabled = true;
  setProfileMessage("Saving profile...", "");
  try {
    const { data, error } = await supabaseClient.auth.updateUser(payload);
    if (error) throw error;

    state.userName = fullName;
    state.userPhone = normalizedPhone || phoneValue;
    if (emailInput) emailInput.value = email;
    if (phoneInput) setPhoneInputValue(phoneInput, state.userPhone);
    const avatar = $("#profile-avatar");
    if (avatar) avatar.textContent = fullName.charAt(0).toUpperCase();

    const updatedEmail = data && data.user && data.user.email ? String(data.user.email).toLowerCase() : state.userEmail;
    const confirmationNeeded = emailChanged && updatedEmail !== email;
    if (!confirmationNeeded && updatedEmail) state.userEmail = updatedEmail;
    if (!confirmationNeeded) state.userEmail = email;

    const message = confirmationNeeded
      ? "Profile saved. Check your new email inbox to confirm the email change."
      : "Profile updated.";
    setProfileMessage(message, "success");
    toast(message);
  } catch (error) {
    const message = getErrorMessage(error, "Could not update profile.");
    setProfileMessage(message, "error");
    toast(`Could not update profile: ${message}`, true);
  } finally {
    if (saveButton) saveButton.disabled = false;
  }
}

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeMsisdn(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10 && digits.startsWith("0")) return digits;
  if (digits.length === 9 && digits.startsWith("7")) return "0" + digits;
  if (digits.length === 12 && digits.startsWith("254")) return "0" + digits.slice(3);
  return digits;
}
function maskPhoneNumber(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length < 7) return value || "";
  return digits.slice(0, 4) + "****" + digits.slice(-2);
}

function getPhoneInputValue(input) {
  if (!input) return "";
  return input.dataset.fullPhoneValue !== undefined
    ? input.dataset.fullPhoneValue
    : input.value.trim();
}

function setPhoneInputValue(input, value) {
  if (!input) return;
  const fullValue = String(value || "").trim();
  input.dataset.fullPhoneValue = fullValue;
  input.value = maskPhoneNumber(fullValue);
}

function initializePhonePrivacy() {
  $$('input[type="tel"]').forEach((input) => {
    input.dataset.fullPhoneValue = input.value.trim();
    input.value = maskPhoneNumber(input.dataset.fullPhoneValue);

    input.addEventListener("focus", () => {
      input.value = input.dataset.fullPhoneValue || "";
    });
    input.addEventListener("input", () => {
      input.dataset.fullPhoneValue = input.value;
    });
    input.addEventListener("blur", () => {
      input.dataset.fullPhoneValue = input.value.trim();
      input.value = maskPhoneNumber(input.dataset.fullPhoneValue);
    });
  });
}

async function submitExternalDeposit(amount, providerId, amountCurrency = "USD") {
  const api = window.NexaTradePayments;
  if (!api || typeof api.createCheckout !== "function") {
    throw new Error("Payment integration is not available. Reload the page and try again.");
  }

  const rawMsisdn = getPhoneInputValue($("#funds-msisdn"));
  const msisdn = normalizeMsisdn(rawMsisdn);
  if (!/^0\d{9}$/.test(msisdn)) {
    throw new Error("Enter a valid M-Pesa phone number (e.g. 0712345678).");
  }
  const email = $("#funds-email") ? String($("#funds-email").value || "").trim() : "";

  const reference = typeof api.createReference === "function"
    ? api.createReference("NEXATRADE")
    : ("NEXATRADE-" + Date.now());

  let accessToken = null;
  try {
    if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.getSession === "function") {
      const { data } = await supabaseClient.auth.getSession();
      accessToken = data && data.session ? data.session.access_token : null;
    }
  } catch (_) { accessToken = null; }

  setFundsCheckoutResult(
    "Sending the STK push request to your phone. Please wait.",
    false,
    "pending",
  );

  const amountKes = amountCurrency === "KES"
    ? Math.round(amount * 100) / 100
    : Math.round(amount * KES_PER_USD * 100) / 100;

  const result = await api.createCheckout(providerId, {
    amount: amountKes,
    currency: "KES",
    reference: reference,
    msisdn: msisdn,
    email: email || null,
    accessToken: accessToken,
    apikey: supabaseConfig && supabaseConfig.publishableKey ? supabaseConfig.publishableKey : null,
    metadata: {
      userId: state.userId || null,
      accountMode: state.accountMode,
      purpose: "deposit",
    },
  });

  if (!result || !result.ok) {
    throw new Error((result && result.error) || "Could not start the payment checkout.");
  }

  if (result.localTest) {
    setFundsCheckoutResult(result.message || "Payment test mode is enabled; no M-Pesa deposit was started.", false);
    return;
  }

  const ref = String(result.reference || reference);
  const transactionRequestId = String(result.transactionRequestId || (result.raw && (result.raw.transaction_request_id || result.raw.CheckoutRequestID || result.raw.MerchantRequestID || result.raw.requestId)) || ref);
  state.pendingMegapayDeposit = {
    providerId: providerId,
    transactionRequestId: transactionRequestId,
    reference: ref,
    email: email || "",
    amount: amountKes,
  };
  startMegapayStatusPolling();

  setFundsCheckoutResult(
    "Complete the M-Pesa prompt on your phone. We will update your account automatically.",
    false,
    "pending",
  );
  toast("STK push request sent. Check your phone to enter your PIN and complete payment.");
}

async function submitDemoFunds() {
  const isDemo = state.accountMode === "demo";
  const action = $("#funds-action").value;
  const enteredAmount = Number($("#funds-amount").value);
  const amount = Math.round(displayAmountToUsd(enteredAmount) * 100) / 100;
  const isSet = isDemo && action === "set";
  const minimum = isSet ? 0 : action === "withdrawal" ? 4.62 : 0.77;
  const providerId = $("#funds-provider") ? $("#funds-provider").value : "";
  const useExternalProvider = !isDemo && action === "deposit" && providerId && providerId !== "instant";

  setFundsCheckoutResult("", false);

  if (useExternalProvider && state.pendingMegapayDeposit) {
    const confirmButton = $("#confirm-funds");
    if (confirmButton) confirmButton.disabled = true;
    let pendingStatus;
    try {
      pendingStatus = await checkMegapayDepositStatus();
    } finally {
      if (confirmButton) confirmButton.disabled = false;
    }

    if (!state.pendingMegapayDeposit) return;

    startMegapayStatusPolling();
    const previousStatus = pendingStatus && pendingStatus.status;
    toast(
      previousStatus === "pending" || previousStatus === "processing"
        ? "An earlier M-Pesa request is still awaiting confirmation. No new payment was started; wait for its confirmation before retrying."
        : "Could not confirm the earlier M-Pesa request. No new payment was started; please try again shortly.",
      true
    );
    return;
  }

  if (!isDemo && action === "deposit" && !useExternalProvider) {
    toast("Real account deposits use M-Pesa STK push only. Use Demo mode for test deposits.", true);
    return;
  }

  if (!Number.isFinite(enteredAmount)
    || enteredAmount < 0
    || amount < minimum
    || Math.round(enteredAmount * 100) !== enteredAmount * 100) {
    toast(
      isSet
        ? "Enter a demo balance of 0 or more with no more than two decimal places."
        : action === "withdrawal"
          ? `Enter a withdrawal of at least ${money(minimum)} with no more than two decimal places.`
          : `Enter a ${isDemo ? "demo" : "test"} ${action} of at least ${money(minimum)} with no more than two decimal places.`,
      true
    );
    return;
  }

  let withdrawalPhone = "";
  let withdrawalBank = "";
  let withdrawalAccountName = "";
  let withdrawalAccountNumber = "";
  const withdrawalMethod = $("#withdrawal-method") ? $("#withdrawal-method").value : "mpesa";

  if (!isDemo && action === "withdrawal") {
    if (withdrawalMethod === "bank") {
      withdrawalBank = $("#funds-withdrawal-bank").value.trim();

      if (withdrawalBank && withdrawalBank !== "KCB Bank Kenya") {
        toast(`${withdrawalBank} withdrawals are not yet supported. Please select KCB Bank Kenya.`, true);
        return;
      }
      withdrawalAccountName = $("#funds-withdrawal-account-name").value.trim();
      withdrawalAccountNumber = $("#funds-withdrawal-account-number").value.replace(/\s/g, "");

      if (!withdrawalBank) {
        toast("Please select a bank.", true);
        return;
      }
      if (withdrawalAccountName.length < 2) {
        toast("Enter the account holder name.", true);
        return;
      }
      if (!/^\d{5,20}$/.test(withdrawalAccountNumber)) {
        toast("Enter a valid bank account number (5 to 20 digits).", true);
        return;
      }

      if (!window.confirm(
        `Confirm withdrawal of ${money(amount)} to ${withdrawalBank}, account ending ${withdrawalAccountNumber.slice(-4)}?`
      )) return;
    } else {
      withdrawalPhone = normalizeMsisdn(getPhoneInputValue($("#funds-withdrawal-phone")) || state.userPhone);
      if (!/^0\d{9}$/.test(withdrawalPhone)) {
        toast("Enter a valid phone number for withdrawal (e.g. 0712345678).", true);
        return;
      }
      if (!window.confirm(`Confirm withdrawal of ${money(amount)} to ${maskPhoneNumber(withdrawalPhone)}?`)) {
        return;
      }
    }
  }

  $("#confirm-funds").disabled = true;
  try {
    if (useExternalProvider) {
      await submitExternalDeposit(enteredAmount, providerId, displayCurrency);
      state.realTestBalance = await loadRealTestBalance();
      renderBalance();
      await loadRealTestTransactions();


      return;
    }

    if (!isDemo && action === "withdrawal" && withdrawalPhone) {
      state.userPhone = withdrawalPhone;
      const profilePhoneInput = $("#profile-phone");
      if (profilePhoneInput) setPhoneInputValue(profilePhoneInput, withdrawalPhone);
      try {
        if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.updateUser === "function") {
          await supabaseClient.auth.updateUser({ data: { phone: withdrawalPhone } });
        }
      } catch (_) {
        // Keep withdrawal flow working even if profile phone persistence fails.
      }
    }

    let rpcName = isSet
      ? "demo_set_balance"
      : isDemo
        ? "demo_deposit"
        : action === "withdrawal"
          ? "real_test_withdraw"
          : "real_test_deposit";

    let rpcArgs = isSet
      ? { p_balance: amount }
      : { p_amount: amount };

    const isKcbBankWithdrawal =
      !isDemo && action === "withdrawal" && withdrawalMethod === "bank" && withdrawalBank === "KCB Bank Kenya";

    if (isKcbBankWithdrawal) {
      const requestFingerprint = [
        amount.toFixed(2),
        "KCB Bank Kenya",
        withdrawalAccountName,
        withdrawalAccountNumber
      ].join("|");

      if (
        !pendingBankWithdrawalRequest ||
        pendingBankWithdrawalRequest.fingerprint !== requestFingerprint
      ) {
        if (!window.crypto || typeof window.crypto.randomUUID !== "function") {
          throw new Error("Secure request IDs are unavailable. Please use a modern browser and try again.");
        }

        pendingBankWithdrawalRequest = {
          fingerprint: requestFingerprint,
          id: window.crypto.randomUUID()
        };
      }

      rpcName = "real_test_bank_withdraw";
      rpcArgs = {
        p_amount: amount,
        p_request_id: pendingBankWithdrawalRequest.id,
        p_bank: "KCB Bank Kenya",
        p_recipient_name: withdrawalAccountName,
        p_account_number: withdrawalAccountNumber
      };
    }

    const { error } = await supabaseClient.rpc(rpcName, rpcArgs);

    if (error) throw error;

    // Re-read the authoritative balance and paint it immediately, so a failure
    // in the ledger query can never leave the card showing the old figure.
    // Then refresh the transaction list.
    if (isDemo) {
      state.balance = await loadDemoBalance();
      renderBalance();
      await loadDemoDeposits();
    } else {
      state.realTestBalance = await loadRealTestBalance();
      renderBalance();
      await loadRealTestTransactions();

      if (isKcbBankWithdrawal) {
        pendingBankWithdrawalRequest = null;
      }


    }

    closeFundsModal();

    if (!isSet && !isDemo && action === "withdrawal") {
      showTradeResult({
        kind: "notice",
        status: "notice",
        tone: "success",
        title: "Withdraw Funds",
        isWithdrawalConfirmation: true,
        withdrawalTitle: withdrawalMethod === "bank" ? "Bank Withdrawal" : "Withdrawal Submitted",
        withdrawalMessage: withdrawalMethod === "bank"
          ? "Your withdrawal was recorded in your bank account."
          : "Your withdrawal was completed.",
        withdrawalReference:
          "NX" + Date.now().toString(36).toUpperCase() +
          Math.random().toString(36).substring(2, 6).toUpperCase() +
          (withdrawalMethod === "bank"
            ? ` · ${withdrawalBank} · Account ending ${withdrawalAccountNumber.slice(-4)}`
            : "")
      });
    } else {
      toast(
        isSet
          ? `Balance set to ${money(state.balance)}.`
          : isDemo
            ? `${money(amount)} added to your balance.`
            : `${money(amount)} added to your balance.`,
      );
    }
  } catch (error) {
    const message = getErrorMessage(error, "Could not update funds.");
    if (useExternalProvider && !state.pendingMegapayDeposit) {
      const requestWasStarted = $("#funds-modal").classList.contains("payment-status-active");
      setFundsCheckoutResult(message, true, requestWasStarted ? "failed" : "info");
    }
    toast(`Could not update funds: ${message}`, true);
  } finally {
    $("#confirm-funds").disabled = false;
  }
}

async function resetDemoBalance() {
  if (state.accountMode !== "demo") return;
  if (state.isSubmittingTrade || state.isSubmittingTransfer) {
    toast("Wait for the current trade or transfer to finish before resetting your demo balance.", true);
    return;
  }
  if (!supabaseClient) {
    toast("Supabase is not configured. Could not reset your demo balance.", true);
    return;
  }

  const button = $("#balance-deposit");
  if (button) button.disabled = true;
  try {
    const { error } = await supabaseClient.rpc("demo_set_balance", { p_balance: 76.85 });
    if (error) throw error;

    state.balance = await loadDemoBalance();
    renderBalance();
    try {
      await loadDemoDeposits();
    } catch (error) {
      console.error("Demo balance reset, but transaction history could not be refreshed:", error);
      toast(`Demo balance reset to ${money(state.balance)}, but transaction history could not be refreshed.`, true);
      return;
    }
    toast(`Demo balance reset to ${money(state.balance)}.`);
  } catch (error) {
    const detail = getErrorMessage(error, "request failed.");
    if ((error && error.code === "PGRST202") || /demo_set_balance[\s\S]*schema cache/i.test(detail)) {
      toast("Demo reset is not available yet. Run supabase-demo-balance-reset.sql in the Supabase SQL Editor, then reload and try again.", true);
    } else {
      toast(`Could not reset demo balance: ${detail}`, true);
    }
  } finally {
    if (button) button.disabled = false;
  }
}



function resetAiScanSignal() {
  const button = $("#ai-scan-button");
  if (!button) return;

  button.classList.remove("is-buy", "is-sell", "is-scanning");
  button.title = "Open AI Market Scanner";
  button.setAttribute("aria-label", "Open AI Market Scanner");
}

async function runAiMarketScan() {
  const button = $("#ai-scan-button");
  if (!button || button.disabled) return;

  const winRate = $("#ai-win-rate");
  const direction = $("#ai-signal-direction");
  const description = $("#ai-signal-description");
  const ring = $("#ai-probability-ring");
  const alert = $("#ai-scan-alert");
  const alertText = alert?.querySelector("p");
  const buySignal = $("#ai-buy-signal");
  const sellSignal = $("#ai-sell-signal");
  const scanAgain = $("#ai-scan-again");

  button.classList.add("is-scanning");
  button.disabled = true;

  if (scanAgain) {
    scanAgain.disabled = true;
    scanAgain.textContent = "ANALYZING...";
  }

  if (direction) direction.textContent = "ANALYZING";
  if (description) description.textContent = "AI is studying recent market movements...";
  if (winRate) winRate.textContent = "--%";
  if (alertText) alertText.textContent = "Analyzing market momentum and candle direction...";

  if (buySignal) buySignal.classList.remove("active");
  if (sellSignal) sellSignal.classList.remove("active");

  if (ring) {
    ring.style.background = "conic-gradient(#0ea5e9 0deg, #1e293b 0deg)";
  }

  try {
    await new Promise((resolve) => window.setTimeout(resolve, 3000));

    const { signal } = scanSimulatedMarketEntry();
    const probability = Math.floor(Math.random() * 40) + 61;
    const label = signal === "buy" ? "BUY" : "SELL";
    const market = activeMarket();
    const percentage = probability * 3.6;

    if (winRate) winRate.textContent = `${probability}%`;
    if (direction) direction.textContent = `${label} SIGNAL`;
    if (description) {
      description.textContent = `${label} opportunity detected from market movement.`;
    }

    if (ring) {
      ring.style.background =
        `conic-gradient(#0ea5e9 ${percentage}deg, #1e293b ${percentage}deg)`;
    }

    if (buySignal) buySignal.classList.toggle("active", signal === "buy");
    if (sellSignal) sellSignal.classList.toggle("active", signal === "sell");

    if (alertText) {
      alertText.textContent =
        `AI analysis complete. ${label} signal detected with ${probability}% estimated win-rate probability.`;
    }

    const marketSymbol = $("#ai-market-symbol");
    const marketStat = $("#ai-stat-market");

    if (marketSymbol) marketSymbol.textContent = market?.symbol || "XAUUSD";
    if (marketStat) marketStat.textContent = market?.symbol || "XAUUSD";

    button.classList.toggle("is-buy", signal === "buy");
    button.classList.toggle("is-sell", signal === "sell");
    button.title = `${label} signal detected. ${probability}% estimated win rate.`;
  } finally {
    button.classList.remove("is-scanning");
    button.disabled = false;

    if (scanAgain) {
      scanAgain.disabled = false;
      scanAgain.textContent = "✦ SCAN AGAIN";
    }
  }
}

function scanSimulatedMarketEntry() {
  const candles = Array.isArray(state.candles) ? state.candles.slice(-12) : [];
  const market = activeMarket();
  const fallbackSignal = Number(market && market.change) < 0 ? "sell" : "buy";
  if (!candles.length || !market) {
    return { signal: fallbackSignal };
  }

  const closes = candles.map((candle) => Number(candle.close)).filter(Number.isFinite);
  const last = candles[candles.length - 1];
  const recent = closes.slice(-4);
  const previous = closes.slice(-8, -4);
  const recentAvg = recent.length ? recent.reduce((sum, value) => sum + value, 0) / recent.length : Number(last.close || market.price || 0);
  const previousAvg = previous.length ? previous.reduce((sum, value) => sum + value, 0) / previous.length : recentAvg;
  const momentum = recentAvg - previousAvg;
  const lastDirection = Number(last.close || 0) - Number(last.open || 0);
  const priceRef = Math.max(Number(market.price || last.close || 1), 0.0001);
  const score = momentum + lastDirection + (Number(market.change || 0) * priceRef * 0.0005);
  const signal = score >= 0 ? "buy" : "sell";

  return { signal };
}




function prepareAiAutoTradeAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!aiAutoTradeAudioContext) aiAutoTradeAudioContext = new AudioContextClass();
    if (aiAutoTradeAudioContext.state === "suspended") {
      aiAutoTradeAudioContext.resume().catch(() => {});
    }
  } catch (error) {
    console.warn("Auto Trade audio is unavailable:", error);
  }
}

function playAiAutoTradeSound(outcome) {
  const context = aiAutoTradeAudioContext;
  if (!context || context.state !== "running") return;

  const now = context.currentTime;
  const isWin = outcome === "win";
  const notes = isWin
    ? [{ frequency: 523.25, at: 0, duration: 0.13 }, { frequency: 659.25, at: 0.14, duration: 0.13 }, { frequency: 783.99, at: 0.28, duration: 0.2 }]
    : [{ frequency: 392, at: 0, duration: 0.18 }, { frequency: 293.66, at: 0.2, duration: 0.24 }];

  notes.forEach((note) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = isWin ? "sine" : "triangle";
    oscillator.frequency.setValueAtTime(note.frequency, now + note.at);
    gain.gain.setValueAtTime(0.0001, now + note.at);
    gain.gain.exponentialRampToValueAtTime(isWin ? 0.12 : 0.10, now + note.at + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + note.duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(now + note.at);
    oscillator.stop(now + note.at + note.duration + 0.02);
  });
}

function renderAiAutoTradePositions() {
  const body = $("#ai-position-rows");
  const total = $("#ai-position-total");
  if (!body) return;

  const rows = aiAutoTradeSession?.positionRows || [];

  if (total) total.textContent = `${rows.length} TRADES`;

  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="4" class="ai-position-empty">No Auto Trade positions yet.</td></tr>';
    return;
  }

  body.innerHTML = rows.map((record) => {
    const side = record.side === "buy" ? "BUY" : "SELL";
    const sideClass = record.side === "buy" ? "position-buy" : "position-sell";
    const resultClass = record.status === "WON"
      ? "position-won"
      : record.status === "LOST"
        ? "position-lost"
        : "position-pending";

    const pnlText = record.pnl === null
      ? "—"
      : `${record.pnl >= 0 ? "+" : "−"}${money(Math.abs(record.pnl))}`;

    return `<tr>
      <td>${record.number}</td>
      <td class="${sideClass}">${side}</td>
      <td class="${resultClass}">${record.status}</td>
      <td>${pnlText}</td>
    </tr>`;
  }).join("");
}

function updateAiAutoTradeDisplay(message) {
  const session = aiAutoTradeSession;
  const count = $("#ai-auto-trade-count");
  const pnl = $("#ai-auto-trade-pnl");
  const status = $("#ai-auto-trade-status");
  const start = $("#ai-auto-trade-start");
  const stop = $("#ai-auto-trade-stop");
  const rule = $("#ai-auto-trade-rule");

  if (count) {
    count.textContent = session
      ? `${session.trades} / ${session.hasTargets ? "∞" : "6"}`
      : "0 / 6";
  }
  if (pnl) {
    pnl.textContent = money(session ? session.netPnl : 0);
    pnl.classList.toggle("is-positive", Boolean(session && session.netPnl > 0));
    pnl.classList.toggle("is-negative", Boolean(session && session.netPnl < 0));
  }
  if (status && message) status.textContent = message;
  if (start) start.disabled = Boolean(session && session.active);
  if (stop) stop.disabled = !(session && session.active);
  if (rule && session) {
    const targets = [];
    if (session.profitTarget > 0) targets.push(`profit target ${money(session.profitTarget)}`);
    if (session.stopLoss > 0) targets.push(`stop loss ${money(session.stopLoss)}`);
    rule.textContent = session.hasTargets
      ? `Trading continues until ${targets.join(" or ")} is reached.`
      : "No targets set: Auto Trade will stop after 6 completed trades.";
  }
}

function setAiAutoTradeControlsLocked(locked) {
  const controls = [
    $("#trade-amount"),
    $("#market-select"),
    $("#buy-trade"),
    $("#sell-trade"),
    ...$$(".account-tab"),
    ...$$("#trade-view .amount-presets button"),
  ].filter(Boolean);

  if (locked) {
    aiAutoTradeSession.previousControlStates = controls.map((control) => ({
      control,
      disabled: control.disabled,
    }));
    controls.forEach((control) => { control.disabled = true; });
  } else if (aiAutoTradeSession?.previousControlStates) {
    aiAutoTradeSession.previousControlStates.forEach(({ control, disabled }) => {
      control.disabled = disabled;
    });
    aiAutoTradeSession.previousControlStates = null;
  }
}

function updateAiAutoTradeSignal(signal) {
  const label = signal === "buy" ? "BUY" : "SELL";
  const direction = $("#ai-signal-direction");
  const description = $("#ai-signal-description");
  const buy = $("#ai-buy-signal");
  const sell = $("#ai-sell-signal");
  const market = activeMarket();

  if (direction) direction.textContent = `${label} SIGNAL`;
  if (description) description.textContent = `Auto Trade selected ${label} from the current market trend.`;
  if (buy) buy.classList.toggle("active", signal === "buy");
  if (sell) sell.classList.toggle("active", signal === "sell");
  if ($("#ai-market-symbol")) $("#ai-market-symbol").textContent = market?.symbol || "—";
  if ($("#ai-stat-market")) $("#ai-stat-market").textContent = market?.symbol || "—";
}

function stopAiAutoTrade() {
  if (!aiAutoTradeSession || !aiAutoTradeSession.active) return;
  aiAutoTradeSession.stopRequested = true;
  const status = $("#ai-auto-trade-status");
  if (status) {
    status.textContent = state.isSubmittingTrade
      ? "Stop requested. The current trade will settle before another trade can start."
      : "Stop requested. Auto Trade will not open another position.";
  }
  const stop = $("#ai-auto-trade-stop");
  if (stop) stop.disabled = true;
}

async function runAiAutoTrade() {
  if (aiAutoTradeSession?.active) return;

  if (!supabaseClient || !state.userId) {
    toast("Sign in and connect to NexaTrade before starting Auto Trade.", true);
    return;
  }
  if (state.isSubmittingTrade) {
    toast("Wait for the current trade to finish before starting Auto Trade.", true);
    return;
  }

  const amount = displayAmountToUsd(amountInput?.value);
  const profitRaw = $("#ai-auto-profit-target")?.value.trim() ?? "";
  const stopRaw = $("#ai-auto-stop-loss")?.value.trim() ?? "";
  const profitTarget = profitRaw === "" ? 0 : displayAmountToUsd(profitRaw);
  const stopLoss = stopRaw === "" ? 0 : displayAmountToUsd(stopRaw);

  if (!Number.isFinite(amount) || amount < MIN_POSITION) {
    toast(`Enter a trade amount of at least ${money(MIN_POSITION)} before starting Auto Trade.`, true);
    amountInput?.focus();
    return;
  }
  if ((profitRaw !== "" && (!Number.isFinite(profitTarget) || profitTarget <= 0)) ||
      (stopRaw !== "" && (!Number.isFinite(stopLoss) || stopLoss <= 0))) {
    toast("Enter a positive profit target and/or stop loss, or leave the field empty.", true);
    return;
  }
  if (amount > availableBalance()) {
    toast(`The trade amount exceeds your available balance of ${money(availableBalance())}.`, true);
    return;
  }

  // Start/resume audio directly from the user's Start button gesture.
  prepareAiAutoTradeAudio();

  const hasTargets = profitTarget > 0 || stopLoss > 0;
  aiAutoTradeSession = {
    active: true,
    stopRequested: false,
    trades: 0,
    positionRows: [],
    netPnl: 0,
    profitTarget,
    stopLoss,
    hasTargets,
    marketId: state.activeMarket,
    accountMode: state.accountMode,
    amount,
    previousControlStates: null,
  };

  setAiAutoTradeControlsLocked(true);
  showAiAutoTradePositionsOverlay();
  renderAiAutoTradePositions();
  updateAiAutoTradeDisplay("Auto Trade is running. Analyzing the market...");
  const alertText = $("#ai-scan-alert")?.querySelector("p");
  if (alertText) alertText.textContent = "Auto Trade is executing through the existing NexaTrade trading engine.";

  let stopReason = "Auto Trade stopped.";
  try {
    while (aiAutoTradeSession?.active && !aiAutoTradeSession.stopRequested) {
      const session = aiAutoTradeSession;

      if (state.activeMarket !== session.marketId || state.accountMode !== session.accountMode) {
        stopReason = "Auto Trade stopped because the selected market or account mode changed.";
        break;
      }
      if (!session.hasTargets && session.trades >= 6) {
        stopReason = "Six trades completed. Auto Trade stopped.";
        break;
      }
      if (availableBalance() < session.amount) {
        stopReason = "Insufficient balance for the next trade. Auto Trade stopped.";
        break;
      }

      const { signal } = scanSimulatedMarketEntry();
      updateAiAutoTradeSignal(signal);
      updateAiAutoTradeDisplay(`Trade ${session.trades + 1}: placing ${signal.toUpperCase()}...`);

      const positionRecord = {
        number: session.positionRows.length + 1,
        side: signal,
        status: "IN PROGRESS",
        pnl: null,
      };

      session.positionRows.push(positionRecord);
      renderAiAutoTradePositions();

      const result = await placeTrade(signal, { fromAuto: true });

      if (!aiAutoTradeSession) {
        stopReason = "Auto Trade session ended.";
        break;
      }
      if (!result || result.status !== "closed" || !result.position) {
        positionRecord.status = "FAILED";
        renderAiAutoTradePositions();

        stopReason = result?.message
          ? `Trade could not be completed: ${result.message}`
          : "Trade could not be confirmed. Auto Trade stopped safely.";
        break;
      }

      const tradePnl = Number(result.position.pnl);
      if (!Number.isFinite(tradePnl)) {
        stopReason = "The settled trade returned an invalid result. Auto Trade stopped safely.";
        break;
      }

      session.trades += 1;
      session.netPnl += tradePnl;

      const outcome = result.position.outcome;

      positionRecord.status = outcome === "win"
        ? "WON"
        : outcome === "loss"
          ? "LOST"
          : String(outcome || "COMPLETED").toUpperCase();

      positionRecord.pnl = tradePnl;
      renderAiAutoTradePositions();

      if (outcome === "win" || outcome === "loss") playAiAutoTradeSound(outcome);

      updateAiAutoTradeDisplay(
        `Trade ${session.trades} settled: ${String(outcome || "completed").toUpperCase()} · ${tradePnl >= 0 ? "+" : "−"}${money(Math.abs(tradePnl))}.`
      );

      if (session.profitTarget > 0 && session.netPnl >= session.profitTarget) {
        showAiAutoTradeMilestone("profit", session.profitTarget);
        stopReason = `Profit target reached (${money(session.netPnl)}). Auto Trade stopped.`;
        break;
      }
      if (session.stopLoss > 0 && session.netPnl <= -session.stopLoss) {
        showAiAutoTradeMilestone("loss", session.stopLoss);
        stopReason = `Stop loss reached (${money(session.netPnl)}). Auto Trade stopped.`;
        break;
      }
      if (session.stopRequested) {
        stopReason = "Auto Trade stopped by the user after the current trade settled.";
        break;
      }
      if (!session.hasTargets && session.trades >= 6) {
        stopReason = "Six trades completed. Auto Trade stopped.";
        break;
      }
    }
  } catch (error) {
    stopReason = `Auto Trade stopped safely: ${getErrorMessage(error, "Unexpected trading error.")}`;
  } finally {
    if (aiAutoTradeSession) {
      aiAutoTradeSession.active = false;
      aiAutoTradeSession.stopRequested = false;
      setAiAutoTradeControlsLocked(false);
      updateAiAutoTradeDisplay(stopReason);
      if (aiAutoTradeOverlayTimer) {
        clearTimeout(aiAutoTradeOverlayTimer);
      }
      aiAutoTradeOverlayTimer = setTimeout(
        hideAiAutoTradePositionsOverlay,
        6000
      );
    }
  }
}

function initialize() {
  if (displayCurrency === "KES" && amountInput?.value === "1.54") {
    amountInput.value = usdToDisplayAmount(1.54).toFixed(2);
  }
  syncDisplayCurrencyInputs();

  state.timeframe = "15sec";
  generateCandles(activeMarket());
  renderMarketStrip();
  renderWatchlist();
  renderChart();
  renderCandleCountdown();
  renderBalance();
  renderAccountMode();
  renderPositions();
  renderDemoDeposits();
  syncDisplayCurrencyButtons();
  setSentiment();
  const feedStatus = $("#chart-feed-status");
  if (feedStatus) {
    feedStatus.textContent = "LIVE FEED";
    feedStatus.classList.add("live");
  }
  scheduleChartRefresh(60);
  setTimeout(() => scheduleChartRefresh(0), 300);
  setTimeout(() => scheduleChartRefresh(0), 900);

  $$(".timeframe").forEach((button) => {
    button.addEventListener("click", () => {
      // Indexmarkets-style chart runs on a fixed 15s feed.
      state.timeframe = "15sec";
      $$(".timeframe").forEach((item) => item.classList.toggle("active", item.dataset.timeframe === "15sec"));
      generateCandles(activeMarket());
      renderChart();
      renderCandleCountdown();
    });
  });

  $$(".amount-presets button").forEach((button) => button.addEventListener("click", () => {
    if (button.dataset.amount === "max") {
      const affordable = maxAffordableAmount();
      if (affordable < MIN_POSITION) {
        toast(`Your balance is ${money(availableBalance())}. A ${money(MIN_POSITION)} position is the minimum.`, true);
        return;
      }
      amountInput.value = usdToDisplayAmount(affordable).toFixed(2);
    } else {
      amountInput.value = usdToDisplayAmount(Number(button.dataset.amount)).toFixed(2);
    }
    updateOrderEstimate();
  }));
  amountInput.addEventListener("input", updateOrderEstimate);
  $("#buy-trade").addEventListener("click", () => placeTrade("buy"));
  $("#sell-trade").addEventListener("click", () => placeTrade("sell"));
  $("#favorite-button").addEventListener("click", () => toggleWatch(activeMarket().id));
  $("#market-select").addEventListener("change", (event) => selectMarket(event.target.value));
  $("#watchlist-toggle").addEventListener("click", () => {
    const watchlist = $("#watchlist");
    const open = watchlist.hidden;
    watchlist.hidden = !open;
    $("#watchlist-toggle").setAttribute("aria-expanded", String(open));
  });
  $("#add-watch").addEventListener("click", () => toggleWatch(activeMarket().id));
  $("#view-all-positions").addEventListener("click", () => {
    state.showingHistory = !state.showingHistory;
    renderPositions();
  });
  $$(".account-tab").forEach((button) => button.addEventListener("click", () => selectAccountMode(button.dataset.accountMode)));
  $("#open-funds").addEventListener("click", () => openFundsModal());
  $("#balance-deposit").addEventListener("click", () => {
    if (state.accountMode === "demo") {
      resetDemoBalance();
    } else {
      openFundsModal();
    }
  });
  $("#balance-withdraw").addEventListener("click", () => openFundsModal("withdrawal"));
  $("#close-funds").addEventListener("click", closeFundsModal);
  $("#funds-action").addEventListener("change", updateFundsActionButton);
  document.querySelectorAll("[data-withdrawal-method]").forEach((button) => {
    button.addEventListener("click", () => setWithdrawalMethod(button.dataset.withdrawalMethod));
  });
  const fundsProvider = $("#funds-provider");
  if (fundsProvider) fundsProvider.addEventListener("change", updateFundsActionButton);
  $("#funds-modal").addEventListener("click", (event) => {
    if (event.target === $("#funds-modal")) closeFundsModal();
  });
  $("#funds-status-action").addEventListener("click", (event) => {
    const button = event.currentTarget;
    if (button.dataset.action === "stop") {
      stopMegapayStatusPolling();
      closeFundsModal();
      toast("Status checking stopped. The M-Pesa request remains active; reopen deposits to check again.");
      return;
    }
    closeFundsModal();
  });
  $("#confirm-funds").addEventListener("click", submitDemoFunds);

  $("#profile-button").addEventListener("click", toggleProfileDetails);
  const profileForm = $("#profile-form");
  if (profileForm) profileForm.addEventListener("submit", saveProfile);
  $$(".theme-option[data-theme-choice]").forEach((button) => {
    button.addEventListener("click", () => setTheme(button.dataset.themeChoice));
  });
  $$("[data-display-currency]").forEach((button) => {
    button.addEventListener("click", () => setDisplayCurrency(button.dataset.displayCurrency));
  });
  syncDisplayCurrencyButtons();
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeFundsModal();
      setNavigationMenuOpen(false);
      const notificationsMenu = $("#notifications-menu");
      const notificationsButton = $("#notifications-button");
      if (notificationsMenu) notificationsMenu.hidden = true;
      if (notificationsButton) notificationsButton.setAttribute("aria-expanded", "false");
    }
  });

  $$(".nav-link[data-view]").forEach((button) => button.addEventListener("click", () => selectView(button.dataset.view)));
  [$("#transfer-recipient-identifier"), $("#transfer-amount")].forEach((input) => {
    if (!input) return;
    input.addEventListener("input", () => {
      const errorBox = $("#internal-transfer-error");
      errorBox.hidden = true;
      errorBox.textContent = "";
    });
  });
  const internalTransferForm = $("#internal-transfer-form");
  if (internalTransferForm) {
    internalTransferForm.addEventListener("submit", submitInternalTransfer);
  }
  $("#menu-toggle").addEventListener("click", () => {
    setNavigationMenuOpen(!document.body.classList.contains("menu-open"));
  });
  $("#menu-backdrop").addEventListener("click", () => setNavigationMenuOpen(false));
  const notificationsButton = $("#notifications-button");
  const notificationsMenu = $("#notifications-menu");
  const toggleNotificationsMenu = (forceOpen) => {
    if (!notificationsMenu || !notificationsButton) return;
    const open = typeof forceOpen === "boolean" ? forceOpen : notificationsMenu.hidden;
    notificationsMenu.hidden = !open;
    notificationsButton.setAttribute("aria-expanded", String(open));
    if (open) {
      const menuBalance = $("#notifications-mpesa-balance");
      if (menuBalance) menuBalance.textContent = money(state.realTestBalance);
    }
  };
  const refreshMpesaBalanceFromMenu = async (buttonEl) => {
    const btn = buttonEl || $("#refresh-mpesa-balance");
    if (!supabaseClient || !state.userId) { toast("Sign in to refresh M-Pesa balance.", true); return; }
    if (btn) { btn.disabled = true; btn.textContent = "Refreshing..."; }
    try {
      state.realTestBalance = await loadRealTestBalance();
      renderBalance();
      toast("M-Pesa balance refreshed.");
    } catch (error) {
      toast(`Could not refresh M-Pesa balance: ${getErrorMessage(error, "Request failed.")}`, true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Refresh M-Pesa balance"; }
    }
  };

  if (notificationsButton) {
    notificationsButton.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleNotificationsMenu();
    });
  }
  $("#refresh-mpesa-balance")?.addEventListener("click", () => refreshMpesaBalanceFromMenu());
  $("#open-messages-app")?.addEventListener("click", () => {
    if (!state.userId) { toast("Sign in to open the Messages app.", true); return; }
    window.location.href = "messages.html";
  });
  document.addEventListener("click", (event) => {
    if (notificationsMenu && !notificationsMenu.hidden) {
      const wrap = notificationsButton ? notificationsButton.closest(".notification-wrap") : null;
      if (!wrap || !wrap.contains(event.target)) toggleNotificationsMenu(false);
    }
  });

  $("#help-button").addEventListener("click", () => toast("Demo trades use demo prices and do not reach an exchange."));
  const chartMenuButton = $("#chart-menu");
  if (chartMenuButton) {
    chartMenuButton.title = "Candlestick chart";
    chartMenuButton.setAttribute("aria-label", "Candlestick chart");
    chartMenuButton.addEventListener("click", () => {
      drawChart();
      toast("Chart display: candlesticks.");
    });
  }

  $$("[data-chart-control]").forEach((button) => {
    button.addEventListener("click", () => {
      switch (button.dataset.chartControl) {
        case "time-in":
          zoomChartTime(0.8);
          break;
        case "time-out":
          zoomChartTime(1.25);
          break;
        case "price-in":
          zoomChartPrice(1.25);
          break;
        case "price-out":
          zoomChartPrice(0.8);
          break;
        case "reset":
          resetChartViewport();
          break;
      }
    });
  });

  const aiScanButton = $("#ai-scan-button");
  const aiScannerPanel = $("#ai-scanner-panel");

  function toggleAiScanner(open) {
    if (!aiScannerPanel) return;

    const shouldOpen = typeof open === "boolean"
      ? open
      : aiScannerPanel.hidden;

    aiScannerPanel.hidden = !shouldOpen;

    if (aiScanButton) {
      aiScanButton.setAttribute("aria-expanded", String(shouldOpen));
    }
  }

  let aiButtonDragged = false;

  function setupAiMovable(element, handle, storageKey, onDragged) {
    if (!element || !handle) return;

    const applyPosition = (x, y) => {
      element.style.setProperty("position", "fixed", "important");
      element.style.setProperty("left", `${x}px`, "important");
      element.style.setProperty("top", `${y}px`, "important");
      element.style.setProperty("right", "auto", "important");
      element.style.setProperty("bottom", "auto", "important");
      element.style.setProperty("transform", "none", "important");
    };

    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        applyPosition(saved.x, saved.y);
      }
    } catch (error) {
      console.warn("Could not restore AI element position.", error);
    }

    handle.style.cursor = "grab";
    handle.style.touchAction = "none";
    handle.style.userSelect = "none";

    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;
    let moved = false;
    let dragging = false;
    let pointerId = null;

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (event.target.closest("input, select, textarea, a, [contenteditable='true']")) return;

      const rect = element.getBoundingClientRect();

      originX = rect.left;
      originY = rect.top;
      startX = event.clientX;
      startY = event.clientY;
      moved = false;
      dragging = true;
      pointerId = event.pointerId;

      applyPosition(originX, originY);
      handle.style.cursor = "grabbing";

      try {
        handle.setPointerCapture(pointerId);
      } catch (error) {}
    });

    handle.addEventListener("pointermove", (event) => {
      if (!dragging || event.pointerId !== pointerId) return;

      const dx = event.clientX - startX;
      const dy = event.clientY - startY;

      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      if (!moved) return;

      const rect = element.getBoundingClientRect();
      const maxX = Math.max(0, window.innerWidth - rect.width);
      const maxY = Math.max(0, window.innerHeight - rect.height);

      const x = Math.min(maxX, Math.max(0, originX + dx));
      const y = Math.min(maxY, Math.max(0, originY + dy));

      applyPosition(x, y);
    });

    const finishDrag = (event) => {
      if (!dragging || event.pointerId !== pointerId) return;

      dragging = false;
      pointerId = null;
      handle.style.cursor = "grab";

      if (moved) {
        const rect = element.getBoundingClientRect();

        try {
          localStorage.setItem(storageKey, JSON.stringify({
            x: rect.left,
            y: rect.top
          }));
        } catch (error) {
          console.warn("Could not save AI element position.", error);
        }

        if (onDragged) onDragged();
      }
    };

    handle.addEventListener("pointerup", finishDrag);
    handle.addEventListener("pointercancel", finishDrag);
  }

  const aiPanelHeader = aiScannerPanel?.querySelector(".ai-panel-header");

  setupAiMovable(
    aiScanButton,
    aiScanButton,
    "nexa-ai-button-position",
    () => { aiButtonDragged = true; }
  );

  setupAiMovable(
    aiScannerPanel,
    aiPanelHeader,
    "nexa-ai-panel-position"
  );

  if (aiScanButton) {
    aiScanButton.addEventListener("click", () => {
      if (aiButtonDragged) {
        aiButtonDragged = false;
        return;
      }
      toggleAiScanner();
    });
  }

  $("#ai-panel-close")?.addEventListener("click", () => toggleAiScanner(false));
  $("#ai-panel-dismiss")?.addEventListener("click", () => toggleAiScanner(false));

  $("#ai-scan-again")?.addEventListener("click", runAiMarketScan);

  const autoTradeToggle = $("#ai-auto-trade-toggle");
  const tradeModeTabs = $$("[data-trade-tab]");

  function setTradeMode(mode) {
    const showAuto = mode === "auto";

    tradeModeTabs.forEach((tab) => {
      const active = tab.dataset.tradeTab === mode;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });

    const manualPanel = $("#manual-trade-panel");
    const autoPanel = $("#auto-trade-tab-panel");

    if (manualPanel) manualPanel.hidden = showAuto;
    if (autoPanel) autoPanel.hidden = !showAuto;
    if (showAuto) renderAiAutoTradePositions();

    autoTradeToggle?.setAttribute("aria-expanded", String(showAuto));
  }

  tradeModeTabs.forEach((tab) => {
    tab.addEventListener("click", () => setTradeMode(tab.dataset.tradeTab));
  });

  autoTradeToggle?.addEventListener("click", () => {
    setTradeMode("auto");
    toggleAiScanner(false);
  });
  $("#ai-auto-trade-start")?.addEventListener("click", runAiAutoTrade);
  $("#ai-auto-trade-stop")?.addEventListener("click", stopAiAutoTrade);

  [$("#ai-auto-profit-target"), $("#ai-auto-stop-loss")].filter(Boolean).forEach((input) => {
    input.addEventListener("input", () => {
      if (aiAutoTradeSession?.active) return;
      const profit = Number($("#ai-auto-profit-target")?.value || 0);
      const loss = Number($("#ai-auto-stop-loss")?.value || 0);
      const rule = $("#ai-auto-trade-rule");
      if (rule) {
        rule.textContent = profit > 0 || loss > 0
          ? "Auto Trade continues until the configured session target is reached."
          : "No targets set: Auto Trade will stop after 6 completed trades.";
      }
    });
  });

  $$("[data-ai-tab]").forEach((tab) => {
    tab.addEventListener("click", () => {
      $$("[data-ai-tab]").forEach((item) => item.classList.remove("active"));
      tab.classList.add("active");

      const showPositions = tab.dataset.aiTab === "position";
      const content = $(".ai-panel-content");
      const positionView = $("#ai-position-view");

      content?.classList.toggle("ai-position-active", showPositions);

      if (positionView) positionView.hidden = !showPositions;
      if (showPositions) renderAiAutoTradePositions();
    });
  });
  $("#ai-position-close")?.addEventListener("click", () => {
    hideAiAutoTradePositionsOverlay();
  });
  $("#dismiss-trade-result").addEventListener("click", dismissTradeResult);
  $("#continue-trading-button").addEventListener("click", dismissTradeResult);

  window.addEventListener("resize", () => {
    try { resizeChartCanvas(); drawChart(); } catch (_) { }
    renderMarketStrip();
  });
}

function toggleWatch(id) {
  if (state.watchlist.includes(id)) {
    state.watchlist = state.watchlist.filter((item) => item !== id);
    toast(`${id} removed from your watchlist.`);
  } else {
    state.watchlist.push(id);
    toast(`${id} added to your watchlist.`);
  }
  renderWatchlist();
  renderChart();
}

function setAuthMode(mode) {
  const isSignUp = mode === "signup";
  const authTitle = $("#auth-title");
  const nameField = $("#auth-name-field");
  const phoneField = $("#auth-phone-field");
  const confirmField = $("#auth-confirm-field");
  const nameInput = $("#auth-name");
  const confirmInput = $("#auth-confirm");
  const passwordInput = $("#auth-password");
  const submitButton = $("#auth-submit");
  const authError = $("#auth-error");
  const authMessage = $("#auth-message");
  const authForm = $("#auth-form");

  if (authTitle) authTitle.innerHTML = isSignUp ? 'Create your NexaTrade account<span class="title-period">.</span>' : 'Welcome back<span class="title-period">.</span>';
  if (nameField) nameField.hidden = !isSignUp;
  if (phoneField) phoneField.hidden = !isSignUp;
  if (confirmField) confirmField.hidden = !isSignUp;
  if (nameInput) nameInput.required = isSignUp;
  if (confirmInput) confirmInput.required = isSignUp;
  if (passwordInput) passwordInput.autocomplete = isSignUp ? "new-password" : "current-password";
  if (submitButton) submitButton.innerHTML = `${isSignUp ? "Create account" : "Sign in"} <span>→</span>`;
  $$(".auth-tab").forEach((button) => button.classList.toggle("active", button.dataset.authMode === mode));
  if (authError) {
    authError.hidden = true;
    authError.textContent = "";
  }
  if (authMessage) {
    authMessage.hidden = true;
    authMessage.textContent = "";
  }
  if (authForm) authForm.dataset.mode = mode;
}

function showAuthError(message) {
  const authMessage = $("#auth-message");
  const authError = $("#auth-error");
  if (authMessage) {
    authMessage.hidden = true;
    authMessage.textContent = "";
  }
  if (authError) {
    authError.textContent = String(message || "Something went wrong.");
    authError.hidden = false;
  }
}

function showAuthMessage(message) {
  const authError = $("#auth-error");
  const authMessage = $("#auth-message");
  if (authError) {
    authError.hidden = true;
    authError.textContent = "";
  }
  if (authMessage) {
    authMessage.textContent = String(message || "");
    authMessage.hidden = false;
  }
}

let pendingOtpVerification = null;
let otpAutoFillTimers = [];
const OTP_MINIMUM_DISPLAY_MS = 2000;

function generateVerificationCode() {
  if (window.crypto && window.crypto.getRandomValues) {
    const values = new Uint32Array(1);
    window.crypto.getRandomValues(values);
    return String(100000 + (values[0] % 900000));
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

function clearOtpAutoFillTimers() {
  otpAutoFillTimers.forEach((timer) => window.clearTimeout(timer));
  otpAutoFillTimers = [];
}

function closeOtpModal(suppressOnClose = false) {
  clearOtpAutoFillTimers();
  const pending = pendingOtpVerification;
  pendingOtpVerification = null;
  const modal = $("#otp-modal");
  if (modal) modal.hidden = true;
  document.body.classList.remove("otp-open");
  if (!suppressOnClose && pending && typeof pending.onClose === "function") {
    pending.onClose();
  }
}

async function completeOtpVerification() {
  if (!pendingOtpVerification || pendingOtpVerification.verifying) return;
  const inputs = $$("#otp-inputs input");
  if (inputs.length !== 6 || inputs.some((input) => !input.value)) return;

  const status = $("#otp-status");
  const enteredCode = inputs.map((input) => input.value).join("");
  if (enteredCode !== pendingOtpVerification.code) {
    if (status) status.textContent = "The code does not match. Try again.";
    return;
  }

  pendingOtpVerification.verifying = true;
  const verification = pendingOtpVerification;
  if (status) status.textContent = "Code filled. Opening your account…";
  const remainingDisplayTime = Math.max(
    0,
    OTP_MINIMUM_DISPLAY_MS - (Date.now() - verification.openedAt)
  );
  if (remainingDisplayTime) {
    await new Promise((resolve) => window.setTimeout(resolve, remainingDisplayTime));
  }
  if (pendingOtpVerification !== verification) return;

  const { onVerified } = verification;
  closeOtpModal(true);
  if (typeof onVerified === "function") {
    try {
      await onVerified();
    } catch (error) {
      showAuthError(getErrorMessage(error, "Could not finish signing in."));
    }
  }
}

function openOtpModal(options) {
  const modal = $("#otp-modal");
  const codeDisplay = $("#otp-code-display");
  const inputs = $$("#otp-inputs input");
  const status = $("#otp-status");
  if (!modal || !codeDisplay || !inputs.length) return;

  clearOtpAutoFillTimers();
  pendingOtpVerification = { ...options, openedAt: Date.now(), verifying: false };
  const code = generateVerificationCode();
  pendingOtpVerification.code = code;

  codeDisplay.textContent = code;
  inputs.forEach((input) => {
    input.value = "";
  });
  if (status) status.textContent = "Filling code automatically…";
  modal.hidden = false;
  document.body.classList.add("otp-open");

  inputs.forEach((input, index) => {
    const timer = window.setTimeout(() => {
      input.value = code[index];
      input.classList.add("otp-filled");
      if (index < inputs.length - 1) {
        inputs[index + 1].focus();
      } else {
        input.blur();
        completeOtpVerification();
      }
    }, 250 * (index + 1));
    otpAutoFillTimers.push(timer);
  });
}

function initializeOtpModal() {
  const modal = $("#otp-modal");
  const inputs = $$("#otp-inputs input");
  if (!modal) return;

  modal.querySelectorAll("[data-otp-close]").forEach((element) => {
    element.addEventListener("click", () => closeOtpModal());
  });

  inputs.forEach((input, index) => {
    input.addEventListener("input", () => {
      input.value = input.value.replace(/\D/g, "").slice(-1);
      if (input.value && index < inputs.length - 1) {
        inputs[index + 1].focus();
      }
      if (inputs.every((field) => field.value)) completeOtpVerification();
    });

    input.addEventListener("keydown", (event) => {
      if (event.key === "Backspace" && !input.value && index > 0) {
        inputs[index - 1].focus();
      }
    });
  });

  const otpContainer = $("#otp-inputs");
  otpContainer?.addEventListener("paste", (event) => {
    const pasted = (event.clipboardData?.getData("text") || "").replace(/\D/g, "").slice(0, 6);
    if (!pasted) return;
    event.preventDefault();
    inputs.forEach((input, index) => {
      input.value = pasted[index] || "";
    });
    if (pasted.length === 6) completeOtpVerification();
  });
}

function startDashboard() {
  try {
    if (!state.initialized) {
      initialize();
      state.initialized = true;
    } else {
      renderMarketStrip();
      renderWatchlist();
      renderChart();
      renderCandleCountdown();
      renderBalance();
      renderPositions();
      renderDemoDeposits();
    }
  } catch (error) {
    console.error("Could not initialize dashboard UI:", error);
    toast(getErrorMessage(error, "Could not initialize the dashboard."), true);
  }
  if (!state.marketUpdateInterval) state.marketUpdateInterval = window.setInterval(updateMarkets, 3000);
  if (!state.candleTimerInterval) state.candleTimerInterval = window.setInterval(renderCandleCountdown, 1000);
  if (!state.liveTickInterval) state.liveTickInterval = window.setInterval(tickLiveChart, 800);
  try {
    updateMarkets();
  } catch (error) {
    console.error("Could not refresh markets:", error);
  }
  if (!state.sentimentInterval) state.sentimentInterval = window.setInterval(setSentiment, 9000);
}

function stopDashboard() {
  window.clearInterval(state.marketUpdateInterval);
  window.clearInterval(state.sentimentInterval);
  window.clearInterval(state.candleTimerInterval);
  window.clearInterval(state.liveTickInterval);
  state.marketUpdateInterval = null;
  state.sentimentInterval = null;
  state.candleTimerInterval = null;
  state.liveTickInterval = null;
}

function resetUserDemoState() {
  if (state.tradeResultTimeout) window.clearTimeout(state.tradeResultTimeout);
  stopMegapayStatusPolling();
  state.pendingMegapayDeposit = null;
  state.tradeResultTimeout = null;
  state.userId = null;
  state.balance = 76.85;
  state.realTestBalance = 0;
  state.realTestTransactions = [];
  state.realTestPositions = [];
  state.realTestHistory = [];
  state.accountMode = "demo";
  state.positions = [];
  state.history = [];
  state.demoDeposits = [];
  state.watchlist = ["XAU", "EURUSD", "BTCUSD"];
  state.showingHistory = false;
  state.activeMarket = "XAU";
  state.timeframe = "30sec";
  state.isSubmittingTrade = false;
  state.isSubmittingTransfer = false;
  state.tradeDisplay = null;
  const transferRecipientInput = $("#transfer-recipient-identifier");
  if (transferRecipientInput) {
    setPhoneInputValue(transferRecipientInput, "");
    transferRecipientInput.disabled = false;
  }
  const transferAmountInput = $("#transfer-amount");
  if (transferAmountInput) {
    transferAmountInput.value = "";
    transferAmountInput.disabled = false;
  }
  const transferSubmitButton = $("#submit-internal-transfer");
  if (transferSubmitButton) {
    transferSubmitButton.disabled = false;
    transferSubmitButton.innerHTML = "Send funds <span>→</span>";
  }
  const transferError = $("#internal-transfer-error");
  if (transferError) {
    transferError.hidden = true;
    transferError.textContent = "";
  }
  const profileDetails = $("#profile-details");
  const profileButton = $("#profile-button");
  if (profileDetails) profileDetails.hidden = true;
  if (profileButton) profileButton.setAttribute("aria-expanded", "false");
  generateCandles(activeMarket());
  $$(".timeframe").forEach((button) => button.classList.toggle("active", button.dataset.timeframe === state.timeframe));
  const tradeResult = $("#trade-result");
  if (tradeResult) tradeResult.hidden = true;
}

async function loadMyAccountProfile() {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient.rpc("nexatrade_get_my_account");
    if (error) throw error;
    state.userAccountType = String((data && data.account_type) || "standard").toLowerCase();
    state.isVip = !!(data && (data.is_vip === true || state.userAccountType === "vip"));
    if (data && data.phone && !state.userPhone) state.userPhone = String(data.phone);
  } catch (_) {
    state.userAccountType = state.userAccountType || "standard";
    state.isVip = !!state.isVip;
  }
}

async function enterDashboard(user) {
  try {
    if (state.userId !== user.id) resetUserDemoState();
    state.userId = user.id;
    const [demoBalance] = await Promise.all([loadDemoBalance(), loadDemoPositions(), loadDemoDeposits()]);
    state.balance = demoBalance;
  } catch (error) {
    const detail = getErrorMessage(error, "Supabase request failed.");
    showAuthError(`Could not load your demo account. Run supabase-demo-accounts.sql in the Supabase SQL Editor, then reload. Details: ${detail}`);
    return false;
  }

  state.userId = user.id;
  const email = user.email || "";
  const name = user.user_metadata && user.user_metadata.full_name
    ? user.user_metadata.full_name
    : email.split("@")[0] || "Trader";
  const rawPhone = user.phone || (user.user_metadata && user.user_metadata.phone) || "";
  state.userPhone = String(rawPhone || "").trim();
  state.userName = name;
  state.userEmail = email;
  $("#auth-password").value = "";
  $("#auth-confirm").value = "";
  const profileName = $("#profile-name");
  const profileEmail = $("#profile-email");
  const profilePhone = $("#profile-phone");
  if (profileName) profileName.value = name;
  if (profileEmail) profileEmail.value = email;
  if (profilePhone) setPhoneInputValue(profilePhone, state.userPhone);
  const avatar = $("#profile-avatar");
  if (avatar) avatar.textContent = name.charAt(0).toUpperCase();
  setProfileMessage("");
  await loadMyAccountProfile();
  renderAccountMode();
  document.body.classList.add("authenticated");
  const landingPage = document.getElementById("landing-page");
  if (landingPage) landingPage.style.display = "none";
  try {
    startDashboard();
  } catch (error) {
    console.error("Could not start dashboard after sign-in:", error);
  }
  resumePendingMegapayDeposit().catch((error) => {
    console.error("Could not resume pending M-Pesa deposit verification:", error);
    toast(`Could not resume pending M-Pesa payment verification: ${getErrorMessage(error, "request failed.")}`, true);
  });
  return true;
}

async function submitAuth(event) {
  event.preventDefault();
  $("#auth-error").hidden = true;
  $("#auth-message").hidden = true;

  if (!supabaseClient) {
    showAuthError(supabaseSetupError);
    return;
  }

  const mode = $("#auth-form").dataset.mode || "signin";
  const name = $("#auth-name").value.trim();
  const phone = getPhoneInputValue($("#auth-phone"));
  const email = $("#auth-email").value.trim().toLowerCase();
  const password = $("#auth-password").value;
  if (!$("#auth-email").checkValidity()) {
    showAuthError("Enter a valid email address.");
    $("#auth-email").focus();
    return;
  }
  if (password.length < 8) {
    showAuthError("Use a password with at least 8 characters.");
    $("#auth-password").focus();
    return;
  }
  if (mode === "signup") {
    if (!name) {
      showAuthError("Enter your name to create an account.");
      $("#auth-name").focus();
      return;
    }
    if (password !== $("#auth-confirm").value) {
      showAuthError("The passwords do not match.");
      $("#auth-confirm").focus();
      return;
    }
  }

  const submitButton = $("#auth-submit");
  submitButton.disabled = true;
  submitButton.textContent = mode === "signup" ? "Creating account…" : "Signing in…";
  try {
    const result = mode === "signup"
      ? await supabaseClient.auth.signUp({
        email,
        password,
        options: { data: { full_name: name, phone } },
      })
      : await supabaseClient.auth.signInWithPassword({ email, password });

    if (result.error) {
      const message = result.error.message;
      if (mode === "signin" && /invalid login credentials/i.test(message)) {
        showAuthError("The email or password doesn’t match a registered account. Check the details you used to sign up and try again.");
      } else if (mode === "signin" && /email not confirmed/i.test(message)) {
        showAuthError("Confirm your email using the link sent when you registered, then sign in.");
      } else {
        showAuthError(message);
      }
    } else if (result.data.session) {
      await supabaseClient.auth.signOut();
      openOtpModal({
        onVerified: async () => {
          const loginResult = await supabaseClient.auth.signInWithPassword({ email, password });
          if (loginResult.error) {
            showAuthError(loginResult.error.message);
            return;
          }
          if (loginResult.data.session) {
            await enterDashboard(loginResult.data.user);
          } else {
            showAuthError("Verification completed, but Supabase did not create an active session.");
          }
        },
        onClose: () => {
          supabaseClient.auth.signOut().catch(() => { });
        },
      });
    } else if (mode === "signup") {
      $("#auth-password").value = "";
      $("#auth-confirm").value = "";
      openOtpModal({
        onVerified: () => {
          setAuthMode("signin");
          showAuthMessage("Account created. Check your email to confirm it, then sign in.");
        },
      });
    } else {
      showAuthError("Sign-in completed without an active session. Check your Supabase auth settings and try again.");
    }
  } catch (error) {
    showAuthError(error instanceof Error ? error.message : "Could not reach Supabase. Check your connection and project settings.");
  } finally {
    submitButton.disabled = false;
    submitButton.innerHTML = `${mode === "signup" ? "Create account" : "Sign in"} <span>→</span>`;
  }
}


async function signOut() {
  if (state.isSubmittingTrade || state.isSubmittingTransfer) {
    toast("Wait for the current trade or transfer request to finish before signing out.");
    return;
  }

  if (!supabaseClient) {
    showAuthError(supabaseSetupError);
    return;
  }

  try {
    const { error } = await supabaseClient.auth.signOut();

    if (error) {
      toast(`Could not sign out: ${error.message}`, true);
      return;
    }

    stopDashboard();
    document.body.classList.remove("authenticated");
    resetUserDemoState();

    $("#auth-password").value = "";
    $("#auth-confirm").value = "";
    $("#auth-email").value = "";

    setAuthMode("signin");
    $("#auth-email").focus();

  } catch (error) {
    toast(
      `Could not sign out: ${error instanceof Error ? error.message : "Supabase request failed."}`,
      true
    );
  }
}


// Register NexaTrade service worker.
async function registerAppServiceWorker() {
  if (!("serviceWorker" in navigator)) return null;

  try {
    const registration = await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;
    return registration;
  } catch (error) {
    console.warn("Service worker registration failed:", error);
    return null;
  }
}


// Convert VAPID public key.
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);

  const base64 = (base64String + padding)
    .replace(/-/g, "+")
    .replace(/_/g, "/");

  const rawData = window.atob(base64);

  return Uint8Array.from(
    rawData,
    (char) => char.charCodeAt(0)
  );
}


// Enable phone push notifications.
async function enablePhonePushNotifications() {
  try {
    if (!("PushManager" in window) || !("Notification" in window)) {
      throw new Error("This browser does not support push notifications.");
    }

    const permission = await Notification.requestPermission();

    if (permission !== "granted") {
      throw new Error("Please allow notifications in your phone settings.");
    }

    if (!supabaseClient) {
      throw new Error("Supabase is not configured.");
    }

    const {
      data: { user },
      error: userError
    } = await supabaseClient.auth.getUser();

    if (userError || !user) {
      throw new Error("Please sign in to NexaTrade first.");
    }

    const registration = await registerAppServiceWorker();

    if (!registration) {
      throw new Error("Could not register the notification service worker.");
    }

    const publicKey =
      "9cdc7e56b96dba9ee73f7df6e47ab542628e1f1ee2c8ced94e5dd1c7f33562fb";

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey)
    });

    const subscriptionJSON = subscription.toJSON();

    const { error } = await supabaseClient
      .from("nexatrade_push_subscriptions")
      .upsert({
        user_id: user.id,
        endpoint: subscription.endpoint,
        subscription: subscriptionJSON
      }, {
        onConflict: "endpoint"
      });

    if (error) throw error;

    alert("Phone notifications have been enabled successfully!");

    return true;

  } catch (error) {
    console.error("Phone notification setup failed:", error);

    alert(
      error.message || "Could not enable phone notifications."
    );

    return false;
  }
}


// Initialize authentication and dashboard access.
// Handle NexaTrade PWA installation.
function initializeInstallPrompt() {
  const banner = document.getElementById("install-banner");
  const installButton = document.getElementById("install-app-button");

  if (!banner || !installButton) return;

  let deferredPrompt = null;

  // Hide the banner if NexaTrade is already installed.
  if (
    window.matchMedia("(display-mode: standalone)").matches ||
    navigator.standalone === true
  ) {
    banner.style.display = "none";
    return;
  }

  // Capture the browser's installation prompt.
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
  });

  // Start installation when the user clicks the button.
  installButton.addEventListener("click", async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();

      const choice = await deferredPrompt.userChoice;

      if (choice.outcome === "accepted") {
        banner.style.display = "none";
      }

      deferredPrompt = null;
      return;
    }

    alert(
      "To install NexaTrade, open your browser menu and select 'Install app' or 'Add to Home screen'."
    );
  });

  // Hide the banner after successful installation.
  window.addEventListener("appinstalled", () => {
    banner.style.display = "none";
    deferredPrompt = null;
  });
}
async function createMessagesPairingCode() {
  const button = document.getElementById("pair-messages-app");
  if (!button) return;

  button.disabled = true;
  const profileDetails = document.getElementById("profile-details");
  const profileButton = document.getElementById("profile-button");

  if (profileDetails) profileDetails.hidden = false;
  if (profileButton) profileButton.setAttribute("aria-expanded", "true");
  setProfileMessage("Generating your Messages pairing code...");

  const messageElement = document.getElementById("profile-message");
  if (messageElement) messageElement.hidden = false;

  try {
    if (!supabaseClient) {
      throw new Error("NexaTrade authentication is unavailable.");
    }

    const { data, error } = await supabaseClient.auth.getSession();

    if (error) throw error;
    if (!data.session) {
      throw new Error("Sign in to NexaTrade before pairing Messages.");
    }

    const config = window.NEXATRADE_SUPABASE_CONFIG;

    if (!config || !config.url || !config.publishableKey) {
      throw new Error("Supabase configuration is unavailable.");
    }

    const response = await fetch(
      `${config.url}/functions/v1/messages-pair`,
      {
        method: "POST",
        headers: {
          apikey: config.publishableKey,
          Authorization: `Bearer ${data.session.access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ action: "create" })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      throw new Error(result.error || "Could not generate pairing code.");
    }

    const expiry = new Date(result.expires_at).toLocaleTimeString();

    setProfileMessage(
      `Your Messages pairing code is: ${result.code}. Enter it in the standalone Messages app. It expires at ${expiry}.`,
      "success"
    );

  } catch (error) {
    console.error("Messages pairing error:", error);
    setProfileMessage(
      error.message || "Could not generate a pairing code.",
      "error"
    );
  } finally {
    button.disabled = false;
  }
}
async function initializeAuth() {
  registerAppServiceWorker();
  initializeInstallPrompt();
  const pairingButton = document.getElementById("pair-messages-app");
  if (pairingButton) {
    pairingButton.addEventListener("click", createMessagesPairingCode);
  }

  const notificationButton = document.getElementById(
    "enable-phone-notifications"
  );

  if (notificationButton) {
    notificationButton.addEventListener(
      "click",
      enablePhonePushNotifications
    );
  }

  try {
    initTheme();
    initializeOtpModal();
    initializePhonePrivacy();
    const authForm = $("#auth-form");

    if (authForm) {
      authForm.addEventListener("submit", submitAuth);
    }

    $$(".auth-tab").forEach((button) => {
      button.addEventListener("click", () => {
        setAuthMode(button.dataset.authMode);
      });
    });

    document.querySelectorAll(".auth-password-toggle").forEach((button) => {
      button.addEventListener("click", () => {
        const input = document.getElementById(button.dataset.target);
        if (!input) return;

        const isPassword = input.type === "password";
        input.type = isPassword ? "text" : "password";

        button.setAttribute(
          "aria-label",
          isPassword ? "Hide password" : "Show password"
        );

        button.innerHTML = isPassword
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 002.8 2.8"/><path d="M9.9 5.2A10.8 10.8 0 0112 5c6.5 0 10 7 10 7a16 16 0 01-3.1 3.9"/><path d="M6.2 6.2A16 16 0 002 12s3.5 7 10 7a10.8 10.8 0 005-.9"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
      });
    });

    const signOutButton = $("#sign-out");

    if (signOutButton) {
      signOutButton.addEventListener("click", signOut);
    }

    setAuthMode("signin");

    // Connect welcome page buttons to existing authentication.
    function openLandingAuth(mode) {
      const landingPage = document.getElementById("landing-page");
      const authGate = document.getElementById("auth-gate");

      if (landingPage) landingPage.style.display = "none";
      if (authGate) authGate.style.display = "";

      const authTab = document.querySelector(
        `.auth-tab[data-auth-mode="${mode}"]`
      );

      if (authTab) authTab.click();
    }

    ["landing-signup", "hero-signup"].forEach((id) => {
      document.getElementById(id)?.addEventListener("click", () => {
        openLandingAuth("signup");
      });
    });

    ["landing-signin", "hero-signin"].forEach((id) => {
      document.getElementById(id)?.addEventListener("click", () => {
        openLandingAuth("signin");
      });
    });

  } catch (error) {
    console.error("Could not initialize auth UI:", error);
  }

  if (!supabaseClient) {
    showAuthError(supabaseSetupError);
    return;
  }

  try {
    const { data, error } = await supabaseClient.auth.getSession();

    if (error) {
      showAuthError(`Could not restore your sign-in: ${error.message}`);
      return;
    }

    if (data.session) {
      await enterDashboard(data.session.user);
    }

  } catch (error) {
    showAuthError(
      `Could not restore your sign-in: ${error instanceof Error
        ? error.message
        : "Supabase request failed."
      }`
    );
  }
}


// Start authentication when the page is ready.
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeAuth);
} else {
  initializeAuth();
}

// ===== NEXATRADE FESTIVE PROMOTIONS =====
(() => {
  const button = document.getElementById("promotions-button");
  const overlay = document.getElementById("promotions-overlay");
  const closeButton = document.getElementById("close-promotions");
  const depositButton = document.getElementById("promotion-deposit");

  if (!button || !overlay || !closeButton || !depositButton) {
    console.warn("Promotions UI elements could not be found.");
    return;
  }

  const storageKey = "nexatrade_promotion_end_v1";
  let countdownInterval = null;

  function getPromotionEnd() {
    let end = Number(localStorage.getItem(storageKey));

    if (!Number.isFinite(end) || end <= 0) {
      end = Date.now() + 30 * 24 * 60 * 60 * 1000;
      localStorage.setItem(storageKey, String(end));
    }

    return end;
  }

  function updateCountdown() {
    const remaining = Math.max(0, getPromotionEnd() - Date.now());
    const totalSeconds = Math.floor(remaining / 1000);

    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    document.getElementById("promotion-days").textContent = String(days).padStart(2, "0");
    document.getElementById("promotion-hours").textContent = String(hours).padStart(2, "0");
    document.getElementById("promotion-minutes").textContent = String(minutes).padStart(2, "0");
    document.getElementById("promotion-seconds").textContent = String(seconds).padStart(2, "0");

    if (remaining <= 0 && countdownInterval) {
      window.clearInterval(countdownInterval);
      countdownInterval = null;
    }
  }

  function openPromotions() {
    if (typeof setNavigationMenuOpen === "function") {
      setNavigationMenuOpen(false);
    }

    getPromotionEnd();
    updateCountdown();

    if (countdownInterval) window.clearInterval(countdownInterval);
    countdownInterval = window.setInterval(updateCountdown, 1000);

    overlay.hidden = false;
    closeButton.focus();
  }

  function closePromotions() {
    overlay.hidden = true;
    if (countdownInterval) {
      window.clearInterval(countdownInterval);
      countdownInterval = null;
    }
    button.focus();
  }

  button.addEventListener("click", openPromotions);
  closeButton.addEventListener("click", closePromotions);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closePromotions();
  });

  depositButton.addEventListener("click", async () => {
    closePromotions();

    if (typeof selectAccountMode === "function") {
      await selectAccountMode("real");
    }

    if (typeof openFundsModal === "function") {
      openFundsModal("deposit");
    } else {
      console.error("The existing deposit modal function is unavailable.");
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !overlay.hidden) {
      closePromotions();
    }
  });
})();
