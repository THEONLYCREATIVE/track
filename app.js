/* ================================================================
   Sales Tracker Pro — Application Logic (app.js)
   Requires: db.js loaded first
   ================================================================ */

/* ── Constants ─────────────────────────────────────────────────── */
const DAYS      = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const DAY_SHORT = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const MONTHS    = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const SHIFT_META = [
  { id: 'morning',   label: 'Morning',   icon: '\u2600\uFE0F', color: 'morning' },
  { id: 'afternoon', label: 'Afternoon', icon: '\uD83C\uDF06', color: 'afternoon' },
  { id: 'night',     label: 'Night',     icon: '\uD83C\uDF19', color: 'night' }
];
const BADGE_DEFS = [
  { id: 'century',  label: '\uD83D\uDCAF Century',      desc: '100% target hit',         check: s => s.bestPct    >= 100 },
  { id: 'streak3',  label: '\uD83D\uDD25 Hat-Trick',    desc: '3-day streak',            check: s => s.streak     >=   3 },
  { id: 'streak7',  label: '\u26A1 Week Warrior',       desc: '7-day streak',            check: s => s.streak     >=   7 },
  { id: 'no7hero',  label: '\uD83D\uDC9C No7 Hero',     desc: 'No7 > 15% for a day',    check: s => s.bestNo7Pct >=  15 },
  { id: 'atvking',  label: '\uD83D\uDC51 ATV King',     desc: 'ATV > 200',              check: s => s.bestAtv    >= 200 },
  { id: 'perfect',  label: '\uD83C\uDF1F Perfect Day',  desc: 'All 3 KPIs on target',   check: s => s.hadPerfect       }
];
const DAY_TARGET_UI_ORDER = [1,2,3,4,5,6,0];
const RAMADAN_2026 = {
  '2026-02-18': { day: 1,  fajr: '5:34 AM', imsak: '5:24 AM' },
  '2026-02-19': { day: 2,  fajr: '5:33 AM', imsak: '5:23 AM' },
  '2026-02-20': { day: 3,  fajr: '5:32 AM', imsak: '5:22 AM' },
  '2026-02-21': { day: 4,  fajr: '5:31 AM', imsak: '5:21 AM' },
  '2026-02-22': { day: 5,  fajr: '5:31 AM', imsak: '5:21 AM' },
  '2026-02-23': { day: 6,  fajr: '5:30 AM', imsak: '5:20 AM' },
  '2026-02-24': { day: 7,  fajr: '5:29 AM', imsak: '5:19 AM' },
  '2026-02-25': { day: 8,  fajr: '5:28 AM', imsak: '5:18 AM' },
  '2026-02-26': { day: 9,  fajr: '5:27 AM', imsak: '5:17 AM' },
  '2026-02-27': { day: 10, fajr: '5:27 AM', imsak: '5:17 AM' }
};

/* ── App state ──────────────────────────────────────────────────── */
let state        = DB.loadState();
let trackerState = DB.loadTrackerState();
let selectedDate = DB.localDateKey(new Date());
let selectedSlot = 0;
let selectedShift = 'morning';
let activeTrackerTab = 'products';
let scannerStream = null;
let deferredPrompt = null;
let clockInterval = null;
let secretTapCount = 0;
let secretTapTimer = null;

/* ================================================================
   OCR ENGINE — improved multi-pass parser
   ================================================================ */
const OCR = (() => {
  // ── Tesseract loader ──────────────────────────────────────────
  let _worker = null;
  let _workerReady = false;
  let _workerLoading = false;
  const _workerQueue = [];

  async function getWorker() {
    if (_workerReady) return _worker;

    if (_workerLoading) {
      return new Promise((resolve, reject) => _workerQueue.push({ resolve, reject }));
    }

    _workerLoading = true;
    try {
      if (typeof Tesseract === 'undefined') {
        throw new Error('Tesseract.js not loaded — include CDN script in index.html');
      }
      _worker = await Tesseract.createWorker('eng', 1, {
        logger: m => {
          if (m.status === 'recognizing text') {
            const pct = Math.round(m.progress * 100);
            window.dispatchEvent(new CustomEvent('ocrProgress', { detail: pct }));
          }
        }
      });

      // Tune Tesseract for receipt/report text
      await _worker.setParameters({
        tessedit_char_whitelist: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz.,:%/-_ ',
        tessedit_pageseg_mode:   Tesseract.PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1'
      });

      _workerReady = true;
      _workerQueue.forEach(q => q.resolve(_worker));
      _workerQueue.length = 0;
      return _worker;
    } catch (err) {
      _workerLoading = false;
      _workerQueue.forEach(q => q.reject(err));
      _workerQueue.length = 0;
      throw err;
    }
  }

  // ── Image pre-processing ─────────────────────────────────────
  function preprocessImage(imgElement) {
    const canvas = document.createElement('canvas');
    const ctx    = canvas.getContext('2d');

    // Scale up small images for better OCR
    const MAX_DIM = 2400;
    let w = imgElement.naturalWidth  || imgElement.width;
    let h = imgElement.naturalHeight || imgElement.height;
    if (w === 0 || h === 0) { w = imgElement.width; h = imgElement.height; }

    const scale = Math.min(MAX_DIM / Math.max(w, h), 3);
    canvas.width  = Math.round(w * scale);
    canvas.height = Math.round(h * scale);

    // White background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Draw scaled
    ctx.drawImage(imgElement, 0, 0, canvas.width, canvas.height);

    // Greyscale + contrast boost + sharpening via convolution
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;

    // 1) Convert to greyscale with contrast boost
    for (let i = 0; i < data.length; i += 4) {
      const grey = 0.299 * data[i] + 0.587 * data[i+1] + 0.114 * data[i+2];
      // contrast stretch: bring mid-greys to extremes
      const boosted = Math.min(255, Math.max(0, ((grey - 128) * 1.6) + 128));
      data[i] = data[i+1] = data[i+2] = boosted;
    }
    ctx.putImageData(imageData, 0, 0);

    // 2) Simple unsharp mask via shadow + composite
    ctx.globalAlpha = 0.35;
    ctx.filter = 'blur(1.5px) contrast(2) brightness(1.1)';
    ctx.drawImage(canvas, 0, 0);
    ctx.filter = 'none';
    ctx.globalAlpha = 1.0;

    return canvas;
  }

  // ── Number cleaning ──────────────────────────────────────────
  function cleanNumber(raw) {
    if (!raw) return null;
    // Remove currency codes, spaces, then parse
    let s = raw
      .replace(/AED|KWD|USD|SAR/gi, '')
      .replace(/[,\s]/g, '')
      .replace(/O/g, '0')   // OCR confuses O with 0
      .replace(/l|I/g, '1') // OCR confuses l/I with 1
      .replace(/[^0-9.]/g, '');

    // Handle multiple decimal points (take first)
    const parts = s.split('.');
    if (parts.length > 2) s = parts[0] + '.' + parts.slice(1).join('');

    const n = parseFloat(s);
    return Number.isFinite(n) ? n : null;
  }

  function cleanPct(raw) {
    if (!raw) return null;
    const s = raw.replace(/[^0-9.]/g, '');
    const n = parseFloat(s);
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
  }

  // ── Field extraction patterns ────────────────────────────────
  // Each pattern: { label, regex[], type: 'number'|'pct'|'integer', field }
  const FIELD_PATTERNS = [
    {
      field: 'sale', label: 'Sales', type: 'number',
      patterns: [
        /(?:total\s*sales?|net\s*sales?|sales?\s*(?:value|amount)?)\s*[:\-]?\s*([\d,.\s]+)/i,
        /(?:^|\n)\s*sales?\s+([\d,.\s]{3,})/im,
        /(?:AED|KWD|USD)\s*([\d,.\s]+)/i,
        /\b(\d{3,6}(?:\.\d{1,2})?)\b(?=\s*(?:AED|KWD|USD|\n|$))/i
      ]
    },
    {
      field: 'no7', label: 'No7 Sales', type: 'number',
      patterns: [
        /no\.?\s*7\s*(?:sales?|value|amount)?\s*[:\-]?\s*([\d,.\s]+)/i,
        /no7\s*[:\-]?\s*([\d,.\s]+)/i,
        /7\s+(?:sales?|brand)\s*[:\-]?\s*([\d,.\s]+)/i
      ]
    },
    {
      field: 'trn', label: 'Transactions', type: 'integer',
      patterns: [
        /(?:transactions?|trns?|tran\.?)\s*[:\-]?\s*(\d+)/i,
        /(?:no\.?\s*of\s*)?(?:transactions?|bills?)\s*[:\-]?\s*(\d+)/i,
        /\btrn\b\s*[:\-]?\s*(\d+)/i
      ]
    },
    {
      field: 'footfall', label: 'Footfall', type: 'integer',
      patterns: [
        /(?:footfall|foot\s*fall|visitors?|traffic|customers?)\s*[:\-]?\s*(\d+)/i,
        /\bff\b\s*[:\-]?\s*(\d+)/i
      ]
    },
    {
      field: 'no7pct', label: 'No7 %', type: 'pct',
      patterns: [
        /no\.?\s*7\s*%\s*[:\-]?\s*([\d.]+)\s*%?/i,
        /no7\s*contribution\s*[:\-]?\s*([\d.]+)\s*%?/i,
        /no7\s*penetration\s*[:\-]?\s*([\d.]+)\s*%?/i
      ]
    },
    {
      field: 'conv', label: 'Conversion %', type: 'pct',
      patterns: [
        /conv(?:ersion)?\s*%?\s*[:\-]?\s*([\d.]+)\s*%?/i,
        /conversion\s*rate\s*[:\-]?\s*([\d.]+)\s*%?/i
      ]
    },
    {
      field: 'atv', label: 'ATV', type: 'number',
      patterns: [
        /(?:atv|avg\.?\s*trans(?:action)?\s*value|average\s*basket)\s*[:\-]?\s*([\d,.\s]+)/i,
        /basket\s*(?:size|value)\s*[:\-]?\s*([\d,.\s]+)/i
      ]
    },
    {
      field: 'aura', label: 'Aura Score', type: 'number',
      patterns: [
        /aura\s*(?:score)?\s*[:\-]?\s*([\d.]+)/i
      ]
    },
    {
      field: 'auraLink', label: 'Aura Link %', type: 'pct',
      patterns: [
        /aura\s*link(?:age)?\s*%?\s*[:\-]?\s*([\d.]+)\s*%?/i
      ]
    },
    {
      field: 'ipt', label: 'IPT', type: 'number',
      patterns: [
        /\bipt\b\s*[:\-]?\s*([\d.]+)/i,
        /items?\s*per\s*trans(?:action)?\s*[:\-]?\s*([\d.]+)/i
      ]
    },
    {
      field: 'csat', label: 'CSAT', type: 'number',
      patterns: [
        /\bcsat\b\s*[:\-]?\s*([\d.]+)/i,
        /(?:customer\s*satisfaction|satisfaction\s*score)\s*[:\-]?\s*([\d.]+)/i
      ]
    }
  ];

  // ── Main parse function ──────────────────────────────────────
  function parseText(rawText) {
    const results = {};
    const confidences = {};
    const log = [];

    // Normalize text: collapse extra whitespace, fix OCR artifacts
    const text = rawText
      .replace(/\r\n/g, '\n')
      .replace(/\t/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/['']/g, "'")
      .replace(/[""]/g, '"')
      .trim();

    log.push({ level: 'ok', msg: 'Text received, ' + text.split('\n').length + ' lines' });

    // ── Pass 1: structured pattern matching ──────────────────
    FIELD_PATTERNS.forEach(fp => {
      for (const pattern of fp.patterns) {
        const match = text.match(pattern);
        if (!match) continue;

        const rawVal = match[1];
        let value = null;

        if (fp.type === 'number')  value = cleanNumber(rawVal);
        if (fp.type === 'integer') value = cleanNumber(rawVal) !== null ? Math.round(cleanNumber(rawVal)) : null;
        if (fp.type === 'pct')     value = cleanPct(rawVal);

        if (value !== null && !(fp.field in results)) {
          results[fp.field] = value;
          confidences[fp.field] = 0.85;
          log.push({ level: 'ok', msg: fp.label + ': ' + value + ' (pattern match)' });
          break;
        }
      }
    });

    // ── Pass 2: line-by-line key:value scan ──────────────────
    const lines = text.split('\n');
    lines.forEach(line => {
      // Try to extract "Label: Value" or "Label Value" pairs
      const kvMatch = line.match(/^([a-zA-Z\s\/\-\.]{2,30})[:\-]\s*([\d,.\s%]+)/);
      if (!kvMatch) return;

      const key   = kvMatch[1].trim().toLowerCase();
      const value = kvMatch[2].trim();

      FIELD_PATTERNS.forEach(fp => {
        if (fp.field in results) return; // already found
        const keyWords = [fp.field.toLowerCase(), fp.label.toLowerCase()];
        const matches  = keyWords.some(kw => key.includes(kw) || kw.includes(key));
        if (!matches) return;

        let parsed = null;
        if (fp.type === 'number')  parsed = cleanNumber(value);
        if (fp.type === 'integer') parsed = cleanNumber(value) !== null ? Math.round(cleanNumber(value)) : null;
        if (fp.type === 'pct')     parsed = cleanPct(value);

        if (parsed !== null) {
          results[fp.field] = parsed;
          confidences[fp.field] = 0.70;
          log.push({ level: 'ok', msg: fp.label + ': ' + parsed + ' (line scan)' });
        }
      });
    });

    // ── Pass 3: derive missing fields ────────────────────────
    if (results.sale && results.no7 && !results.no7pct) {
      results.no7pct = (results.no7 / results.sale) * 100;
      confidences.no7pct = 0.95;
      log.push({ level: 'ok', msg: 'No7% derived: ' + results.no7pct.toFixed(1) + '%' });
    }
    if (results.sale && results.trn && !results.atv) {
      results.atv = results.sale / results.trn;
      confidences.atv = 0.95;
      log.push({ level: 'ok', msg: 'ATV derived: ' + results.atv.toFixed(2) });
    }
    if (results.trn && results.footfall && !results.conv) {
      results.conv = (results.trn / results.footfall) * 100;
      confidences.conv = 0.95;
      log.push({ level: 'ok', msg: 'Conv% derived: ' + results.conv.toFixed(1) + '%' });
    }

    // ── Pass 4: sanity checks ────────────────────────────────
    if (results.no7 && results.sale && results.no7 > results.sale) {
      log.push({ level: 'warn', msg: 'No7 (' + results.no7 + ') > Sale (' + results.sale + ') — check source' });
      confidences.no7 = Math.max(0, (confidences.no7 || 0.5) - 0.3);
    }
    if (results.trn && results.footfall && results.trn > results.footfall) {
      log.push({ level: 'warn', msg: 'TRN (' + results.trn + ') > Footfall (' + results.footfall + ') — check source' });
    }
    if (results.no7pct && results.no7pct > 100) {
      log.push({ level: 'warn', msg: 'No7% (' + results.no7pct + ') > 100% — likely misread' });
      delete results.no7pct;
    }

    const found = Object.keys(results).length;
    if (found === 0) {
      log.push({ level: 'fail', msg: 'No fields extracted — try a clearer image or manual entry' });
    } else {
      log.push({ level: 'ok', msg: found + ' field(s) extracted successfully' });
    }

    return { results, confidences, log, rawText: text };
  }

  // ── Main OCR entry point ─────────────────────────────────────
  async function recognizeImage(imgElement) {
    const canvas = preprocessImage(imgElement);
    const worker = await getWorker();

    const { data } = await worker.recognize(canvas);
    const raw = data.text || '';

    return parseText(raw);
  }

  // ── Parse pasted / typed text directly ──────────────────────
  function recognizeText(text) {
    return parseText(text);
  }

  return { recognizeImage, recognizeText, preprocessImage, parseText };
})();

