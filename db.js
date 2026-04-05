/* ================================================================
   Sales Tracker Pro — Data Layer (db.js)
   - All localStorage read/write
   - State normalization & migration
   - Midnight auto-backup scheduler
   - Import / Export (JSON + CSV)
   - OCR result persistence
   ================================================================ */

const DB = (() => {
  // ── Keys ───────────────────────────────────────────────────
  const KEYS = {
    STATE:   'stp_state_v3',
    TRACKER: 'stp_tracker_v1',
    BACKUP:  'stp_backup_log',
    OCR:     'stp_ocr_cache'
  };

  // ── Defaults ───────────────────────────────────────────────
  const DEFAULT_SETTINGS = {
    storeName:      'BOO_STORE',
    currency:       'AED',
    dayTargets:     { 0: 40000, 1: 35000, 2: 35000, 3: 35000, 4: 38000, 5: 45000, 6: 45000 },
    no7DailyTarget: 4000,
    no7PctTarget:   12,
    atvTarget:      120,
    convTarget:     47,
    products:       'No7 Serum|89.00|💊\nProtect & Perfect|65.00|🧴\nDay Cream|55.00|☀️\nFoundation|79.00|💄\nFragrance Set|120.00|🌸\nGift Set|150.00|🎁'
  };

  const SLOT_META = [
    { id: 0, key: 'slot_0', label: '12AM-6AM',  icon: '🌙' },
    { id: 1, key: 'slot_1', label: '6AM-2PM',   icon: '☀️' },
    { id: 2, key: 'slot_2', label: '2PM-10PM',  icon: '🌆' }
  ];

  // ── Helpers ────────────────────────────────────────────────
  function num(v, fallback = 0) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function nullableNum(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }

  function localDateKey(date) {
    const d = date || new Date();
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0')
    ].join('-');
  }

  function fromDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  // ── Normalization ──────────────────────────────────────────
  function newSlot() {
    return { sale: null, no7: null, trn: null, footfall: null, conv: null, no7pct: null, notes: '' };
  }

  function newShift() {
    return { sale: null, no7: null, trn: null, footfall: null, notes: '' };
  }

  function normalizeSlot(raw) {
    return {
      sale:     nullableNum(raw?.sale),
      no7:      nullableNum(raw?.no7),
      trn:      nullableNum(raw?.trn),
      footfall: nullableNum(raw?.footfall),
      conv:     nullableNum(raw?.conv),
      no7pct:   nullableNum(raw?.no7pct),
      notes:    String(raw?.notes || '')
    };
  }

  function normalizeDayRecord(raw) {
    const base = {
      slots: SLOT_META.map(() => newSlot()),
      shifts: { morning: newShift(), afternoon: newShift(), night: newShift() },
      kpis: { aura: null, auraLink: null, ipt: null, csat: null, notes: '' },
      updatedAt: Date.now()
    };

    if (!raw || typeof raw !== 'object') return base;

    // Slots
    if (Array.isArray(raw.slots)) {
      raw.slots.slice(0, 3).forEach((s, i) => { base.slots[i] = normalizeSlot(s); });
    }
    SLOT_META.forEach((s, i) => {
      if (raw[s.key]) base.slots[i] = normalizeSlot(raw[s.key]);
    });

    // Shifts
    if (raw.shifts && typeof raw.shifts === 'object') {
      ['morning', 'afternoon', 'night'].forEach(k => {
        if (raw.shifts[k]) base.shifts[k] = { ...newShift(), ...raw.shifts[k] };
      });
    }

    // KPIs
    if (raw.kpis) {
      base.kpis = {
        aura:     nullableNum(raw.kpis.aura),
        auraLink: nullableNum(raw.kpis.auraLink),
        ipt:      nullableNum(raw.kpis.ipt),
        csat:     nullableNum(raw.kpis.csat),
        notes:    String(raw.kpis.notes || '')
      };
    } else {
      base.kpis = {
        aura:     nullableNum(raw.aura),
        auraLink: nullableNum(raw.auraLink),
        ipt:      nullableNum(raw.ipt),
        csat:     nullableNum(raw.csat),
        notes:    ''
      };
    }

    base.updatedAt = raw.updatedAt || Date.now();
    return base;
  }

  function normalizeDayTargets(dt) {
    const out = { ...DEFAULT_SETTINGS.dayTargets };
    if (!dt) return out;
    if (typeof dt === 'object' && !Array.isArray(dt)) {
      Object.keys(out).forEach(k => { out[k] = num(dt[k], out[k]); });
    } else if (Array.isArray(dt) && dt.length === 7) {
      [1, 2, 3, 4, 5, 6, 0].forEach((di, i) => { out[di] = num(dt[i], out[di]); });
    }
    return out;
  }

  function normalizeState(raw) {
    const settings = { ...DEFAULT_SETTINGS, ...(raw?.settings || {}) };
    settings.dayTargets = normalizeDayTargets(settings.dayTargets);

    const sales = {};
    const rawSales = raw?.sales || raw?.salesData || {};
    Object.keys(rawSales).forEach(k => { sales[k] = normalizeDayRecord(rawSales[k]); });

    return { settings, sales };
  }

  // ── Load / Save ────────────────────────────────────────────
  function loadState() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEYS.STATE) || 'null');
      if (raw && typeof raw === 'object') return normalizeState(raw);
    } catch (e) { console.warn('[DB] State load error:', e); }

    // Legacy migration
    try {
      const ls = JSON.parse(localStorage.getItem('dst_settings') || '{}');
      const ld = JSON.parse(localStorage.getItem('dst_data') || '{}');
      if (Object.keys(ls).length || Object.keys(ld).length) {
        const migrated = normalizeState({ settings: ls, sales: ld });
        saveState(migrated);
        console.log('[DB] Migrated legacy data');
        return migrated;
      }
    } catch (e) {}

    return normalizeState({});
  }

  function saveState(state) {
    try {
      localStorage.setItem(KEYS.STATE, JSON.stringify(state));
    } catch (e) {
      console.error('[DB] Save failed:', e);
      // If quota exceeded, try to prune oldest 30 days
      if (e.name === 'QuotaExceededError') {
        pruneOldData(state, 90);
        try { localStorage.setItem(KEYS.STATE, JSON.stringify(state)); } catch (_) {}
      }
    }
  }

  function pruneOldData(state, keepDays) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - keepDays);
    const cutoffKey = localDateKey(cutoff);
    Object.keys(state.sales).forEach(k => {
      if (k < cutoffKey) delete state.sales[k];
    });
    console.warn('[DB] Pruned data older than', keepDays, 'days');
  }

  function loadTrackerState() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEYS.TRACKER) || 'null');
      if (raw && typeof raw === 'object') return raw;
    } catch (e) {}
    return { entries: [], session: [] };
  }

  function saveTrackerState(trackerState) {
    try {
      localStorage.setItem(KEYS.TRACKER, JSON.stringify(trackerState));
    } catch (e) {
      console.error('[DB] Tracker save failed:', e);
    }
  }

  // ── Computed getters ───────────────────────────────────────
  function getDayTarget(state, dayIndex) {
    return num(state.settings.dayTargets?.[dayIndex], DEFAULT_SETTINGS.dayTargets[dayIndex]);
  }

  function ensureDay(state, dateKey) {
    if (!state.sales[dateKey]) state.sales[dateKey] = normalizeDayRecord({});
    return state.sales[dateKey];
  }

  function getDayTotals(state, dateKey) {
    const day = ensureDay(state, dateKey);
    let sale = 0, no7 = 0, trn = 0, footfall = 0;
    day.slots.forEach(s => {
      sale     += s.sale     || 0;
      no7      += s.no7      || 0;
      trn      += s.trn      || 0;
      footfall += s.footfall || 0;
    });
    const atv    = trn      > 0 ? sale / trn            : 0;
    const no7pct = sale     > 0 ? (no7 / sale) * 100    : 0;
    const conv   = footfall > 0 ? (trn / footfall) * 100 : 0;
    return { sale, no7, trn, footfall, atv, no7pct, conv, ...day.kpis };
  }

  // ── Midnight auto-backup ───────────────────────────────────
  let _backupTimer = null;
  let _backupState = null;

  function scheduleMidnightBackup(getStateFn) {
    _backupState = getStateFn;
    _clearBackupTimer();
    _setNextBackup();
  }

  function _clearBackupTimer() {
    if (_backupTimer) clearTimeout(_backupTimer);
    _backupTimer = null;
  }

  function _msUntilMidnight() {
    const now = new Date();
    const midnight = new Date(now);
    midnight.setDate(midnight.getDate() + 1);
    midnight.setHours(0, 0, 0, 0);
    return midnight - now;
  }

  function _setNextBackup() {
    const ms = _msUntilMidnight();
    console.log('[DB] Next backup in', Math.round(ms / 60000), 'minutes');
    _backupTimer = setTimeout(() => {
      _doMidnightBackup();
      _setNextBackup(); // re-schedule for next night
    }, ms);
  }

  function _doMidnightBackup() {
    if (!_backupState) return;
    const state = typeof _backupState === 'function' ? _backupState() : _backupState;
    const dateKey = localDateKey(new Date());
    const backupKey = 'stp_backup_' + dateKey;

    // Store daily snapshot
    const snapshot = {
      timestamp: new Date().toISOString(),
      dateKey,
      state: JSON.parse(JSON.stringify(state)) // deep clone
    };

    try {
      localStorage.setItem(backupKey, JSON.stringify(snapshot));

      // Update backup log
      const log = getBackupLog();
      log.unshift({ dateKey, timestamp: snapshot.timestamp, size: JSON.stringify(snapshot).length });
      if (log.length > 30) log.splice(30); // keep last 30
      localStorage.setItem(KEYS.BACKUP, JSON.stringify(log));

      console.log('[DB] Midnight backup saved:', dateKey);

      // Notify service worker if available
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
          type: 'MIDNIGHT_BACKUP',
          payload: { dateKey, timestamp: snapshot.timestamp }
        });
      }

      // Dispatch event for UI to show toast
      window.dispatchEvent(new CustomEvent('midnightBackup', { detail: { dateKey } }));
    } catch (e) {
      console.error('[DB] Midnight backup failed:', e);
    }
  }

  function getBackupLog() {
    try {
      return JSON.parse(localStorage.getItem(KEYS.BACKUP) || '[]');
    } catch (e) { return []; }
  }

  function triggerManualBackup(state) {
    const dateKey = localDateKey(new Date());
    const backupKey = 'stp_manual_backup_' + Date.now();
    const snapshot = {
      timestamp: new Date().toISOString(),
      dateKey,
      manual: true,
      state: JSON.parse(JSON.stringify(state))
    };
    try {
      localStorage.setItem(backupKey, JSON.stringify(snapshot));
      return true;
    } catch (e) { return false; }
  }

  function restoreBackup(dateKey, state) {
    const backupKey = 'stp_backup_' + dateKey;
    try {
      const raw = JSON.parse(localStorage.getItem(backupKey) || 'null');
      if (!raw || !raw.state) return null;
      return normalizeState(raw.state);
    } catch (e) { return null; }
  }

  // ── Export helpers ─────────────────────────────────────────
  function csvEscape(v) {
    var s = String(v != null ? v : '');
    if (s.indexOf(',') >= 0 || s.indexOf('"') >= 0 || s.indexOf('\n') >= 0) {
      return '"' + s.split('"').join('""') + '"';
    }
    return s;
  }

  function exportStateJSON(state) {
    return JSON.stringify(state, null, 2);
  }

  function exportStateCSV(state) {
    const DAYS_FULL = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    const rows = [[
      'date','day','slot','sale','no7','transactions','footfall',
      'no7_pct','conversion_pct','slot_notes',
      'aura','aura_link','ipt','csat','kpi_notes'
    ]];

    Object.keys(state.sales).sort().forEach(dateKey => {
      const dayRecord = state.sales[dateKey];
      const d = fromDateKey(dateKey);
      const dayName = DAYS_FULL[d.getDay()];
      dayRecord.slots.forEach((slot, i) => {
        rows.push([
          dateKey, dayName, SLOT_META[i].label,
          slot.sale ?? '', slot.no7 ?? '', slot.trn ?? '', slot.footfall ?? '',
          slot.no7pct ?? '', slot.conv ?? '', slot.notes || '',
          i === 0 ? (dayRecord.kpis.aura ?? '')     : '',
          i === 0 ? (dayRecord.kpis.auraLink ?? '') : '',
          i === 0 ? (dayRecord.kpis.ipt ?? '')      : '',
          i === 0 ? (dayRecord.kpis.csat ?? '')     : '',
          i === 0 ? (dayRecord.kpis.notes || '')    : ''
        ]);
      });
    });

    return rows.map(r => r.map(csvEscape).join(',')).join('\n');
  }

  function exportTrackerCSV(trackerState, month) {
    const entries = month
      ? trackerState.entries.filter(e => e.dateKey && e.dateKey.startsWith(month))
      : trackerState.entries;

    const rows = [['Date','Time','Name','Price','Category','Note','Timestamp']];
    entries.forEach(e => {
      const dt = new Date(e.timestamp);
      const time = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      rows.push([e.dateKey, time, e.name, e.price, e.category, e.note || '', e.timestamp]);
    });
    return rows.map(r => r.map(csvEscape).join(',')).join('\n');
  }

  function downloadBlob(content, filename, type) {
    const blob = new Blob([content], { type: type || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ── Public API ─────────────────────────────────────────────
  return {
    // Constants
    SLOT_META,
    DEFAULT_SETTINGS,

    // Helpers
    num,
    nullableNum,
    localDateKey,
    fromDateKey,
    newSlot,
    newShift,
    normalizeSlot,
    normalizeDayRecord,
    normalizeState,

    // State I/O
    loadState,
    saveState,
    loadTrackerState,
    saveTrackerState,
    getDayTarget,
    ensureDay,
    getDayTotals,

    // Backup
    scheduleMidnightBackup,
    triggerManualBackup,
    restoreBackup,
    getBackupLog,

    // Export
    exportStateJSON,
    exportStateCSV,
    exportTrackerCSV,
    csvEscape,
    downloadBlob
  };
})();

// Make available globally
window.DB = DB;