/* ================================================================
   FORMATTING HELPERS
   ================================================================ */
function fmtNumber(n) {
  if (!Number.isFinite(n) || n === 0) return '0';
  if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1).replace('.0', '') + 'K';
  return Math.round(n).toString();
}
function fmtMoney(n, full) {
  const cur = state.settings.currency || 'AED';
  const v   = Number.isFinite(n) ? n : 0;
  const shown = full ? Math.round(v).toLocaleString() : fmtNumber(v);
  return cur + ' ' + shown;
}
function getIsoWeek(date) {
  const tmp = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  return Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
}
function getWeekStart(date) {
  const copy = new Date(date);
  const jsDay = copy.getDay();
  copy.setDate(copy.getDate() + (jsDay === 0 ? -6 : 1 - jsDay));
  copy.setHours(0, 0, 0, 0);
  return copy;
}

/* ================================================================
   TOAST
   ================================================================ */
function showToast(msg, danger) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast' + (danger ? ' danger' : '') + ' show';
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2400);
}

/* ================================================================
   SCREEN NAVIGATION
   ================================================================ */
function showScreen(name) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(n => n.classList.remove('active'));
  const sc = document.getElementById('screen-' + name);
  if (sc) sc.classList.add('active');
  const nb = document.getElementById('nav-' + name);
  if (nb) nb.classList.add('active');

  if (name === 'history') refreshHistory();
  if (name === 'weekly')  refreshWeekly();
  if (name === 'kpi')     refreshKpiScreen();
  if (name === 'staff')   renderStaffScreen();
  if (name === 'tracker') { renderTrackerProducts(); updateTrackerDateLabel(); }
  if (name === 'ocr')     renderOcrScreen();
  if (name === 'settings') loadSettingsUI();
}

/* ================================================================
   DASHBOARD
   ================================================================ */
function refreshTopbar() {
  const now = new Date();
  document.getElementById('todayStr').textContent =
    DAYS[now.getDay()] + ', ' + now.getDate() + ' ' + MONTHS[now.getMonth()] + ' ' + now.getFullYear();
  document.getElementById('storeBadge').textContent =
    state.settings.storeName || DB.DEFAULT_SETTINGS.storeName;
}

function refreshRamadan() {
  const todayInfo = RAMADAN_2026[selectedDate];
  const todayEl   = document.getElementById('todayRamadan');
  if (todayInfo) {
    todayEl.classList.remove('hidden');
    document.getElementById('todayRamadanDay').textContent  = 'Ramadan Day ' + todayInfo.day + ' \uD83C\uDF19';
    document.getElementById('todayRamadanTime').textContent = 'Fajr: ' + todayInfo.fajr + ' | Imsak: ' + todayInfo.imsak;
  } else {
    todayEl.classList.add('hidden');
  }
  const dashInfo = RAMADAN_2026[DB.localDateKey(new Date())] || todayInfo;
  const dashEl   = document.getElementById('dashRamadan');
  if (dashInfo) {
    dashEl.classList.remove('hidden');
    document.getElementById('dashRamadanDay').textContent  = 'Ramadan Day ' + dashInfo.day + ' \uD83C\uDF19';
    document.getElementById('dashRamadanTime').textContent = 'Fajr: ' + dashInfo.fajr + ' | Imsak: ' + dashInfo.imsak;
  } else {
    dashEl.classList.add('hidden');
  }
}

function setDelta(id, value, target, suffix) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!Number.isFinite(value) || value === 0) {
    el.className = 'delta neutral'; el.textContent = 'No data'; return;
  }
  const diff = value - target;
  el.className = 'delta ' + (diff >= 0 ? 'up' : 'down');
  el.textContent = (diff >= 0 ? '\u25B2 +' : '\u25BC ') + Math.abs(diff).toFixed(1) + (suffix || '') + ' vs target';
}

function refreshDashboard() {
  const todayKey = DB.localDateKey(new Date());
  const useDate  = state.sales[todayKey] ? todayKey : selectedDate;
  const date     = DB.fromDateKey(useDate);
  const totals   = DB.getDayTotals(state, useDate);
  const target   = DB.getDayTarget(state, date.getDay());
  const pct      = target > 0 ? (totals.sale / target) * 100 : 0;

  document.getElementById('dashStore').textContent    = state.settings.storeName || 'BOO_STORE';
  document.getElementById('dashStoreSub').textContent = useDate === todayKey ? 'Today overview' : 'Selected-day';
  document.getElementById('dashDate').textContent     = DAY_SHORT[date.getDay()] + ' ' + date.getDate() + ' ' + MONTHS[date.getMonth()];
  document.getElementById('weekTag').textContent      = 'Week ' + getIsoWeek(date) + ', ' + date.getFullYear();

  document.getElementById('dashSales').textContent = fmtMoney(totals.sale, true);
  document.getElementById('dashPct').textContent   = totals.sale > 0 ? Math.round(pct) + '%' : '\u2014%';
  document.getElementById('dashPct').style.color   = pct >= 100 ? '#00E5AF' : pct >= 80 ? '#FFD166' : '#FF8D8D';
  document.getElementById('dashFill').style.width  = Math.min(pct, 100) + '%';
  document.getElementById('dashTarget').textContent    = 'Target: ' + fmtMoney(target, true);
  document.getElementById('dashTargetGap').textContent = totals.sale >= target
    ? '\uD83C\uDFAF Target met!'
    : 'Gap: ' + fmtMoney(Math.max(target - totals.sale, 0), true);

  document.getElementById('dashAura').textContent    = Number.isFinite(totals.auraLink) ? totals.auraLink.toFixed(1) + '%' : '\u2014';
  setDelta('dashAuraDelta', totals.auraLink, 12, '%');
  document.getElementById('dashNo7Pct').textContent  = totals.no7pct > 0 ? totals.no7pct.toFixed(1) + '%' : '\u2014';
  setDelta('dashNo7PctDelta', totals.no7pct, DB.num(state.settings.no7PctTarget, 12), '%');
  document.getElementById('dashAtv').textContent     = totals.atv > 0 ? fmtMoney(totals.atv) : '\u2014';
  setDelta('dashAtvDelta', totals.atv, DB.num(state.settings.atvTarget, 120));
  document.getElementById('dashNo7Sales').textContent = totals.no7 > 0 ? fmtMoney(totals.no7) : '\u2014';
  if (totals.no7 > 0) {
    const ach = state.settings.no7DailyTarget > 0 ? (totals.no7 / state.settings.no7DailyTarget) * 100 : 0;
    const el = document.getElementById('dashNo7SalesDelta');
    el.className = 'delta ' + (ach >= 100 ? 'up' : ach >= 80 ? 'neutral' : 'down');
    el.textContent = Math.round(ach) + '% of target';
  } else {
    document.getElementById('dashNo7SalesDelta').className = 'delta neutral';
    document.getElementById('dashNo7SalesDelta').textContent = 'No data';
  }
  document.getElementById('dashTrn').textContent = totals.trn > 0 ? totals.trn : '\u2014';
  const trnEl = document.getElementById('dashTrnDelta');
  trnEl.className = totals.trn > 0 ? 'delta up' : 'delta neutral';
  trnEl.textContent = totals.trn > 0 ? totals.trn + ' today' : 'No data';

  renderStreakAndBadges();
}

/* ── Streak & Badges ─────────────────────────────────────────── */
function computeStreakStats() {
  const today = new Date();
  let streak = 0, bestPct = 0, bestNo7Pct = 0, bestAtv = 0, hadPerfect = false;

  for (let i = 0; i < 60; i++) {
    const d = new Date(today); d.setDate(today.getDate() - i);
    const dk = DB.localDateKey(d);
    const totals = DB.getDayTotals(state, dk);
    const target = DB.getDayTarget(state, d.getDay());
    if (totals.sale <= 0) { if (i === 0) continue; break; }
    const pct = target > 0 ? (totals.sale / target) * 100 : 0;
    if (pct < 100) break;
    streak++;
  }

  Object.keys(state.sales).forEach(dk => {
    const totals = DB.getDayTotals(state, dk);
    const d = DB.fromDateKey(dk);
    const target = DB.getDayTarget(state, d.getDay());
    const pct = target > 0 ? (totals.sale / target) * 100 : 0;
    if (pct > bestPct) bestPct = pct;
    if (totals.no7pct > bestNo7Pct) bestNo7Pct = totals.no7pct;
    if (totals.atv    > bestAtv)    bestAtv    = totals.atv;
    if (pct >= 100 && totals.no7pct >= state.settings.no7PctTarget && totals.atv >= state.settings.atvTarget) {
      hadPerfect = true;
    }
  });

  return { streak, bestPct, bestNo7Pct, bestAtv, hadPerfect };
}

function renderStreakAndBadges() {
  const stats = computeStreakStats();
  const wrap  = document.getElementById('streakBannerWrap');

  if (stats.streak >= 1) {
    wrap.innerHTML =
      '<div class="streak-banner">' +
      '<div class="streak-fire">\uD83D\uDD25</div>' +
      '<div style="flex:1">' +
      '<div style="display:flex;align-items:baseline;gap:8px;">' +
      '<div class="streak-count">' + stats.streak + '</div>' +
      '<div><div class="streak-label">Day Streak</div>' +
      '<div class="streak-sub">Keep hitting 100% to extend it</div></div>' +
      '</div></div></div>';
  } else {
    wrap.innerHTML = '';
  }

  const badgeRow = document.getElementById('badgeRow');
  badgeRow.innerHTML = '';
  BADGE_DEFS.forEach(b => {
    const earned = b.check(stats);
    const el = document.createElement('div');
    el.className = 'badge ' + (earned ? 'gold' : 'locked');
    el.title     = b.desc;
    el.textContent = b.label;
    badgeRow.appendChild(el);
  });
}

/* ================================================================
   TODAY / SLOT SCREEN
   ================================================================ */
function buildDateChips() {
  const wrap = document.getElementById('dateChips');
  wrap.innerHTML = '';
  const base = DB.fromDateKey(DB.localDateKey(new Date()));
  for (let i = 6; i >= 0; i--) {
    const d = new Date(base); d.setDate(base.getDate() - i);
    const key = DB.localDateKey(d);
    const chip = document.createElement('button');
    chip.className = 'date-chip' + (key === selectedDate ? ' active' : '');
    chip.innerHTML =
      '<div class="dn">' + DAY_SHORT[d.getDay()] + '</div>' +
      '<div class="dd">' + d.getDate() + '</div>' +
      '<div class="dm">' + MONTHS[d.getMonth()] + '</div>';
    chip.onclick = () => {
      selectedDate = key;
      buildDateChips(); loadSlotForm(); loadExtraKPIs(); refreshAll();
    };
    wrap.appendChild(chip);
  }
}

function renderSlotTabs() {
  const wrap = document.getElementById('slotTabs');
  wrap.innerHTML = '';
  DB.SLOT_META.forEach((slot, index) => {
    const btn = document.createElement('button');
    btn.className = 'slot-tab' + (selectedSlot === index ? ' active' : '');
    btn.innerHTML = '<span class="ico">' + slot.icon + '</span>' + slot.label;
    btn.onclick = () => { selectedSlot = index; renderSlotTabs(); loadSlotForm(); };
    wrap.appendChild(btn);
  });
}

function renderSlotSummary() {
  const wrap = document.getElementById('slotSummary');
  wrap.innerHTML = '';
  const day = DB.ensureDay(state, selectedDate);
  day.slots.forEach((slot, i) => {
    const div = document.createElement('div');
    div.className = 'slot-card';
    div.innerHTML =
      '<div class="ss-label">' + DB.SLOT_META[i].icon + ' ' + DB.SLOT_META[i].label + '</div>' +
      '<div class="ss-val">'   + (slot.sale ? fmtMoney(slot.sale) : '\u2014') + '</div>' +
      '<div class="ss-sub">No7: ' + (slot.no7 ? fmtNumber(slot.no7) : '\u2014') + '</div>';
    wrap.appendChild(div);
  });
}

function renderSlotForm() {
  const wrap = document.getElementById('slotInputs');
  wrap.innerHTML =
    '<div class="input-card"><label>\uD83D\uDCB0 Sales</label><input id="inp_sale" type="number" inputmode="decimal" placeholder="0.00" /></div>' +
    '<div class="input-card"><label>\uD83D\uDFE3 No7 Sales</label><input id="inp_no7" type="number" inputmode="decimal" placeholder="0.00" /></div>' +
    '<div class="input-card"><label>\uD83D\uDD22 Transactions</label><input id="inp_trn" type="number" inputmode="numeric" placeholder="0" /><div class="calc" id="calcAtv">ATV: \u2014</div></div>' +
    '<div class="input-card"><label>\uD83D\uDC65 Footfall</label><input id="inp_footfall" type="number" inputmode="numeric" placeholder="0" /><div class="calc" id="calcConv">Conv: \u2014</div></div>' +
    '<div class="input-card"><label>\uD83D\uDCF1 No7 %</label><input id="inp_no7pct" type="number" inputmode="decimal" placeholder="0.0" step="0.1" /><div class="calc" id="calcNo7">Auto-calc</div></div>' +
    '<div class="input-card"><label>\uD83D\uDCC8 Conversion %</label><input id="inp_conv" type="number" inputmode="decimal" placeholder="0.0" step="0.1" /><div class="calc">Leave blank to auto</div></div>' +
    '<div class="input-card wide"><label>\uD83D\uDCDD Slot Notes</label><textarea id="inp_notes" placeholder="Shift notes, promos, issues..."></textarea></div>';

  ['inp_sale','inp_no7','inp_trn','inp_footfall','inp_no7pct','inp_conv'].forEach(id => {
    const el = wrap.querySelector('#' + id);
    if (el) el.addEventListener('input', updateSlotCalcs);
  });
}

function setVal(id, value) {
  const el = document.getElementById(id);
  if (el) el.value = (value === null || value === undefined) ? '' : value;
}

function loadSlotForm() {
  const day  = DB.ensureDay(state, selectedDate);
  const slot = day.slots[selectedSlot] || {};
  setVal('inp_sale', slot.sale); setVal('inp_no7', slot.no7);
  setVal('inp_trn', slot.trn);  setVal('inp_footfall', slot.footfall);
  setVal('inp_no7pct', slot.no7pct); setVal('inp_conv', slot.conv);
  const notesEl = document.getElementById('inp_notes');
  if (notesEl) notesEl.value = slot.notes || '';
  updateSlotCalcs();
}

function updateSlotCalcs() {
  const sale     = DB.nullableNum(document.getElementById('inp_sale')?.value)     || 0;
  const no7      = DB.nullableNum(document.getElementById('inp_no7')?.value)      || 0;
  const trn      = DB.nullableNum(document.getElementById('inp_trn')?.value)      || 0;
  const footfall = DB.nullableNum(document.getElementById('inp_footfall')?.value) || 0;
  const atv    = trn      > 0 ? sale / trn             : 0;
  const conv   = footfall > 0 ? (trn / footfall) * 100  : 0;
  const no7pct = sale     > 0 ? (no7 / sale) * 100      : 0;

  const calcAtv  = document.getElementById('calcAtv');
  const calcConv = document.getElementById('calcConv');
  const calcNo7  = document.getElementById('calcNo7');
  if (calcAtv)  calcAtv.textContent  = atv   > 0 ? 'ATV: '   + fmtMoney(atv)           : 'ATV: \u2014';
  if (calcConv) calcConv.textContent = conv  > 0 ? 'Conv: '  + conv.toFixed(1)  + '%'  : 'Conv: \u2014';
  if (calcNo7)  calcNo7.textContent  = no7pct > 0 ? 'No7: '  + no7pct.toFixed(1) + '%' : 'Auto-calc';

  const no7El  = document.getElementById('inp_no7pct');
  const convEl = document.getElementById('inp_conv');
  if (sale > 0 && no7 > 0 && no7El  && no7El.value  === '') no7El.value  = no7pct.toFixed(1);
  if (footfall > 0 && trn > 0 && convEl && convEl.value === '') convEl.value = conv.toFixed(1);
}

function saveSlot() {
  const day = DB.ensureDay(state, selectedDate);
  const sale     = DB.nullableNum(document.getElementById('inp_sale')?.value);
  const no7      = DB.nullableNum(document.getElementById('inp_no7')?.value);
  const trn      = DB.nullableNum(document.getElementById('inp_trn')?.value);
  const footfall = DB.nullableNum(document.getElementById('inp_footfall')?.value);
  let no7pct     = DB.nullableNum(document.getElementById('inp_no7pct')?.value);
  let conv       = DB.nullableNum(document.getElementById('inp_conv')?.value);
  const notes    = (document.getElementById('inp_notes')?.value || '').trim();

  if ((no7 || 0) > (sale || 0) && (sale || 0) > 0) { showToast('No7 cannot exceed total sales', true); return; }
  if ((trn || 0) > (footfall || 0) && (footfall || 0) > 0) { showToast('TRN cannot exceed footfall', true); return; }
  if (sale && no7 && !no7pct) no7pct = (no7 / sale) * 100;
  if (trn  && footfall && !conv) conv = (trn / footfall) * 100;

  day.slots[selectedSlot] = { sale, no7, trn, footfall, no7pct, conv, notes };
  day.updatedAt = Date.now();
  DB.saveState(state);
  refreshAll();
  showToast('Slot saved \u2713');
}

function refreshTargetBar() {
  const date   = DB.fromDateKey(selectedDate);
  const totals = DB.getDayTotals(state, selectedDate);
  const target = DB.getDayTarget(state, date.getDay());
  const pct    = target > 0 ? (totals.sale / target) * 100 : 0;
  const cls    = pct >= 100 ? 'good' : pct >= 80 ? 'warn' : 'bad';

  const subEl = document.getElementById('targetSub');
  const pctEl = document.getElementById('targetPct');
  const fillEl = document.getElementById('targetFill');
  if (subEl)  subEl.textContent  = DAYS[date.getDay()] + ' \u00B7 All slots combined';
  if (pctEl)  { pctEl.textContent = totals.sale > 0 ? pct.toFixed(1) + '%' : '\u2014%'; pctEl.className = 'target-pct ' + cls; }
  if (fillEl) { fillEl.className = 'target-fill ' + cls; fillEl.style.width = Math.min(pct, 100) + '%'; }
  setVal('targetActual', null); // avoid reuse
  const actEl  = document.getElementById('targetActual');
  const goalEl = document.getElementById('targetGoal');
  if (actEl)  actEl.textContent  = fmtMoney(totals.sale, true);
  if (goalEl) goalEl.textContent = 'Target: ' + fmtMoney(target, true);
}

/* ================================================================
   KPI SCREEN
   ================================================================ */
function renderKpiInputs() {
  const wrap = document.getElementById('kpiInputs');
  if (!wrap) return;
  wrap.innerHTML =
    '<div class="input-card"><label>\u2B50 Aura Score</label><input id="kpi_aura" type="number" step="0.1" inputmode="decimal" placeholder="4.5"></div>' +
    '<div class="input-card"><label>\uD83D\uDD17 Aura Link %</label><input id="kpi_auraLink" type="number" step="0.1" inputmode="decimal" placeholder="75"></div>' +
    '<div class="input-card"><label>\uD83D\uDED2 IPT</label><input id="kpi_ipt" type="number" step="0.1" inputmode="decimal" placeholder="1.8"></div>' +
    '<div class="input-card"><label>\uD83D\uDCCA CSAT</label><input id="kpi_csat" type="number" step="0.1" inputmode="decimal" placeholder="4.2"></div>' +
    '<div class="input-card wide"><label>\uD83D\uDCDD KPI Notes</label><textarea id="kpi_notes" placeholder="Any unusual KPI performance..."></textarea></div>';
}

function loadExtraKPIs() {
  const day = DB.ensureDay(state, selectedDate);
  setVal('kpi_aura',     day.kpis.aura);
  setVal('kpi_auraLink', day.kpis.auraLink);
  setVal('kpi_ipt',      day.kpis.ipt);
  setVal('kpi_csat',     day.kpis.csat);
  const notesEl = document.getElementById('kpi_notes');
  if (notesEl) notesEl.value = day.kpis.notes || '';
}

function saveExtraKPIs() {
  const day = DB.ensureDay(state, selectedDate);
  day.kpis = {
    aura:     DB.nullableNum(document.getElementById('kpi_aura')?.value),
    auraLink: DB.nullableNum(document.getElementById('kpi_auraLink')?.value),
    ipt:      DB.nullableNum(document.getElementById('kpi_ipt')?.value),
    csat:     DB.nullableNum(document.getElementById('kpi_csat')?.value),
    notes:    (document.getElementById('kpi_notes')?.value || '').trim()
  };
  day.updatedAt = Date.now();
  DB.saveState(state); refreshAll(); showToast('KPIs saved \u2713');
}

function refreshKpiScreen() {
  const wrap   = document.getElementById('kpiCards');
  if (!wrap) return;
  const totals = DB.getDayTotals(state, selectedDate);
  const cards  = [
    { label: 'Total Sales',   value: totals.sale > 0 ? fmtMoney(totals.sale, true) : '\u2014', sub: '' },
    { label: 'No7 Sales',     value: totals.no7  > 0 ? fmtMoney(totals.no7, true)  : '\u2014', sub: totals.no7pct > 0 ? totals.no7pct.toFixed(1) + '% of sales' : '' },
    { label: 'Transactions',  value: totals.trn  > 0 ? totals.trn : '\u2014', sub: '' },
    { label: 'ATV',           value: totals.atv  > 0 ? fmtMoney(totals.atv) : '\u2014', sub: 'Target: ' + fmtMoney(DB.num(state.settings.atvTarget, 120)) },
    { label: 'Footfall',      value: totals.footfall > 0 ? totals.footfall : '\u2014', sub: '' },
    { label: 'Conversion',    value: totals.conv > 0 ? totals.conv.toFixed(1) + '%' : '\u2014', sub: 'Target: ' + DB.num(state.settings.convTarget, 47) + '%' },
    { label: 'Aura',          value: Number.isFinite(totals.aura) ? totals.aura.toFixed(2) : '\u2014', sub: '' },
    { label: 'Aura Link',     value: Number.isFinite(totals.auraLink) ? totals.auraLink.toFixed(1) + '%' : '\u2014', sub: '' },
    { label: 'IPT',           value: Number.isFinite(totals.ipt) ? totals.ipt.toFixed(2) : '\u2014', sub: '' },
    { label: 'CSAT',          value: Number.isFinite(totals.csat) ? totals.csat.toFixed(2) : '\u2014', sub: '' }
  ];
  wrap.innerHTML = '';
  for (let i = 0; i < cards.length; i += 2) {
    const row = document.createElement('div');
    row.className = 'grid-2';
    cards.slice(i, i + 2).forEach(c => {
      const card = document.createElement('div');
      card.className = 'card soft';
      card.innerHTML =
        '<div class="small" style="text-transform:uppercase;font-weight:800;letter-spacing:1px;">' + c.label + '</div>' +
        '<div style="margin-top:6px;font-size:22px;font-weight:800;font-family:\'DM Mono\',monospace;">' + c.value + '</div>' +
        (c.sub ? '<div class="small" style="margin-top:4px;">' + c.sub + '</div>' : '');
      row.appendChild(card);
    });
    wrap.appendChild(row);
  }
}

/* ================================================================
   WEEKLY SCREEN
   ================================================================ */
function refreshWeekly() {
  const today     = new Date();
  const weekStart = getWeekStart(today);
  let sales = 0, no7 = 0, trn = 0, targetSum = 0, auraTotal = 0, auraCount = 0;
  const table = document.getElementById('weeklyTable');
  if (!table) return;

  table.innerHTML =
    '<div class="table-row header"><div>Day</div><div>Sales</div><div>Target</div>' +
    '<div class="t-right">%Ach</div><div class="t-right">No7</div><div class="t-right">ATV</div></div>';

  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart); d.setDate(weekStart.getDate() + i);
    if (d > today) break;
    const key    = DB.localDateKey(d);
    const totals = DB.getDayTotals(state, key);
    const target = DB.getDayTarget(state, d.getDay());
    const pct    = target > 0 ? (totals.sale / target) * 100 : 0;
    sales += totals.sale; no7 += totals.no7; trn += totals.trn; targetSum += target;
    if (Number.isFinite(totals.aura)) { auraTotal += totals.aura; auraCount++; }

    const row = document.createElement('div');
    row.className = 'table-row' + (key === DB.localDateKey(today) ? ' today' : '');
    row.innerHTML =
      '<div class="day-col">' + DAY_SHORT[d.getDay()] + '<span>' + d.getDate() + ' ' + MONTHS[d.getMonth()] + '</span></div>' +
      '<div>' + (totals.sale > 0 ? fmtNumber(totals.sale) : '\u2014') + '</div>' +
      '<div>' + fmtNumber(target) + '</div>' +
      '<div class="t-right ' + (pct >= 100 ? 'good' : pct >= 80 ? 'warn' : totals.sale > 0 ? 'bad' : '') + '">' +
        (totals.sale > 0 ? pct.toFixed(0) + '%' : '\u2014') + '</div>' +
      '<div class="t-right">' + (totals.no7 > 0 ? fmtNumber(totals.no7) : '\u2014') + '</div>' +
      '<div class="t-right">' + (totals.atv > 0 ? Math.round(totals.atv) : '\u2014') + '</div>';
    table.appendChild(row);
  }

  const weekPct  = targetSum > 0 ? (sales / targetSum) * 100 : 0;
  const totalRow = document.createElement('div');
  totalRow.className = 'table-row total';
  totalRow.innerHTML =
    '<div class="day-col">TOTAL<span>This week</span></div>' +
    '<div>' + fmtNumber(sales) + '</div>' +
    '<div>' + fmtNumber(targetSum) + '</div>' +
    '<div class="t-right ' + (weekPct >= 100 ? 'good' : weekPct >= 80 ? 'warn' : sales > 0 ? 'bad' : '') + '">' +
      (sales > 0 ? weekPct.toFixed(0) + '%' : '\u2014') + '</div>' +
    '<div class="t-right">' + (no7 > 0 ? fmtNumber(no7) : '\u2014') + '</div>' +
    '<div class="t-right">' + (trn > 0 ? Math.round(sales / trn) : '\u2014') + '</div>';
  table.appendChild(totalRow);

  const setSafe = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setSafe('wkSales',    fmtMoney(sales));
  setSafe('wkSalesPct', (weekPct > 0 ? weekPct.toFixed(1) : 0) + '% of target');
  setSafe('wkNo7',      fmtMoney(no7));
  setSafe('wkNo7Pct',   (sales > 0 ? ((no7 / sales) * 100).toFixed(1) : 0) + '% of sales');
  setSafe('wkAtv',      trn > 0 ? fmtMoney(sales / trn) : '\u2014');
  setSafe('wkTrn',      trn ? trn.toString() : '\u2014');
  setSafe('wkAura',     auraCount ? (auraTotal / auraCount).toFixed(2) : '\u2014');
}

/* ================================================================
   STAFF / SHIFT SCREEN
   ================================================================ */
function selectShift(shiftId) {
  selectedShift = shiftId;
  SHIFT_META.forEach(s => {
    const t = document.getElementById('shiftTab-' + s.id);
    if (t) t.className = 'shift-tab' + (s.id === shiftId ? ' active' : '');
  });
  renderStaffScreen();
}

function renderStaffScreen() {
  const dk   = selectedDate;
  const day  = DB.ensureDay(state, dk);
  const meta = SHIFT_META.find(s => s.id === selectedShift);
  const d    = DB.fromDateKey(dk);
  const slotEl = document.getElementById('shiftDateLabel');
  if (slotEl) slotEl.textContent = DAYS[d.getDay()] + ' \u00B7 ' + meta.label + ' Shift';

  const slotMap  = { morning: [1], afternoon: [2], night: [0] };
  const mapped   = slotMap[selectedShift] || [];
  let shiftSale = 0, shiftNo7 = 0, shiftTrn = 0;
  mapped.forEach(i => { const s = day.slots[i]; shiftSale += s.sale||0; shiftNo7 += s.no7||0; shiftTrn += s.trn||0; });

  const grid = document.getElementById('shiftSummaryGrid');
  if (grid) {
    grid.innerHTML = '';
    [
      { l: 'Sales', v: shiftSale > 0 ? fmtMoney(shiftSale) : '\u2014' },
      { l: 'No7',   v: shiftNo7  > 0 ? fmtMoney(shiftNo7)  : '\u2014' },
      { l: 'TRN',   v: shiftTrn  > 0 ? shiftTrn : '\u2014' }
    ].forEach(item => {
      const el = document.createElement('div');
      el.className = 'shift-stat';
      el.innerHTML = '<div class="ss-l">' + item.l + '</div><div class="ss-v">' + item.v + '</div>';
      grid.appendChild(el);
    });
  }

  const shift = (day.shifts && day.shifts[selectedShift]) ? day.shifts[selectedShift] : DB.newShift();
  const area  = document.getElementById('staffInputArea');
  if (area) {
    area.innerHTML =
      '<div style="padding:0 18px;">' +
      '<div class="staff-card">' +
      '<div class="staff-header">' +
      '<div class="staff-name">' + meta.icon + ' ' + meta.label + ' Shift KPIs</div>' +
      '<div class="staff-shift-badge ' + meta.color + '">' + meta.label.toUpperCase() + '</div>' +
      '</div>' +
      '<div class="staff-kpi-input">' +
      '<div class="si-wrap"><label>\uD83D\uDCB0 Shift Sales</label><input id="sh_sale" type="number" inputmode="decimal" value="' + (shift.sale != null ? shift.sale : '') + '" placeholder="0" /></div>' +
      '<div class="si-wrap"><label>\uD83D\uDFE3 No7</label><input id="sh_no7" type="number" inputmode="decimal" value="' + (shift.no7 != null ? shift.no7 : '') + '" placeholder="0" /></div>' +
      '<div class="si-wrap"><label>\uD83D\uDD22 TRN</label><input id="sh_trn" type="number" inputmode="numeric" value="' + (shift.trn != null ? shift.trn : '') + '" placeholder="0" /></div>' +
      '<div class="si-wrap"><label>\uD83D\uDC65 Footfall</label><input id="sh_footfall" type="number" inputmode="numeric" value="' + (shift.footfall != null ? shift.footfall : '') + '" placeholder="0" /></div>' +
      '</div>' +
      '<div style="margin-top:12px;"><label style="font-size:10px;font-weight:800;color:var(--dim);letter-spacing:1px;text-transform:uppercase;display:block;margin-bottom:6px;">\uD83D\uDCDD Shift Notes</label>' +
      '<textarea id="sh_notes" style="width:100%;background:var(--bg3);border:1px solid var(--line);border-radius:10px;padding:10px 12px;color:var(--text);font-size:13px;resize:none;min-height:60px;">' + (shift.notes || '') + '</textarea>' +
      '</div></div></div>';
  }

  renderLeaderboard();
}

function saveShiftKPIs() {
  const day = DB.ensureDay(state, selectedDate);
  if (!day.shifts) day.shifts = { morning: DB.newShift(), afternoon: DB.newShift(), night: DB.newShift() };
  day.shifts[selectedShift] = {
    sale:     DB.nullableNum(document.getElementById('sh_sale')?.value),
    no7:      DB.nullableNum(document.getElementById('sh_no7')?.value),
    trn:      DB.nullableNum(document.getElementById('sh_trn')?.value),
    footfall: DB.nullableNum(document.getElementById('sh_footfall')?.value),
    notes:    (document.getElementById('sh_notes')?.value || '').trim()
  };
  day.updatedAt = Date.now();
  DB.saveState(state); renderStaffScreen(); showToast('Shift saved \u2713');
}

function renderLeaderboard() {
  const wrap      = document.getElementById('staffLeaderboard');
  if (!wrap) return;
  const today     = new Date();
  const weekStart = getWeekStart(today);
  const totals    = { morning: { sale:0, no7:0, trn:0 }, afternoon: { sale:0, no7:0, trn:0 }, night: { sale:0, no7:0, trn:0 } };

  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart); d.setDate(weekStart.getDate() + i);
    if (d > today) break;
    const day = DB.ensureDay(state, DB.localDateKey(d));
    if (day.shifts) {
      SHIFT_META.forEach(s => {
        const sh = day.shifts[s.id];
        if (sh) { totals[s.id].sale += sh.sale||0; totals[s.id].no7 += sh.no7||0; totals[s.id].trn += sh.trn||0; }
      });
    }
  }

  const medals = ['\uD83E\uDD47','\uD83E\uDD48','\uD83E\uDD49'];
  const sorted = SHIFT_META.map(s => Object.assign({}, s, totals[s.id])).sort((a, b) => b.sale - a.sale);

  wrap.innerHTML = sorted.map((s, i) => {
    const kpiBlock = s.sale > 0
      ? '<div class="staff-kpi-grid">' +
        '<div class="staff-kpi"><div class="sk-label">Sales</div><div class="sk-val">' + fmtNumber(s.sale) + '</div></div>' +
        '<div class="staff-kpi"><div class="sk-label">No7</div><div class="sk-val" style="color:var(--purple)">' + (s.no7 > 0 ? fmtNumber(s.no7) : '\u2014') + '</div></div>' +
        '<div class="staff-kpi"><div class="sk-label">TRN</div><div class="sk-val" style="color:var(--green)">' + (s.trn || '\u2014') + '</div></div>' +
        '</div>'
      : '<div style="font-size:12px;color:var(--dim);padding-top:4px;">No data this week</div>';
    return '<div class="staff-card" style="margin-bottom:10px;">' +
      '<div class="staff-header">' +
      '<div class="staff-name">' + medals[i] + ' ' + s.icon + ' ' + s.label + ' Shift</div>' +
      '<div class="staff-shift-badge ' + s.color + '">' + (s.sale > 0 ? fmtMoney(s.sale) : 'No data') + '</div>' +
      '</div>' + kpiBlock + '</div>';
  }).join('');
}

/* ================================================================
   OCR SCREEN — improved
   ================================================================ */
let ocrResults    = {};
let ocrLog        = [];
let ocrConfidence = {};

function renderOcrScreen() {
  // Screen is static HTML from index.html; just reset state
  ocrResults = {}; ocrLog = []; ocrConfidence = {};
  renderOcrFields({}); renderOcrLog([]);
}

function handleOcrDrop(e) {
  e.preventDefault();
  const zone = document.getElementById('ocrDropZone');
  if (zone) zone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0] || e.target?.files?.[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showToast('Please drop an image file', true); return; }
  loadOcrImage(file);
}

function loadOcrImage(file) {
  const reader = new FileReader();
  reader.onload = e => {
    const img = new Image();
    img.onload = () => {
      const preview = document.getElementById('ocrPreview');
      if (preview) { preview.src = e.target.result; preview.classList.remove('hidden'); }
      runOcr(img);
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function runOcr(imgElement) {
  const statusEl = document.getElementById('ocrStatus');
  const btnEl    = document.getElementById('ocrRunBtn');
  if (statusEl) statusEl.textContent = 'Processing image...';
  if (btnEl)    btnEl.disabled = true;

  try {
    const result = await OCR.recognizeImage(imgElement);
    ocrResults    = result.results;
    ocrLog        = result.log;
    ocrConfidence = result.confidences;
    renderOcrFields(ocrResults, ocrConfidence);
    renderOcrLog(ocrLog);
    if (statusEl) statusEl.textContent = Object.keys(ocrResults).length + ' fields extracted';
    showToast('\uD83D\uDCF7 OCR complete \u2013 ' + Object.keys(ocrResults).length + ' fields found');
  } catch (err) {
    console.error('[OCR]', err);
    if (statusEl) statusEl.textContent = 'OCR failed: ' + err.message;
    showToast('OCR failed \u2013 ' + err.message, true);
    renderOcrLog([{ level: 'fail', msg: err.message }]);
  }

  if (btnEl) btnEl.disabled = false;
}

function runTextOcr() {
  const text = document.getElementById('ocrTextInput')?.value || '';
  if (!text.trim()) { showToast('Paste some text first', true); return; }
  const result = OCR.recognizeText(text);
  ocrResults    = result.results;
  ocrLog        = result.log;
  ocrConfidence = result.confidences;
  renderOcrFields(ocrResults, ocrConfidence);
  renderOcrLog(ocrLog);
  showToast('\uD83D\uDCDD Parsed \u2013 ' + Object.keys(ocrResults).length + ' fields found');
}

function renderOcrFields(results, confs) {
  const wrap = document.getElementById('ocrResultGrid');
  if (!wrap) return;

  const FIELD_LABELS = {
    sale: '\uD83D\uDCB0 Sales', no7: '\uD83D\uDFE3 No7 Sales', trn: '\uD83D\uDD22 Transactions',
    footfall: '\uD83D\uDC65 Footfall', no7pct: '\uD83D\uDCF1 No7 %', conv: '\uD83D\uDCC8 Conversion %',
    atv: 'ATV', aura: '\u2B50 Aura Score', auraLink: '\uD83D\uDD17 Aura Link %',
    ipt: '\uD83D\uDED2 IPT', csat: '\uD83D\uDCCA CSAT'
  };

  wrap.innerHTML = '';
  Object.keys(FIELD_LABELS).forEach(field => {
    const value = results[field];
    const conf  = confs ? (confs[field] || 0) : 0;
    const confPct = Math.round(conf * 100);
    const confClass = confPct >= 80 ? 'high' : confPct >= 50 ? 'medium' : 'low';

    const div = document.createElement('div');
    div.className = 'ocr-field' + (field === 'note' ? ' wide' : '');
    div.innerHTML =
      '<label>' + FIELD_LABELS[field] + '</label>' +
      '<input class="ocr-field-value" data-field="' + field + '" type="number" ' +
        'value="' + (value != null ? (typeof value === 'number' ? parseFloat(value.toFixed(2)) : value) : '') + '" ' +
        'placeholder="\u2014" />' +
      (value != null
        ? '<div class="ocr-confidence">' +
          '<div class="ocr-conf-bar"><div class="ocr-conf-fill ' + confClass + '" style="width:' + confPct + '%"></div></div>' +
          '<div class="ocr-conf-label">' + confPct + '%</div></div>'
        : '');
    wrap.appendChild(div);
  });
}

function renderOcrLog(log) {
  const wrap = document.getElementById('ocrLog');
  if (!wrap) return;
  if (!log || !log.length) { wrap.innerHTML = ''; return; }
  wrap.innerHTML = log.map(entry =>
    '<div class="ocr-log-entry ' + entry.level + '">' + entry.msg + '</div>'
  ).join('');
}

function applyOcrToSlot() {
  // Read edited field values from OCR result inputs
  const fields = document.querySelectorAll('.ocr-field-value');
  const extracted = {};
  fields.forEach(input => {
    const field = input.dataset.field;
    const val   = DB.nullableNum(input.value);
    if (val !== null) extracted[field] = val;
  });

  if (!Object.keys(extracted).length) { showToast('No data to apply', true); return; }

  const day = DB.ensureDay(state, selectedDate);
  const slot = day.slots[selectedSlot];

  // Apply slot-level fields
  ['sale','no7','trn','footfall','no7pct','conv'].forEach(f => {
    if (extracted[f] != null) slot[f] = extracted[f];
  });

  // Apply KPI-level fields
  ['aura','auraLink','ipt','csat'].forEach(f => {
    if (extracted[f] != null) day.kpis[f] = extracted[f];
  });

  day.updatedAt = Date.now();
  DB.saveState(state);
  loadSlotForm(); loadExtraKPIs(); refreshAll();
  showToast('\u2705 OCR data applied to ' + DB.SLOT_META[selectedSlot].label);
}

/* ================================================================
   PRIVATE TRACKER
   ================================================================ */
function getProducts() {
  const raw = (state.settings.products || DB.DEFAULT_SETTINGS.products).trim();
  return raw.split('\n').map(line => {
    const parts = line.split('|');
    return { name: (parts[0]||'').trim(), price: DB.num(parts[1], 0), icon: (parts[2]||'\uD83D\uDCE6').trim() };
  }).filter(p => p.name && p.price > 0);
}

function updateTrackerDateLabel() {
  const el = document.getElementById('trackerDateLabel');
  if (el) el.textContent = 'Session \u00B7 ' + DB.localDateKey(new Date());
}

function renderTrackerProducts() {
  const grid = document.getElementById('productGrid');
  if (!grid) return;
  const products = getProducts();
  grid.innerHTML = '';
  products.forEach(prod => {
    const count = trackerState.session.filter(e => e.name === prod.name).length;
    const btn = document.createElement('button');
    btn.className = 'prod-btn';
    btn.innerHTML =
      '<div class="pb-icon">' + prod.icon + '</div>' +
      '<div class="pb-name">' + prod.name + '</div>' +
      '<div class="pb-price">' + fmtMoney(prod.price) + '</div>' +
      (count > 0 ? '<div class="pb-count">' + count + '</div>' : '');
    btn.onclick = () => addTrackerEntry({ name: prod.name, price: prod.price, category: 'product', icon: prod.icon });
    grid.appendChild(btn);
  });
  updateTrackerTotals();
}

function addTrackerEntry(data) {
  const entry = {
    id: Date.now(),
    name: data.name, price: data.price, category: data.category || 'other',
    icon: data.icon || '\uD83D\uDCE6', qty: data.qty || 1,
    note: data.note || '', timestamp: new Date().toISOString(),
    dateKey: DB.localDateKey(new Date())
  };
  trackerState.entries.push(entry);
  trackerState.session.push(entry);
  DB.saveTrackerState(trackerState);
  renderTrackerProducts(); renderTrackerEntries();
  showToast(entry.icon + ' ' + entry.name + ' logged');
}

function addInvoiceEntry() {
  const name     = (document.getElementById('invName')?.value || '').trim();
  const price    = DB.nullableNum(document.getElementById('invPrice')?.value);
  const qty      = DB.num(document.getElementById('invQty')?.value, 1);
  const category = document.getElementById('invCategory')?.value || 'other';
  const note     = (document.getElementById('invNote')?.value || '').trim();
  if (!name || !price) { showToast('Name and price required', true); return; }
  for (let i = 0; i < qty; i++) addTrackerEntry({ name, price, category, icon: '\uD83D\uDCC4', note });
  ['invName','invPrice','invNote'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  const qtyEl = document.getElementById('invQty'); if (qtyEl) qtyEl.value = '1';
  showTrackerTab('log');
}

function renderTrackerEntries() {
  const wrap = document.getElementById('trackerEntryList');
  if (!wrap) return;
  const entries = trackerState.session.slice().reverse();
  if (!entries.length) {
    wrap.innerHTML = '<div class="empty"><span class="emoji">\uD83D\uDCED</span>Nothing logged this session</div>';
    updateTrackerTotals(); return;
  }
  wrap.innerHTML = entries.map(e => {
    const time = new Date(e.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return '<div class="tracker-entry">' +
      '<div class="te-left">' +
      '<div class="te-name">' + e.icon + ' ' + e.name + '</div>' +
      '<div class="te-meta">' + time + ' \u00B7 ' + e.category + (e.note ? ' \u00B7 ' + e.note : '') + '</div>' +
      '</div>' +
      '<div class="te-price">' + fmtMoney(e.price) + '</div>' +
      '<button class="te-del" onclick="removeTrackerEntry(' + e.id + ')" title="Remove">\u2715</button>' +
      '</div>';
  }).join('');
  updateTrackerTotals();
}

function removeTrackerEntry(id) {
  trackerState.entries = trackerState.entries.filter(e => e.id !== id);
  trackerState.session = trackerState.session.filter(e => e.id !== id);
  DB.saveTrackerState(trackerState); renderTrackerProducts(); renderTrackerEntries();
}

function updateTrackerTotals() {
  const total = trackerState.session.reduce((s, e) => s + (e.price || 0), 0);
  const count = trackerState.session.length;
  const t = document.getElementById('trackerTotal');
  const c = document.getElementById('trackerCount');
  if (t) t.textContent = fmtMoney(total, true);
  if (c) c.textContent = count + ' item' + (count !== 1 ? 's' : '');
}

function clearTrackerSession() {
  if (!confirm('Clear current session? (Entries remain in monthly log.)')) return;
  trackerState.session = [];
  DB.saveTrackerState(trackerState); renderTrackerProducts(); renderTrackerEntries();
  showToast('Session cleared');
}

function showTrackerTab(tab) {
  activeTrackerTab = tab;
  ['products','invoice','scanner','log','export'].forEach(t => {
    const tabEl = document.getElementById('trackerTab-' + t);
    const btnEl = document.getElementById('ttab-' + t);
    if (tabEl) tabEl.classList.toggle('hidden', t !== tab);
    if (btnEl) btnEl.classList.toggle('active', t === tab);
  });
  if (tab === 'products') renderTrackerProducts();
  if (tab === 'log')      renderTrackerEntries();
  if (tab === 'export')   { renderTrackerStats(); const em = document.getElementById('exportMonth'); if (em) em.value = DB.localDateKey(new Date()).substring(0, 7); }
}

function renderTrackerStats() {
  const wrap  = document.getElementById('trackerStats');
  if (!wrap) return;
  const total = trackerState.entries.reduce((s, e) => s + (e.price || 0), 0);
  const count = trackerState.entries.length;
  const byCat = {};
  trackerState.entries.forEach(e => { byCat[e.category] = (byCat[e.category] || 0) + (e.price || 0); });
  const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
    '<div class="row" style="padding:8px 0;border-bottom:1px solid var(--line);">' +
    '<div style="text-transform:capitalize;font-size:13px;">' + k + '</div>' +
    '<div class="mono" style="font-weight:700;">' + fmtMoney(v, true) + '</div></div>'
  ).join('');
  wrap.innerHTML =
    '<div class="card soft" style="margin-bottom:10px;">' +
    '<div class="row"><div>Total entries</div><div class="mono" style="font-weight:800;">' + count + '</div></div>' +
    '<div class="row" style="margin-top:8px;"><div>Total value</div><div class="mono" style="font-weight:800;color:var(--gold);">' + fmtMoney(total, true) + '</div></div>' +
    '</div>' +
    '<div class="card soft">' + (catRows || '<div class="empty" style="padding:16px;">No entries yet</div>') + '</div>';
}

function saveProductList() {
  state.settings.products = (document.getElementById('setProducts')?.value || DB.DEFAULT_SETTINGS.products);
  DB.saveState(state); renderTrackerProducts(); showToast('Products saved \u2713');
}

function exportTrackerCSV() {
  const month = document.getElementById('exportMonth')?.value;
  if (!month) { showToast('Select a month first', true); return; }
  const csv = DB.exportTrackerCSV(trackerState, month);
  if (!csv) { showToast('No entries for this month', true); return; }
  DB.downloadBlob(csv, 'tracker-' + month + '.csv', 'text/csv;charset=utf-8');
  showToast('CSV exported \u2713');
}

function clearTrackerMonth() {
  const month = document.getElementById('exportMonth')?.value;
  if (!month) { showToast('Select a month first', true); return; }
  if (!confirm('Delete all tracker entries for ' + month + '?')) return;
  trackerState.entries = trackerState.entries.filter(e => !e.dateKey?.startsWith(month));
  DB.saveTrackerState(trackerState); renderTrackerStats(); showToast('Month cleared');
}

/* ================================================================
   SCANNER
   ================================================================ */
async function startScanner() {
  const video  = document.getElementById('scannerVideo');
  const startBtn = document.getElementById('startScanBtn');
  const stopBtn  = document.getElementById('stopScanBtn');
  try {
    scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    video.srcObject = scannerStream;
    if (startBtn) startBtn.disabled = true;
    if (stopBtn)  stopBtn.disabled  = false;
    const resultEl = document.getElementById('scanResult');
    if (resultEl) resultEl.textContent = '\uD83D\uDCF7 Camera active \u2014 point at barcode';

    if ('BarcodeDetector' in window) {
      const detector = new BarcodeDetector({ formats: ['ean_13','ean_8','code_128','qr_code','upc_a'] });
      const detect = async () => {
        if (!scannerStream) return;
        try {
          const codes = await detector.detect(video);
          if (codes.length) { lookupBarcode(codes[0].rawValue); return; }
        } catch (e) {}
        requestAnimationFrame(detect);
      };
      requestAnimationFrame(detect);
    }
  } catch (err) {
    const resultEl = document.getElementById('scanResult');
    if (resultEl) resultEl.textContent = '\u26A0\uFE0F Camera access denied or unavailable';
    if (startBtn) startBtn.disabled = false;
  }
}

function stopScanner() {
  if (scannerStream) { scannerStream.getTracks().forEach(t => t.stop()); scannerStream = null; }
  const video    = document.getElementById('scannerVideo');
  const startBtn = document.getElementById('startScanBtn');
  const stopBtn  = document.getElementById('stopScanBtn');
  if (video)    video.srcObject = null;
  if (startBtn) startBtn.disabled = false;
  if (stopBtn)  stopBtn.disabled  = true;
  const resultEl = document.getElementById('scanResult');
  if (resultEl) resultEl.textContent = '';
}

function lookupBarcode(barcode) {
  if (!barcode) return;
  const resultEl = document.getElementById('scanResult');
  if (resultEl) resultEl.textContent = '\u2713 Scanned: ' + barcode;
  addTrackerEntry({ name: 'Item (scanned)', price: 0, category: 'scanned', icon: '\uD83D\uDD0D', note: 'Barcode: ' + barcode });
  stopScanner(); showTrackerTab('invoice');
  const noteEl = document.getElementById('invNote');
  if (noteEl) noteEl.value = 'Barcode: ' + barcode;
}

/* ================================================================
   CLOCK / HIDDEN MODE
   ================================================================ */
function startClock() {
  const screen = document.getElementById('clockScreen');
  if (!screen) return;
  screen.classList.add('active');
  updateClock();
  clockInterval = setInterval(updateClock, 1000);
  screen.addEventListener('click', exitClock);
  secretTapCount = 0;
  const secretArea = document.getElementById('clockSecretArea');
  if (secretArea) secretArea.addEventListener('click', handleSecretTap);
}

function exitClock() {
  const screen = document.getElementById('clockScreen');
  if (!screen) return;
  screen.classList.remove('active');
  clearInterval(clockInterval);
  screen.removeEventListener('click', exitClock);
}

function handleSecretTap(e) {
  e.stopPropagation();
  secretTapCount++;
  clearTimeout(secretTapTimer);
  if (secretTapCount >= 5) {
    exitClock(); showScreen('tracker'); secretTapCount = 0;
  } else {
    secretTapTimer = setTimeout(() => { secretTapCount = 0; }, 1500);
  }
}

function updateClock() {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  const s = String(now.getSeconds()).padStart(2, '0');
  const timeEl = document.getElementById('clockTime');
  const dateEl = document.getElementById('clockDate');
  if (timeEl) timeEl.textContent = h + ':' + m + ':' + s;
  if (dateEl) dateEl.textContent = DAYS[now.getDay()] + ' \u00B7 ' + now.getDate() + ' ' + MONTHS[now.getMonth()] + ' ' + now.getFullYear();
}

/* ================================================================
   SETTINGS
   ================================================================ */
function renderTargetInputs() {
  const wrap = document.getElementById('targetInputs');
  if (!wrap) return;
  wrap.innerHTML = '';
  DAY_TARGET_UI_ORDER.forEach(dayIndex => {
    const row = document.createElement('div');
    row.className = 'settings-row';
    row.innerHTML =
      '<div><div class="settings-title">' + DAYS[dayIndex] + '</div><div class="settings-sub">Daily target</div></div>' +
      '<input class="settings-input" id="dayTarget_' + dayIndex + '" value="' + DB.getDayTarget(state, dayIndex) + '" />';
    wrap.appendChild(row);
  });
}

function loadSettingsUI() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
  set('setStore', state.settings.storeName);
  const curEl = document.getElementById('setCurrency');
  if (curEl) curEl.value = state.settings.currency || 'AED';
  set('setNo7Daily', state.settings.no7DailyTarget);
  set('setNo7Pct',   state.settings.no7PctTarget);
  set('setAtv',      state.settings.atvTarget);
  set('setConv',     state.settings.convTarget);
  set('setProducts', state.settings.products || DB.DEFAULT_SETTINGS.products);
  DAY_TARGET_UI_ORDER.forEach(di => {
    const el = document.getElementById('dayTarget_' + di);
    if (el) el.value = DB.getDayTarget(state, di);
  });
  renderBackupLog();
}

function renderBackupLog() {
  const wrap = document.getElementById('backupLogList');
  if (!wrap) return;
  const log = DB.getBackupLog();
  if (!log.length) { wrap.innerHTML = '<div class="empty" style="padding:20px;">No backups yet</div>'; return; }
  wrap.innerHTML = log.slice(0, 10).map(entry => {
    const size = entry.size ? ' \u00B7 ' + Math.round(entry.size / 1024) + ' KB' : '';
    return '<div class="backup-entry">' +
      '<div><div class="backup-date">' + entry.dateKey + '</div>' +
      '<div class="backup-meta">' + new Date(entry.timestamp).toLocaleTimeString() + size + '</div></div>' +
      '<button class="mini-btn" onclick="restoreFromBackup(\'' + entry.dateKey + '\')">Restore</button>' +
      '</div>';
  }).join('');
}

function restoreFromBackup(dateKey) {
  if (!confirm('Restore backup from ' + dateKey + '? Current data will be replaced.')) return;
  const restored = DB.restoreBackup(dateKey, state);
  if (!restored) { showToast('Backup not found', true); return; }
  state = restored;
  DB.saveState(state); initUI(); showToast('Restored from ' + dateKey);
}

function bindSettings() {
  const bind = (id, key) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', e => {
      state.settings[key] = e.target.value;
      DB.saveState(state); refreshAll();
    });
  };
  const bindNum = (id, key, def) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', e => {
      state.settings[key] = DB.num(e.target.value, def);
      DB.saveState(state); refreshAll();
    });
  };

  bind('setStore',    'storeName');
  bind('setCurrency', 'currency');
  bindNum('setNo7Daily', 'no7DailyTarget', 4000);
  bindNum('setNo7Pct',   'no7PctTarget',   12);
  bindNum('setAtv',      'atvTarget',      120);
  bindNum('setConv',     'convTarget',     47);

  DAY_TARGET_UI_ORDER.forEach(di => {
    const el = document.getElementById('dayTarget_' + di);
    if (!el) return;
    el.addEventListener('input', e => {
      state.settings.dayTargets[di] = DB.num(e.target.value, DB.DEFAULT_SETTINGS.dayTargets[di]);
      DB.saveState(state); refreshAll();
    });
  });

  document.getElementById('importFile')?.addEventListener('change', handleImport);
  document.getElementById('clockBtn')?.addEventListener('click', startClock);
}

/* ================================================================
   HISTORY
   ================================================================ */
function refreshHistory() {
  const wrap = document.getElementById('historyList');
  if (!wrap) return;
  const keys    = Object.keys(state.sales).sort().reverse();
  const visible = keys.filter(k => {
    const t = DB.getDayTotals(state, k);
    return t.sale > 0 || t.no7 > 0 || Number.isFinite(t.aura) || Number.isFinite(t.auraLink) || Number.isFinite(t.ipt) || Number.isFinite(t.csat);
  });

  wrap.innerHTML = '';
  if (!visible.length) {
    wrap.innerHTML = '<div class="empty"><span class="emoji">\uD83D\uDCED</span>No entries yet.</div>';
    return;
  }

  visible.slice(0, 30).forEach(key => {
    const totals = DB.getDayTotals(state, key);
    const d      = DB.fromDateKey(key);
    const target = DB.getDayTarget(state, d.getDay());
    const pct    = target > 0 ? (totals.sale / target) * 100 : 0;
    const div    = document.createElement('div');
    div.className = 'history-card';
    div.innerHTML =
      '<div style="flex:1;min-width:0;">' +
      '<div class="history-title">' + DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + '</div>' +
      '<div class="history-sub">Sales: ' + fmtMoney(totals.sale, true) + ' \u00B7 TRN: ' + (totals.trn || 0) +
        ' \u00B7 No7: ' + (totals.no7 ? fmtNumber(totals.no7) : '\u2014') +
        (Number.isFinite(totals.aura) ? ' \u00B7 Aura: ' + totals.aura.toFixed(1) : '') + '</div>' +
      '<div class="history-actions">' +
      '<button class="mini-btn" onclick="jumpToDate(\'' + key + '\')">Open</button>' +
      '<button class="mini-btn" onclick="copyDailySummary(\'' + key + '\')">Copy summary</button>' +
      '</div></div>' +
      '<div class="t-right">' +
      '<div style="font-size:18px;font-weight:800;font-family:\'DM Mono\',monospace;">' + (totals.sale > 0 ? fmtNumber(totals.sale) : '\u2014') + '</div>' +
      '<div class="small ' + (pct >= 100 ? 'good' : pct >= 80 ? 'warn' : totals.sale > 0 ? 'bad' : '') + '">' +
        (totals.sale > 0 ? pct.toFixed(0) + '%' : '') + '</div>' +
      '</div>';
    wrap.appendChild(div);
  });
}

function jumpToDate(key) {
  selectedDate = key; selectedSlot = 0;
  buildDateChips(); renderSlotTabs(); loadSlotForm(); loadExtraKPIs(); refreshAll();
  showScreen('today');
}

/* ================================================================
   CLEAR / DELETE
   ================================================================ */
function clearSelectedDate() {
  const totals = DB.getDayTotals(state, selectedDate);
  if (!confirm('Clear all data for ' + selectedDate + '?\nSales: ' + fmtMoney(totals.sale, true))) return;
  delete state.sales[selectedDate];
  DB.saveState(state); refreshAll(); loadSlotForm(); loadExtraKPIs();
  showToast('Day cleared');
}

function clearAllData() {
  if (!confirm('Clear ALL saved data? Cannot be undone.')) return;
  state.sales = {};
  DB.saveState(state); refreshAll(); loadSlotForm(); loadExtraKPIs();
  showToast('All data cleared');
}

/* ================================================================
   EXPORT / IMPORT / SUMMARY
   ================================================================ */
function exportJSON() {
  DB.downloadBlob(DB.exportStateJSON(state), 'sales-tracker-backup-' + DB.localDateKey(new Date()) + '.json', 'application/json');
  showToast('JSON exported');
}
function exportCSV() {
  DB.downloadBlob(DB.exportStateCSV(state), 'sales-tracker-' + DB.localDateKey(new Date()) + '.csv', 'text/csv;charset=utf-8');
  showToast('CSV exported');
}

async function handleImport(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text   = await file.text();
    const parsed = JSON.parse(text);
    state = DB.normalizeState(parsed);
    DB.saveState(state); initUI(); showToast('Backup imported');
  } catch (err) {
    console.error(err); showToast('Import failed', true);
  } finally {
    event.target.value = '';
  }
}

function openSummaryModal() {
  document.getElementById('summaryText').value = buildDailySummary(selectedDate);
  document.getElementById('summaryModal').classList.add('show');
}
function closeSummaryModal() { document.getElementById('summaryModal').classList.remove('show'); }
function copySummaryText() {
  navigator.clipboard.writeText(document.getElementById('summaryText').value)
    .then(() => showToast('Summary copied'));
}
function copyDailySummary(dk) {
  dk = dk || selectedDate;
  const text = buildDailySummary(dk);
  navigator.clipboard.writeText(text)
    .then(() => showToast('Summary copied'))
    .catch(() => { document.getElementById('summaryText').value = text; document.getElementById('summaryModal').classList.add('show'); });
}

function buildDailySummary(dk) {
  dk = dk || selectedDate;
  const totals = DB.getDayTotals(state, dk);
  const date   = DB.fromDateKey(dk);
  const target = DB.getDayTarget(state, date.getDay());
  const pct    = target > 0 ? (totals.sale / target) * 100 : 0;
  const day    = DB.ensureDay(state, dk);
  const slotLines = day.slots.map((slot, i) =>
    DB.SLOT_META[i].icon + ' ' + DB.SLOT_META[i].label + ': ' +
    (slot.sale ? fmtMoney(slot.sale, true) : '\u2014') +
    (slot.no7 ? ' | No7 ' + fmtMoney(slot.no7, true) : '') +
    (slot.trn ? ' | TRN ' + slot.trn : '')
  ).join('\n');

  return '*Daily Sales*\n' +
    date.getDate() + '-' + MONTHS[date.getMonth()] + '-' + date.getFullYear() + '\n\n' +
    '\u2022 Sales / Target: *' + fmtMoney(totals.sale, true) + '* / ' + fmtMoney(target, true) + ' (' + (pct > 0 ? pct.toFixed(1) : 0) + '%)\n' +
    '\u2022 Transactions: *' + (totals.trn || 0) + '*\n' +
    '\u2022 ATV: *' + (totals.atv > 0 ? fmtMoney(totals.atv) : '\u2014') + '*\n' +
    '\u2022 NO7: *' + (totals.no7 > 0 ? fmtMoney(totals.no7, true) : fmtMoney(0)) + '*' + (totals.no7pct > 0 ? ' (' + totals.no7pct.toFixed(1) + '%)' : '') + '\n' +
    '\u2022 Conversion: *' + (totals.conv > 0 ? totals.conv.toFixed(1) + '%' : '\u2014') + '*\n' +
    '\u2022 Aura Link: *' + (Number.isFinite(totals.auraLink) ? totals.auraLink.toFixed(1) + '%' : '\u2014') + '*\n' +
    '\u2022 Aura Score: *' + (Number.isFinite(totals.aura) ? totals.aura.toFixed(2) : '\u2014') + '*\n' +
    '\u2022 IPT: *' + (Number.isFinite(totals.ipt) ? totals.ipt.toFixed(2) : '\u2014') + '*\n\n' +
    '*Slot Breakdown*\n' + slotLines;
}

/* ================================================================
   GLOBAL REFRESH
   ================================================================ */
function refreshAll() {
  refreshTopbar();
  refreshRamadan();
  refreshTargetBar();
  renderSlotSummary();
  refreshDashboard();
}

/* ================================================================
   PWA / SERVICE WORKER
   ================================================================ */
function initPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      console.log('[PWA] SW registered:', reg.scope);

      // Listen for messages from SW
      navigator.serviceWorker.addEventListener('message', event => {
        if (event.data?.type === 'TRIGGER_BACKUP') {
          DB.triggerManualBackup(state);
          showToast('\uD83D\uDCBE Midnight backup saved');
        }
      });
    }).catch(err => console.warn('[PWA] SW failed:', err));
  }

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault(); deferredPrompt = e;
    const btn = document.getElementById('installBtn');
    if (btn) btn.hidden = false;
  });

  const installBtn = document.getElementById('installBtn');
  if (installBtn) {
    installBtn.onclick = async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      deferredPrompt = null;
      installBtn.hidden = true;
    };
  }
}

/* ================================================================
   INIT
   ================================================================ */
function initUI() {
  renderSlotForm();
  renderKpiInputs();
  renderTargetInputs();
  bindSettings();
  buildDateChips();
  renderSlotTabs();
  loadSlotForm();
  loadExtraKPIs();
  refreshAll();
  refreshWeekly();
  refreshKpiScreen();
  refreshHistory();
  loadSettingsUI();
  initPWA();

  // Schedule midnight backup
  DB.scheduleMidnightBackup(() => state);

  // Listen for midnight backup event
  window.addEventListener('midnightBackup', e => {
    showToast('\uD83D\uDCBE Auto-backup saved (' + e.detail.dateKey + ')');
    renderBackupLog();
  });

  // Handle deeplinking via hash
  const hash = window.location.hash?.replace('#', '');
  if (hash && document.getElementById('screen-' + hash)) showScreen(hash);
}

// Global click to close modals
window.addEventListener('click', e => {
  if (e.target.id === 'summaryModal') closeSummaryModal();
});

// Expose to window for onclick handlers
Object.assign(window, {
  showScreen, showToast,
  saveSlot, saveExtraKPIs, saveShiftKPIs,
  clearSelectedDate, clearAllData,
  exportJSON, exportCSV, openSummaryModal, closeSummaryModal, copySummaryText, copyDailySummary,
  jumpToDate, selectShift,
  showTrackerTab, addInvoiceEntry, removeTrackerEntry, clearTrackerSession, exportTrackerCSV, clearTrackerMonth, saveProductList,
  startScanner, stopScanner, lookupBarcode,
  startClock, exitClock,
  handleOcrDrop, runOcr, runTextOcr, applyOcrToSlot,
  restoreFromBackup
});

initUI();
