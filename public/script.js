(() => {
  'use strict';

  // Màu chữ và đường lưới biểu đồ cho nền tối
  window.addEventListener('DOMContentLoaded', () => {
    if (window.Chart) { Chart.defaults.color = '#c3c7e0'; Chart.defaults.borderColor = '#282d4f'; Chart.defaults.font.family = "'Be Vietnam Pro', sans-serif"; }
  });

  const PLATFORM_COLORS = {
    Kredivo: '#c06be4',
    MoMo: '#ec4899',
    SPayLater: '#f59e0b',
    Fundiin: '#10b981',
    Khác: '#6366f1',
  };

  const VIEW_TITLES = {
    overview: 'Tổng quan tài chính',
    loans: 'Quản lý khoản nợ',
    platforms: 'Nền tảng BNPL',
    alerts: 'Cảnh báo quá hạn',
    risk: 'Phân tích rủi ro',
    simulator: 'Mô phỏng phí phạt',
    reports: 'Báo cáo thống kê',
    settings: 'Cài đặt hệ thống',
  };

  const state = {
    rawLoans: [],
    loans: [],
    dataSource: 'loading', // 'api' | 'fallback' | 'error'
    activeView: 'overview',
    chartMetric: 'principal',
    loanTab: 'all',
    alertFilter: 'all',
    page: 1,
    pageSize: 10,
    showInvalid: true,
    compactMode: false,
    editingLoanId: null,
    deletingLoanId: null,
    detailLoanId: null,
    hasSessionEdits: false,
    charts: {},
  };

  const $ = (id) => document.getElementById(id);

  // ---- Ngày, phí phạt, lưu trữ ----
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const todayIso = () => isoLocal(new Date());
  function addMonths(base, n, anchor) {
    const d = new Date(base.getFullYear(), base.getMonth() + n, 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(anchor || base.getDate(), last));
    return d;
  }
  const isPaid = (l) => l.remaining_terms !== undefined && Number(l.remaining_terms) === 0;
  const isOverdue = (l) => !isPaid(l) && (l.is_overdue === true || Number(l.overdue_periods) > 0 || Boolean(l.due_date && l.due_date < todayIso()));
  const store = {
    get(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* bỏ qua */ } },
  };
  const DEMO = [['SPayLater', 'Tai nghe', 'Điện tử', 900000, 10], ['Kredivo', 'Điện thoại', 'Điện tử', 1500000, 18], ['MoMo', 'Quần áo', 'Thời trang', 400000, 25], ['Fundiin', 'Nồi chiên', 'Gia dụng', 500000, 40]]
    .map(([platform, item_name, category, pay, days], i) => ({
      id: `BNPL00${i + 1}`, platform, item_name, category, monthly_payment: pay, principal_amount: pay * 3,
      total_terms: 3, remaining_terms: 3, due_date: isoLocal(new Date(Date.now() + days * 86400000)),
      late_fee_fixed: 30000, late_fee_rate: 0.05, is_overdue: false,
    }));

  function derive() {
    document.body.classList.remove('quiet');
    const personal = state.mode === 'personal';
    const rows = state.rawLoans.map((r) => (personal ? { ...r, monthly_income_vnd: state.income } : r));
    const total = rows.filter((r) => !isPaid(r) && Number(r.monthly_payment) > 0 && Number(r.principal_amount) > 0)
      .reduce((s, r) => s + Number(r.monthly_payment), 0);
    state.loans = rows.map((r) => enrichLoan(r, personal && state.income > 0 ? (total / state.income) * 100 : null));
    analyzeWithPython();
  }
  // Gọi module Python (Heap, Merge Sort, Dictionary); lỗi thì dùng bản JavaScript dự phòng
  let analyzeSeq = 0;
  async function analyzeWithPython() {
    const seq = ++analyzeSeq;
    state.py = null;
    const readyAt = performance.now() + 1300;
    let result = null;
    try {
      const loans = state.loans.filter((l) => l._isValid && !isPaid(l)).map((l) => ({
        ...Object.fromEntries(Object.entries(l).filter(([k]) => !k.startsWith('_'))),
        remaining_terms: Number(l.remaining_terms ?? 1),
      }));
      const res = await fetch('/api/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loans, as_of_date: todayIso() }),
      });
      if (res.ok) result = await res.json();
    } catch { /* dự phòng */ }
    await new Promise((done) => setTimeout(done, Math.max(0, readyAt - performance.now())));
    if (seq !== analyzeSeq) return;
    state.py = result;
    $('engineInfo').textContent = result ? 'Thuật toán: Python (Flask)' : 'Thuật toán: JavaScript dự phòng';
    if (!result) return; // dữ liệu JavaScript đã hiển thị sẵn
    document.body.classList.add('quiet');
    renderAll();
    Object.values(window.Chart?.instances || {}).forEach((c) => { c.stop(); c.update('none'); });
  }
  const rankMap = (ids) => new Map(ids.map((id, i) => [id, i]));

  function commit() {
    store.set(`bnpl_loans_${state.mode}`, state.rawLoans);
    state.hasSessionEdits = true;
    derive();
    renderAll();
  }
  const daysLeft = (l) => Math.round((new Date(`${l.due_date}T00:00:00`) - new Date().setHours(0, 0, 0, 0)) / 864e5);

  let undoTimer;
  function offerUndo(message) {
    const before = JSON.stringify(state.rawLoans);
    const mode = state.mode;
    document.getElementById('undoBar')?.remove();
    clearTimeout(undoTimer);
    const bar = Object.assign(document.createElement('div'), { id: 'undoBar' });
    bar.setAttribute('role', 'status');
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-outline', textContent: 'Hoàn tác' });
    btn.addEventListener('click', () => {
      bar.remove();
      if (state.mode !== mode) return;
      state.rawLoans = JSON.parse(before);
      commit();
      toast('Đã hoàn tác.', 'success');
    });
    bar.append(Object.assign(document.createElement('span'), { textContent: message }), btn);
    document.body.appendChild(bar);
    undoTimer = setTimeout(() => bar.remove(), 8000);
  }

  function markPaid(id) {
    const l = state.rawLoans.find((x) => x.id === id);
    if (!l || isPaid(l)) return;
    const due = parseDateSafe(l.due_date) || new Date();
    offerUndo(`Đã ghi nhận thanh toán ${id}.`);
    l.anchor_day = l.anchor_day || due.getDate();
    l.remaining_terms = Math.max(0, Number(l.remaining_terms ?? 1) - 1);
    l.principal_amount = l.remaining_terms ? Math.max(0, Number(l.principal_amount) - Number(l.monthly_payment)) : 0;
    l.due_date = isoLocal(addMonths(due, 1, l.anchor_day));
    l.overdue_periods = Math.max(0, Number(l.overdue_periods || 0) - 1);
    l.is_overdue = l.overdue_periods > 0;
    toast(l.remaining_terms ? `Đã trả 1 kỳ của ${id}.` : `Đã tất toán ${id}.`, 'success');
    commit();
    if (!l.remaining_terms) confetti();
  }

  // Pháo giấy khi tất toán một khoản nợ
  function confetti() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const colors = ['#c06be4', '#ec4899', '#f59e0b', '#10b981', '#6366f1'];
    for (let i = 0; i < 70; i++) {
      const bit = document.createElement('i');
      bit.className = 'confetti';
      bit.style.cssText = `left:${Math.random() * 100}vw;background:${colors[i % 5]};animation-delay:${Math.random() * 0.4}s;--dx:${Math.random() * 200 - 100}px`;
      document.body.appendChild(bit);
      setTimeout(() => bit.remove(), 2400);
    }
  }

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtVnd(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0\u00a0đ';
    return new Intl.NumberFormat('vi-VN').format(Math.round(num)) + '\u00a0đ';
  }

  function fmtShortVnd(n) {
    const num = Number(n || 0);
    if (num >= 1_000_000_000) return (num / 1_000_000_000).toFixed(2).replace(/\.00$/, '') + ' tỷ';
    if (num >= 1_000_000) return (num / 1_000_000).toFixed(1).replace(/\.0$/, '') + ' tr';
    if (num >= 1_000) return Math.round(num / 1_000) + 'k';
    return String(Math.round(num));
  }

  function parseDateSafe(str) {
    if (!str) return null;
    const d = new Date(String(str).includes('T') ? str : `${str}T00:00:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function toast(message, type = 'info') {
    const box = $('toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(16px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function animateValue(el, target, isCurrency = false) {
    if (!el) return;
    const end = Number(target || 0);
    const duration = 520;
    const from = Number(el.dataset.value || 0);
    el.dataset.value = end;
    if (from === end) { el.textContent = isCurrency ? fmtVnd(end) : String(Math.round(end)); return; }
    const startTime = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = from + (end - from) * eased;
      el.textContent = isCurrency ? fmtVnd(val) : String(Math.round(val));
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = isCurrency ? fmtVnd(end) : String(Math.round(end));
    };
    requestAnimationFrame(step);
  }

  /* ---------- ALGORITHMS (Mirror backend logic for fallback) ---------- */
  function validateLoan(item) {
    const errs = [];
    const principal = Number(item.principal_amount);
    const payment = Number(item.monthly_payment);
    const income = Number(item.monthly_income_vnd);
    const overduePeriods = Number(item.overdue_periods ?? 0);
    if (!Number.isFinite(principal) || principal <= 0) errs.push('Dư nợ gốc <= 0');
    if (!Number.isFinite(payment) || payment <= 0) errs.push('Số tiền trả/tháng <= 0');
    if (!Number.isFinite(income) || income <= 0) errs.push('Thu nhập/tháng <= 0');
    if (!Number.isFinite(overduePeriods) || overduePeriods < 0) errs.push('Kỳ quá hạn âm');
    return errs;
  }

  // Số kỳ đang trễ: lấy số lớn hơn giữa dữ liệu khai báo và số ngày hạn đã trôi qua
  function overdueCount(l) {
    if (!isOverdue(l)) return 0;
    const base = parseDateSafe(l.due_date);
    const terms = Number(l.remaining_terms ?? l.total_terms ?? 3);
    let past = 0;
    while (base && past < terms && isoLocal(addMonths(base, past, l.anchor_day)) < todayIso()) past++;
    return Math.min(terms, Math.max(1, past, Number(l.overdue_periods) || 0));
  }

  function estimateLateFee(item) {
    if (isPaid(item)) return 0;
    const fixed = Number(item.late_fee_fixed || 0);
    const payment = Number(item.monthly_payment || 0);
    const rate = Number(item.late_fee_rate ?? 0.05);
    const periods = Math.max(1, overdueCount(item));
    return (fixed + payment * rate) * periods;
  }

  function classifyLoan(item, totalDti) {
    const errs = isPaid(item) ? [] : validateLoan(item);
    const income = Number(item.monthly_income_vnd || 0);
    const payment = Number(item.monthly_payment || 0);
    const dti = totalDti ?? (income > 0 && Number.isFinite(payment) ? (payment / income) * 100 : null);
    if (isPaid(item)) return { isValid: true, errs: [], dti: null, level: 'green', label: 'Đã tất toán', statusText: 'Đã tất toán' };
    if (errs.length > 0) {
      return { isValid: false, errs, dti, level: 'invalid', label: 'Dữ liệu lỗi', statusText: 'Bất thường' };
    }
    if (item.is_overdue) {
      return { isValid: true, errs: [], dti, level: 'red', label: 'Quá hạn', statusText: 'Quá hạn' };
    }
    if (dti !== null && dti > 50) {
      return { isValid: true, errs: [], dti, level: 'red', label: 'Báo động đỏ (>50%)', statusText: 'Trong hạn' };
    }
    if (dti !== null && dti > 30) {
      return { isValid: true, errs: [], dti, level: 'yellow', label: 'Cảnh báo (>30%)', statusText: 'Trong hạn' };
    }
    return { isValid: true, errs: [], dti, level: 'green', label: 'An toàn', statusText: 'Trong hạn' };
  }

  function enrichLoan(raw, totalDti) {
    const item = { ...raw, is_overdue: isOverdue(raw) };
    const meta = classifyLoan(item, totalDti);
    return {
      ...item,
      // Bỏ tiền tố lặp lại "Khoản BNPL - " khỏi tên hiển thị
      item_name: String(item.item_name || '').replace(/^\s*Khoản BNPL\s*[-–:]\s*/i, ''),
      category: item.category || 'Khác',
      platform: item.platform || 'Khác',
      _isValid: meta.isValid,
      _errs: meta.errs,
      _dti: meta.dti,
      _riskLevel: meta.level,
      _riskLabel: meta.label,
      _statusText: meta.statusText,
      _lateFee: Math.round(estimateLateFee(item)),
      _dueTs: parseDateSafe(item.due_date)?.getTime() ?? Number.MAX_SAFE_INTEGER,
    };
  }

  // Merge Sort implementation (consistent with backend Merge Sort module)
  function mergeSort(arr, compareFn) {
    if (arr.length <= 1) return arr.slice();
    const mid = Math.floor(arr.length / 2);
    const left = mergeSort(arr.slice(0, mid), compareFn);
    const right = mergeSort(arr.slice(mid), compareFn);
    const out = [];
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      if (compareFn(left[i], right[j]) <= 0) out.push(left[i++]);
      else out.push(right[j++]);
    }
    return out.concat(left.slice(i), right.slice(j));
  }

  // Min-Heap Priority Queue implementation (mirrors Python heapq reminder queue)
  class MinHeap {
    constructor(compare) {
      this.data = [];
      this.compare = compare;
    }
    push(val) {
      this.data.push(val);
      this._up(this.data.length - 1);
    }
    pop() {
      if (!this.data.length) return null;
      const top = this.data[0];
      const last = this.data.pop();
      if (this.data.length) {
        this.data[0] = last;
        this._down(0);
      }
      return top;
    }
    _up(i) {
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.compare(this.data[i], this.data[p]) >= 0) break;
        [this.data[i], this.data[p]] = [this.data[p], this.data[i]];
        i = p;
      }
    }
    _down(i) {
      const n = this.data.length;
      while (true) {
        let best = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && this.compare(this.data[l], this.data[best]) < 0) best = l;
        if (r < n && this.compare(this.data[r], this.data[best]) < 0) best = r;
        if (best === i) break;
        [this.data[i], this.data[best]] = [this.data[best], this.data[i]];
        i = best;
      }
    }
    get size() { return this.data.length; }
  }

  function buildPriorityAlerts(loans) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const msDay = 86400000;

    const heap = new MinHeap((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.dueTs !== b.dueTs) return a.dueTs - b.dueTs;
      return b.monthly - a.monthly;
    });

    loans.filter((l) => !isPaid(l)).forEach((l) => {
      const dueDate = parseDateSafe(l.due_date);
      const diffDays = dueDate ? Math.round((dueDate.getTime() - today.getTime()) / msDay) : 999;

      if (!l._isValid) {
        heap.push({
          loan: l,
          priority: 3,
          category: 'invalid',
          badgeLevel: 'purple',
          statusLabel: 'Dữ liệu lỗi',
          riskLabel: l._errs[0] || 'Bất thường',
          dueTs: l._dueTs,
          monthly: Number(l.monthly_payment || 0),
          diffDays,
        });
      } else if (l.is_overdue) {
        heap.push({
          loan: l,
          priority: 0,
          category: 'overdue',
          badgeLevel: 'red',
          statusLabel: 'Quá hạn',
          riskLabel: `Trễ ${Math.max(1, overdueCount(l))} kỳ`,
          dueTs: l._dueTs,
          monthly: Number(l.monthly_payment || 0),
          diffDays,
        });
      } else if (diffDays <= 14) {
        heap.push({
          loan: l,
          priority: 1,
          category: 'upcoming',
          badgeLevel: 'yellow',
          statusLabel: diffDays < 0 ? 'Đến hạn' : diffDays === 0 ? 'Hôm nay' : `Còn ${diffDays} ngày`,
          riskLabel: l._riskLabel,
          dueTs: l._dueTs,
          monthly: Number(l.monthly_payment || 0),
          diffDays,
        });
      } else if (l._dti !== null && l._dti > 30) {
        heap.push({
          loan: l,
          priority: l._dti > 50 ? 2 : 4,
          category: 'dti',
          badgeLevel: l._dti > 50 ? 'red' : 'yellow',
          statusLabel: l._dti > 50 ? 'DTI báo động' : 'DTI cảnh báo',
          riskLabel: `DTI ${l._dti.toFixed(1)}%`,
          dueTs: l._dueTs,
          monthly: Number(l.monthly_payment || 0),
          diffDays,
        });
      }
    });

    const sorted = [];
    while (heap.size > 0) sorted.push(heap.pop());
    if (state.py) {
      const rank = rankMap(state.py.heap_order);
      sorted.sort((a, b) => a.priority - b.priority || (rank.get(a.loan.id) ?? 1e9) - (rank.get(b.loan.id) ?? 1e9));
    }
    return sorted;
  }

  function computeAnalytics() {
    const valid = state.loans.filter((l) => l._isValid && !isPaid(l));
    const invalid = state.loans.filter((l) => !l._isValid);
    const overdue = valid.filter((l) => l.is_overdue);
    const byPlatform = {};
    const byCategory = {};

    valid.forEach((l) => {
      const p = l.platform || 'Khác';
      if (!byPlatform[p]) byPlatform[p] = { principal: 0, count: 0, overdue: 0, dtiSum: 0, dtiCount: 0 };
      byPlatform[p].principal += Number(l.principal_amount || 0);
      byPlatform[p].count += 1;
      if (l.is_overdue) byPlatform[p].overdue += 1;
      if (l._dti !== null) {
        byPlatform[p].dtiSum += l._dti;
        byPlatform[p].dtiCount += 1;
      }

      const c = l.category || 'Khác';
      if (!byCategory[c]) byCategory[c] = { principal: 0, count: 0 };
      byCategory[c].principal += Number(l.principal_amount || 0);
      byCategory[c].count += 1;
    });

    if (state.py) {
      [[byPlatform, state.py.by_platform], [byCategory, state.py.by_category]].forEach(([local, remote]) => {
        remote.labels.forEach((name, i) => {
          if (local[name]) Object.assign(local[name], { principal: remote.values[i], count: remote.counts[i] });
        });
      });
    }

    const totalPrincipal = valid.reduce((s, l) => s + Number(l.principal_amount || 0), 0);
    const totalMonthly = valid.reduce((s, l) => s + Number(l.monthly_payment || 0), 0);
    const totalLateFee = valid.reduce((s, l) => s + (l.is_overdue ? Number(l._lateFee || 0) : 0), 0);

    const riskCounts = {
      green: valid.filter((l) => !l.is_overdue && l._dti !== null && l._dti <= 30).length,
      yellow: valid.filter((l) => !l.is_overdue && l._dti !== null && l._dti > 30 && l._dti <= 50).length,
      redDti: valid.filter((l) => !l.is_overdue && l._dti !== null && l._dti > 50).length,
      overdue: overdue.length,
      invalid: invalid.length,
    };

    return {
      valid,
      invalid,
      overdue,
      byPlatform,
      byCategory,
      totalPrincipal,
      totalMonthly,
      totalLateFee,
      riskCounts,
      alerts: buildPriorityAlerts(state.loans),
    };
  }

  function simulateLocal(payload) {
    const payment = Math.max(0, Number(payload.monthly_payment || 0));
    const income = Math.max(0, Number(payload.monthly_income_vnd || 0));
    const fixedFee = Number(payload.late_fee_fixed ?? 30000);
    const rate = Number(payload.late_fee_rate ?? 0.05);
    const periods = Math.max(1, Math.min(36, Math.floor(Number(payload.periods || 3))));
    const compound = String(payload.compound) !== 'false';

    const dti = income > 0 ? ((payment + Number(payload.existing_monthly_payment || 0)) / income) * 100 : null;
    let riskLevel = 'green';
    let riskLabel = 'An toàn';
    if (dti === null || dti > 50) {
      riskLevel = 'red';
      riskLabel = dti === null ? 'Dữ liệu lỗi' : 'Báo động đỏ (>50%)';
    } else if (dti > 30) {
      riskLevel = 'yellow';
      riskLabel = 'Cảnh báo (>30%)';
    }

    let running = 0;
    let principal = 0;
    let totalPenalty = 0;
    const breakdown = [];
    for (let p = 1; p <= periods; p++) {
      principal += payment;
      const fee = fixedFee + (compound ? running + payment : principal) * rate;
      totalPenalty += fee;
      running = principal + totalPenalty;
      breakdown.push({ period: p, fee: Math.round(fee), cumulativePenalty: Math.round(totalPenalty), balanceAfter: Math.round(running) });
    }

    let advice = 'Khoản trả hàng tháng nằm trong ngưỡng an toàn (DTI ≤ 30%). Duy trì lịch thanh toán đúng hạn để tránh phí phạt.';
    if (riskLevel === 'yellow') {
      advice = 'Áp lực trả nợ ở mức cảnh báo (30% < DTI ≤ 50%). Hạn chế phát sinh đơn BNPL mới và đặt nhắc lịch trước 3–5 ngày.';
    } else if (riskLevel === 'red') {
      advice = 'DTI vượt 50% — nguy cơ trễ hạn cao. Nên ưu tiên tất toán khoản có phí phạt cao nhất và tránh gia tăng dư nợ mới.';
    }

    return {
      source: 'local',
      risk: { level: riskLevel, label: riskLabel, dti_percent: dti === null ? null : Number(dti.toFixed(1)) },
      payment,
      periods,
      compound,
      totalPenalty: Math.round(totalPenalty),
      totalPayable: Math.round(running),
      breakdown,
      advice,
    };
  }

  async function runSimulation(input) {
    const others = state.mode === 'personal'
      ? state.loans.filter((l) => l._isValid && !isPaid(l) && l.id !== input.id).reduce((s, l) => s + Number(l.monthly_payment), 0)
      : 0;
    const payload = { ...input, existing_monthly_payment: others };
    try {
      const res = await fetch('/api/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          compound: String(payload.compound) !== 'false',
        }),
      });
      if (!res.ok) throw new Error('API simulate failed');
      const data = await res.json();
      const local = simulateLocal(payload);
      return {
        ...local,
        source: 'api',
        risk: data.risk || local.risk,
        totalPenalty: Math.round(Number(data.simulation?.total_penalty ?? local.totalPenalty)),
        totalPayable: Math.round(Number(data.simulation?.total_payable ?? local.totalPayable)),
        breakdown: data.simulation?.schedule?.map((r) => ({ period: r.period, fee: r.period_penalty, cumulativePenalty: r.cumulative_penalty, balanceAfter: r.total_payable })) || local.breakdown,
      };
    } catch {
      return simulateLocal(payload);
    }
  }

  /* ---------- RENDER HELPERS ---------- */
  // Logo nền tảng: thay file trong public/logos/ để đổi ảnh
  const PLATFORM_LOGOS = ['spaylater', 'kredivo', 'momo', 'fundiin'];
  function platformLogo(name) {
    const key = String(name || '').trim().toLowerCase();
    return PLATFORM_LOGOS.includes(key) ? `<img class="pf-logo" src="/logos/${key}.png" alt="" width="20" height="20">` : '';
  }
  window.bnplPlatformLogo = platformLogo;

  function renderPlatformPill(platform) {
    const color = PLATFORM_COLORS[platform] || PLATFORM_COLORS.Khác;
    return `<span class="plat-pill">${platformLogo(platform) || `<span class="dot" style="background:${color}"></span>`}${escapeHtml(platform)}</span>`;
  }

  function renderStatusBadge(level, text) {
    const cls = ['red', 'yellow', 'green', 'purple'].includes(level) ? level : 'neutral';
    return `<span class="badge ${cls}">${escapeHtml(text)}</span>`;
  }

  function renderChartDestroy(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      delete state.charts[key];
    }
  }

  function setStatusUI() {
    const pill = $('statusPill');
    const txt = $('statusText');
    const sideDot = $('sidebarStatusDot');
    const sideTitle = $('sidebarStatusTitle');
    const sideSub = $('sidebarStatusSub');
    const fallbackBanner = $('fallbackBanner');
    const reportSrc = $('reportSourceStatus');

    const dots = pill.querySelector('.status-dot');
    dots.className = 'status-dot';
    sideDot.className = 'status-dot';

    if (state.dataSource === 'json') {
      dots.classList.add('api');
      sideDot.classList.add('api');
      txt.textContent = state.mode === 'personal' ? 'Dữ liệu của bạn' : 'Dữ liệu kiểm thử';
      sideTitle.textContent = 'Đã tải dữ liệu';
      sideSub.textContent = state.mode === 'personal' ? 'Lưu trên trình duyệt này' : 'sample_data.json';
      fallbackBanner.hidden = true;
      reportSrc.textContent = `Nguồn dữ liệu: ${state.mode === 'personal' ? 'khoản nợ của bạn' : 'sample_data.json'}`;
    } else {
      dots.classList.add('error');
      sideDot.classList.add('error');
      txt.textContent = 'Lỗi dữ liệu';
      sideTitle.textContent = 'Mất kết nối';
      sideSub.textContent = 'Kiểm tra sample_data.json';
      reportSrc.textContent = 'Nguồn dữ liệu: Không tải được';
    }
  }

  /* ---------- RENDER VIEWS ---------- */
  function renderOverview(analytics) {
    $('heroSummaryText').textContent =
      `Hiện ghi nhận ${analytics.valid.length} khoản hợp lệ, ${analytics.overdue.length} khoản quá hạn và ${analytics.invalid.length} bản ghi cần kiểm tra dữ liệu.`;

    animateValue($('kpiTotal'), state.loans.length, false);
    animateValue($('kpiOverdue'), analytics.overdue.length, false);
    animateValue($('kpiInvalid'), analytics.invalid.length, false);
    animateValue($('kpiPrincipal'), analytics.totalPrincipal, true);

    const overduePct = analytics.valid.length ? ((analytics.overdue.length / analytics.valid.length) * 100).toFixed(1) : '0.0';
    $('kpiTotalSub').textContent = `${analytics.valid.length} hợp lệ • ${state.hasSessionEdits ? 'có chỉnh sửa phiên' : 'bản gốc'}`;
    $('kpiOverdueSub').textContent = `Chiếm ${overduePct}% tổng số khoản hợp lệ`;
    $('kpiPlatformCount').textContent = `Phân bổ trên ${Object.keys(analytics.byPlatform).length} nền tảng BNPL`;

    // Platform entries sorted desc by principal
    const entries = Object.entries(analytics.byPlatform).sort((a, b) => b[1].principal - a[1].principal);
    const labels = entries.map(([k]) => k);
    const barValues = entries.map(([, v]) => (state.chartMetric === 'count' ? v.count : v.principal));
    const colors = labels.map((l) => PLATFORM_COLORS[l] || PLATFORM_COLORS.Khác);

    // Bar chart
    if (typeof Chart !== 'undefined') {
      $('platformBarFallback').hidden = true;
      $('platformBarWrap').hidden = false;
      renderChartDestroy('platformBar');
      const ctx = $('platformBarChart').getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, 0, 260);
      grad.addColorStop(0, '#5b4fc4');
      grad.addColorStop(1, '#b98ae6');
      state.charts.platformBar = new Chart(ctx, {
        type: 'bar',
        data: {
          labels,
          datasets: [{
            label: state.chartMetric === 'count' ? 'Số khoản' : 'Tổng dư nợ (VNĐ)',
            data: barValues,
            backgroundColor: state.chartMetric === 'count' ? '#ec4899' : grad,
            borderRadius: 10,
            borderSkipped: false,
            maxBarThickness: 56,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 600 },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: '#ec4899',
              padding: 11,
              cornerRadius: 10,
              callbacks: {
                label: (c) => state.chartMetric === 'count' ? `${c.raw} khoản` : fmtVnd(c.raw),
              },
            },
          },
          scales: {
            x: { grid: { display: false }, ticks: { font: { family: 'Be Vietnam Pro', weight: '600' }, color: '#c3c7e0' } },
            y: {
              beginAtZero: true,
              grid: { color: '#282d4f' },
              ticks: {
                color: '#949abd',
                font: { family: 'Be Vietnam Pro', size: 11 },
                callback: (v) => (state.chartMetric === 'count' ? v : fmtShortVnd(v)),
              },
            },
          },
        },
      });
    } else {
      $('platformBarWrap').hidden = true;
      $('platformBarFallback').hidden = false;
      const maxVal = Math.max(1, ...barValues);
      $('platformBarFallback').innerHTML = entries.map(([name, v]) => {
        const val = state.chartMetric === 'count' ? v.count : v.principal;
        const pct = ((val / maxVal) * 100).toFixed(1);
        return `
          <div class="prog-row">
            <div class="prog-meta">
              <span class="prog-name">${platformLogo(name) || `<span class="prog-dot" style="background:${PLATFORM_COLORS[name] || '#5b4fc4'}"></span>`}${escapeHtml(name)}</span>
              <span class="prog-val">${state.chartMetric === 'count' ? val + ' khoản' : fmtVnd(val)}</span>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${PLATFORM_COLORS[name] || '#5b4fc4'}"></div></div>
          </div>`;
      }).join('');
    }

    // Donut chart
    $('platformDonutTotal').textContent = fmtShortVnd(analytics.totalPrincipal);
    if (typeof Chart !== 'undefined') {
      renderChartDestroy('platformDonut');
      state.charts.platformDonut = new Chart($('platformDonutChart').getContext('2d'), {
        type: 'doughnut',
        data: {
          labels,
          datasets: [{
            data: entries.map(([, v]) => v.principal),
            backgroundColor: colors,
            borderWidth: 3,
            borderColor: '#14172b',
            hoverOffset: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '70%',
          animation: { duration: 650 },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: '#ec4899',
              padding: 10,
              cornerRadius: 10,
              callbacks: {
                label: (c) => {
                  const pct = analytics.totalPrincipal ? ((c.raw / analytics.totalPrincipal) * 100).toFixed(1) : '0';
                  return `${c.label}: ${fmtVnd(c.raw)} (${pct}%)`;
                },
              },
            },
          },
        },
      });
    }

    $('platformProgressList').innerHTML = entries.map(([name, v]) => {
      const pct = analytics.totalPrincipal ? (v.principal / analytics.totalPrincipal) * 100 : 0;
      const color = PLATFORM_COLORS[name] || '#5b4fc4';
      return `
        <div class="prog-row">
          <div class="prog-meta">
            <span class="prog-name">${platformLogo(name) || `<span class="prog-dot" style="background:${color}"></span>`}${escapeHtml(name)}</span>
            <span class="prog-val">${fmtVnd(v.principal)} <span style="color:#949abd;font-weight:500">(${pct.toFixed(1)}%)</span></span>
          </div>
          <div class="prog-track"><div class="prog-fill" style="width:${pct.toFixed(1)}%;background:${color}"></div></div>
        </div>`;
    }).join('');

    // Alerts widget (top 5)
    $('overviewAlertsList').innerHTML = analytics.alerts.slice(0, 5).map(renderAlertItemHtml).join('') ||
      '<div class="empty-state compact-empty"><p>Không có cảnh báo nào cần chú ý.</p></div>';

    // Top 5 high principal loans
    const topLoans = mergeSort(analytics.valid, (a, b) => Number(b.principal_amount) - Number(a.principal_amount)).slice(0, 5);
    $('overviewRecentRows').innerHTML = topLoans.map((l) => `
      <tr>
        <td class="code-cell">${escapeHtml(l.id)}</td>
        <td>${renderPlatformPill(l.platform)}</td>
        <td class="num">${fmtVnd(l.principal_amount)}</td>
        <td class="num">${l._dti === null ? '-' : l._dti.toFixed(1) + '%'}</td>
        <td>${renderStatusBadge(l._riskLevel, l._riskLabel)}</td>
      </tr>`).join('');
  }

  function renderAlertItemHtml(a) {
    const l = a.loan;
    const iconName = a.category === 'overdue' ? 'alert-octagon' : a.category === 'invalid' ? 'shield-x' : a.category === 'upcoming' ? 'clock' : 'trending-up';
    return `
      <div class="alert-item ${a.badgeLevel}">
        <div class="alert-left">
          <div class="alert-marker ${a.badgeLevel}"><i data-lucide="${iconName}"></i></div>
          <div class="alert-info">
            <strong>
              ${escapeHtml(l.id)}
              ${renderPlatformPill(l.platform)}
              ${renderStatusBadge(a.badgeLevel, a.statusLabel)}
            </strong>
            <span>${escapeHtml(l.item_name || 'Khoản BNPL')} • Hạn: ${escapeHtml(l.due_date || 'Không rõ')} • ${escapeHtml(a.riskLabel)}</span>
          </div>
        </div>
        <div class="alert-right">
          <div class="alert-amount">${l._isValid ? fmtVnd(l.monthly_payment) : 'Dữ liệu lỗi'}</div>
          <div class="alert-mini-actions">
            <button class="row-btn" data-action="detail" data-id="${escapeHtml(l.id)}" title="Xem lịch trả nợ">
              <i data-lucide="eye"></i>
            </button>
            <button class="row-btn" data-action="sim" data-id="${escapeHtml(l.id)}" title="Mô phỏng phạt">
              <i data-lucide="calculator"></i>
            </button>
          </div>
        </div>
      </div>`;
  }

  function getFilteredLoans() {
    const q = $('tableSearch').value.trim().toLowerCase();
    const platform = $('platformFilter').value;
    const status = $('statusFilter').value;
    const risk = $('riskFilter').value;
    const sortBy = $('sortSelect').value;

    let list = state.loans.filter((l) => {
      if (!state.showInvalid && !l._isValid) return false;

      if (state.loanTab === 'overdue' && !l.is_overdue) return false;
      if (state.loanTab === 'warning' && (!l._isValid || (l._riskLevel !== 'yellow' && l._riskLevel !== 'red'))) return false;
      if (state.loanTab === 'safe' && l._riskLevel !== 'green') return false;
      if (state.loanTab === 'invalid' && l._isValid) return false;

      if (platform !== 'all' && l.platform !== platform) return false;
      if (status === 'overdue' && (!l._isValid || !l.is_overdue)) return false;
      if (status === 'ontime' && (!l._isValid || l.is_overdue)) return false;
      if (status === 'invalid' && l._isValid) return false;
      if (risk !== 'all' && l._riskLevel !== risk) return false;
      const due = $('dueFilter').value;
      if (due !== 'all' && !(!isPaid(l) && daysLeft(l) >= 0 && daysLeft(l) <= Number(due))) return false;

      if (q) {
        const hay = `${l.id} ${l.item_name} ${l.platform} ${l.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const comparators = {
      principal_desc: (a, b) => Number(b.principal_amount || 0) - Number(a.principal_amount || 0),
      principal_asc: (a, b) => Number(a.principal_amount || 0) - Number(b.principal_amount || 0),
      monthly_desc: (a, b) => Number(b.monthly_payment || 0) - Number(a.monthly_payment || 0),
      monthly_asc: (a, b) => Number(a.monthly_payment || 0) - Number(b.monthly_payment || 0),
      dti_asc: (a, b) => Number(a._dti ?? Infinity) - Number(b._dti ?? Infinity),
      due_desc: (a, b) => (Number.isFinite(b._dueTs) ? b._dueTs : -8.64e15) - (Number.isFinite(a._dueTs) ? a._dueTs : -8.64e15),
      late_fee_desc: (a, b) => Number(b._lateFee || 0) - Number(a._lateFee || 0),
      dti_desc: (a, b) => Number(b._dti ?? -1) - Number(a._dti ?? -1),
      due_asc: (a, b) => a._dueTs - b._dueTs,
    };

    const pyKey = { principal_desc: 'principal_amount', late_fee_desc: 'estimated_late_fee' }[sortBy];
    if (state.py && pyKey) {
      const rank = rankMap(state.py.sorted[pyKey]);
      return list.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
    }
    return mergeSort(list, comparators[sortBy] || comparators.principal_desc);
  }

  function setPageSize(value, save = true) {
    const v = ['auto', '10', '20', '50', 'all'].includes(value) ? value : '10';
    if (v === 'all') state.pageSize = Number.MAX_SAFE_INTEGER;
    else if (v === 'auto') state.pageSize = Math.max(5, Math.floor((window.innerHeight - 380) / 66));
    else state.pageSize = Number(v);
    $('tablePageSize').value = v;
    $('settingPageSize').value = v;
    if (save) {
      try { localStorage.setItem('bnpl_page_size', v); } catch { /* bỏ qua */ }
    }
    state.page = 1;
    if (state.activeView === 'loans') {
      renderLoansTable();
      refreshIcons();
    }
  }

  function renderLoansTable() {
    const filtered = getFilteredLoans();
    const total = filtered.length;
    const counts = {
      all: state.loans.length,
      overdue: state.loans.filter((l) => l.is_overdue).length,
      warning: state.loans.filter((l) => l._isValid && ['yellow', 'red'].includes(l._riskLevel)).length,
      safe: state.loans.filter((l) => l._riskLevel === 'green').length,
      invalid: state.loans.filter((l) => !l._isValid).length,
    };
    document.querySelectorAll('#loanTabs .tab-btn').forEach((b) => { b.dataset.count = counts[b.dataset.tab]; });
    const sort = $('sortSelect').value;
    document.querySelectorAll('#loansTable th[data-sort]').forEach((th) => {
      th.setAttribute('aria-sort', !th.dataset.sort.split(' ').includes(sort) ? 'none' : sort.endsWith('asc') ? 'ascending' : 'descending');
    });
    const totalPages = Math.max(1, Math.ceil(total / state.pageSize));
    if (state.page > totalPages) state.page = totalPages;

    const start = (state.page - 1) * state.pageSize;
    const pageItems = filtered.slice(start, start + state.pageSize);

    const tbody = $('loansTableBody');
    const empty = $('loansEmptyState');

    if (total === 0) {
      tbody.innerHTML = '';
      empty.hidden = false;
      $('tableCountInfo').textContent = 'Hiển thị 0 khoản nợ';
      $('paginationControls').innerHTML = '';
      return;
    }

    empty.hidden = true;
    tbody.innerHTML = pageItems.map((l) => `
      <tr>
        <td class="code-cell">${escapeHtml(l.id)}</td>
        <td class="name-cell">${escapeHtml(l.item_name || 'Khoản BNPL')}</td>
        <td>${renderPlatformPill(l.platform)}</td>
        <td>${escapeHtml(l.category || 'Khác')}</td>
        <td class="num">${fmtVnd(l.principal_amount)}</td>
        <td class="num">${fmtVnd(l.monthly_payment)}</td>
        <td class="num">${escapeHtml(l.due_date || '-')}</td>
        <td>${renderStatusBadge(l._isValid ? (l.is_overdue ? 'red' : 'green') : 'purple', l._statusText)}</td>
        <td>${renderStatusBadge(l._riskLevel, l._dti === null ? l._riskLabel : `${l._riskLabel} (${l._dti.toFixed(1)}%)`)}</td>
        <td class="text-right">
          <div class="row-actions">
            <button class="row-btn" data-action="detail" data-id="${escapeHtml(l.id)}" title="Xem chi tiết & lịch trả nợ"><i data-lucide="eye"></i></button>
            <button class="row-btn" data-action="paid" data-id="${escapeHtml(l.id)}" title="Đã thanh toán kỳ này"><i data-lucide="check"></i></button>
            <button class="row-btn" data-action="edit" data-id="${escapeHtml(l.id)}" title="Chỉnh sửa"><i data-lucide="pencil"></i></button>
            <button class="row-btn danger" data-action="delete" data-id="${escapeHtml(l.id)}" title="Xóa"><i data-lucide="trash-2"></i></button>
          </div>
        </td>
      </tr>`).join('');

    $('tableCountInfo').textContent = `Hiển thị ${start + 1}–${Math.min(start + pageItems.length, total)} trên tổng ${total} khoản nợ • Trả/tháng: ${fmtVnd(filtered.reduce((s, l) => s + (l._isValid && !isPaid(l) ? Number(l.monthly_payment) : 0), 0))}`;

    // Pagination buttons
    let pagHtml = `<button class="page-btn" data-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>‹</button>`;
    for (let p = 1; p <= totalPages; p++) {
      if (totalPages > 7 && p !== 1 && p !== totalPages && Math.abs(p - state.page) > 1) {
        if (p === 2 || p === totalPages - 1) pagHtml += '<span style="padding:0 4px;color:#9ca3af">…</span>';
        continue;
      }
      pagHtml += `<button class="page-btn ${p === state.page ? 'active' : ''}" data-page="${p}">${p}</button>`;
    }
    pagHtml += `<button class="page-btn" data-page="${state.page + 1}" ${state.page >= totalPages ? 'disabled' : ''}>›</button>`;
    $('paginationControls').innerHTML = pagHtml;
  }

  function renderPlatforms(analytics) {
    const entries = Object.entries(analytics.byPlatform).sort((a, b) => b[1].principal - a[1].principal);
    $('platformsGrid').innerHTML = entries.map(([name, v]) => {
      const share = analytics.totalPrincipal ? ((v.principal / analytics.totalPrincipal) * 100).toFixed(1) : '0.0';
      const avgDti = v.dtiCount ? (v.dtiSum / v.dtiCount).toFixed(1) : '0.0';
      const color = PLATFORM_COLORS[name] || '#5b4fc4';
      return `
        <button class="platform-card" type="button" data-filter-platform="${escapeHtml(name)}">
          <div class="platform-card-head">
            ${platformLogo(name) || `<span class="platform-card-icon" style="background:${color}">${escapeHtml(name[0])}</span>`}
            <span class="badge neutral no-dot">${share}% tỷ trọng</span>
          </div>
          <div style="font-size:13px;font-weight:700;color:#c3c7e0;margin-bottom:4px">${escapeHtml(name)}</div>
          <strong>${fmtVnd(v.principal)}</strong>
          <div class="platform-card-stats">
            <div>Số khoản<b>${v.count}</b></div>
            <div>Quá hạn<b style="color:${v.overdue ? '#fda4af' : '#5eead4'}">${v.overdue}</b></div>
            <div>DTI TB<b>${avgDti}%</b></div>
            <div>Lọc bảng<b style="color:#5b4fc4">Mở →</b></div>
          </div>
        </button>`;
    }).join('');

    if (typeof Chart !== 'undefined') {
      $('platformsCompareFallback').hidden = true;
      renderChartDestroy('platformsCompare');
      state.charts.platformsCompare = new Chart($('platformsCompareChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: entries.map(([k]) => k),
          datasets: [
            {
              label: 'Tổng dư nợ (triệu VNĐ)',
              data: entries.map(([, v]) => Number((v.principal / 1_000_000).toFixed(2))),
              backgroundColor: '#5b4fc4',
              borderRadius: 8,
            },
            {
              label: 'Số khoản quá hạn',
              yAxisID: 'y1',
              data: entries.map(([, v]) => v.overdue),
              backgroundColor: '#ec4899',
              borderRadius: 8,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            tooltip: {
              backgroundColor: '#ec4899',
              callbacks: {
                label: (c) => c.datasetIndex === 0 ? `${c.raw} triệu đ` : `${c.raw} khoản quá hạn`,
              },
            },
          },
          scales: {
            x: { grid: { display: false } },
            y: { beginAtZero: true, grid: { color: '#282d4f' } },
            y1: { beginAtZero: true, position: 'right', grid: { display: false }, ticks: { precision: 0 } },
          },
        },
      });
    }
  }

  function renderAlerts(analytics) {
    const overdueCount = analytics.alerts.filter((a) => a.category === 'overdue').length;
    const upcomingCount = analytics.alerts.filter((a) => a.category === 'upcoming').length;
    const dtiCount = analytics.alerts.filter((a) => a.category === 'dti').length;
    const invalidCount = analytics.alerts.filter((a) => a.category === 'invalid').length;

    $('alertsSummaryBadges').innerHTML = `
      <span class="badge red">Quá hạn: ${overdueCount}</span>
      <span class="badge yellow">Sắp đến hạn: ${upcomingCount}</span>
      <span class="badge neutral">DTI cao: ${dtiCount}</span>
      <span class="badge purple">Dữ liệu bất thường: ${invalidCount}</span>`;

    const list = state.alertFilter === 'all'
      ? analytics.alerts
      : analytics.alerts.filter((a) => a.category === state.alertFilter);

    $('alertsFullList').innerHTML = list.map(renderAlertItemHtml).join('') ||
      '<div class="empty-state compact-empty"><h4>Không có cảnh báo ở nhóm này</h4><p>Tình hình thanh toán đang ổn định.</p></div>';
  }

  function renderRisk(analytics) {
    const rc = analytics.riskCounts;
    const avgDti = (() => {
      const ds = analytics.valid.map((l) => l._dti).filter((x) => x !== null);
      return ds.length ? (ds.reduce((s, x) => s + x, 0) / ds.length).toFixed(1) : '0.0';
    })();

    $('riskSummaryStats').innerHTML = `
      <article class="kpi-card">
        <div class="kpi-top"><span class="kpi-icon green"><i data-lucide="shield-check"></i></span></div>
        <div class="kpi-label">Khoản an toàn (≤30% DTI)</div>
        <div class="kpi-value">${rc.green}</div>
        <div class="kpi-foot">Không bị quá hạn</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-top"><span class="kpi-icon amber"><i data-lucide="gauge"></i></span></div>
        <div class="kpi-label">DTI trung bình hợp lệ</div>
        <div class="kpi-value">${avgDti}%</div>
        <div class="kpi-foot">Tỷ lệ trả nợ / thu nhập</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-top"><span class="kpi-icon red"><i data-lucide="flame"></i></span></div>
        <div class="kpi-label">Tổng phí phạt ước tính</div>
        <div class="kpi-value danger-text">${fmtVnd(analytics.totalLateFee)}</div>
        <div class="kpi-foot">Cộng dồn từ ${analytics.overdue.length} khoản quá hạn</div>
      </article>`;

    if (typeof Chart !== 'undefined') {
      renderChartDestroy('riskDist');
      state.charts.riskDist = new Chart($('riskDistributionChart').getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: ['An toàn (≤30%)', 'Cảnh báo (30–50%)', 'Báo động đỏ (>50%)', 'Quá hạn', 'Dữ liệu lỗi'],
          datasets: [{
            data: [rc.green, rc.yellow, rc.redDti, rc.overdue, rc.invalid],
            backgroundColor: ['#10b981', '#f59e0b', '#5b4fc4', '#ef4444', '#7c3aed'],
            borderWidth: 3,
            borderColor: '#14172b',
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '60%',
          plugins: {
            legend: { position: 'bottom', labels: { font: { family: 'Be Vietnam Pro', size: 12 } } },
          },
        },
      });

      const cats = Object.entries(analytics.byCategory).sort((a, b) => b[1].principal - a[1].principal);
      $('categoryBarFallback').hidden = true;
      renderChartDestroy('catBar');
      state.charts.catBar = new Chart($('categoryBarChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: cats.map(([k]) => k),
          datasets: [{
            label: 'Tổng dư nợ (VNĐ)',
            data: cats.map(([, v]) => v.principal),
            backgroundColor: '#ec4899',
            borderRadius: 8,
            maxBarThickness: 40,
          }],
        },
        options: {
          indexAxis: 'y',
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: (c) => fmtVnd(c.raw) } },
          },
          scales: {
            x: { grid: { color: '#282d4f' }, ticks: { callback: (v) => fmtShortVnd(v) } },
            y: { grid: { display: false } },
          },
        },
      });
    }

    const topDti = mergeSort(
      analytics.valid.filter((l) => l._dti !== null),
      (a, b) => b._dti - a._dti
    ).slice(0, 8);

    $('topRiskRows').innerHTML = topDti.map((l) => `
      <tr>
        <td class="code-cell">${escapeHtml(l.id)}</td>
        <td class="name-cell">${escapeHtml(l.item_name)}</td>
        <td>${renderPlatformPill(l.platform)}</td>
        <td class="num">${fmtVnd(l.monthly_payment)}</td>
        <td class="num">${fmtVnd(l.monthly_income_vnd)}</td>
        <td class="num">${l._dti.toFixed(1)}%</td>
        <td class="num">${fmtVnd(l._lateFee)}</td>
        <td>${renderStatusBadge(l._riskLevel, l._riskLabel)}</td>
      </tr>`).join('');
  }

  function renderReports(analytics) {
    $('reportSummaryGrid').innerHTML = `
      <div class="meta-chip"><span>Tổng khoản ghi nhận</span><strong>${state.loans.length}</strong></div>
      <div class="meta-chip"><span>Khoản hợp lệ / Lỗi</span><strong>${analytics.valid.length} / ${analytics.invalid.length}</strong></div>
      <div class="meta-chip"><span>Tổng dư nợ hợp lệ</span><strong>${fmtVnd(analytics.totalPrincipal)}</strong></div>
      <div class="meta-chip"><span>Tổng trả/tháng &amp; Phí phạt</span><strong>${fmtVnd(analytics.totalMonthly)} / ${fmtVnd(analytics.totalLateFee)}</strong></div>`;

    const platEntries = Object.entries(analytics.byPlatform).sort((a, b) => b[1].principal - a[1].principal);
    $('reportPlatformRows').innerHTML = platEntries.map(([name, v]) => `
      <tr>
        <td>${renderPlatformPill(name)}</td>
        <td class="num">${v.count}</td>
        <td class="num">${v.overdue}</td>
        <td class="num">${fmtVnd(v.principal)}</td>
        <td class="num">${analytics.totalPrincipal ? ((v.principal / analytics.totalPrincipal) * 100).toFixed(1) : '0.0'}%</td>
      </tr>`).join('');

    const catEntries = Object.entries(analytics.byCategory).sort((a, b) => b[1].principal - a[1].principal);
    $('reportCategoryRows').innerHTML = catEntries.map(([name, v]) => `
      <tr>
        <td style="font-weight:600">${escapeHtml(name)}</td>
        <td class="num">${v.count}</td>
        <td class="num">${fmtVnd(v.principal)}</td>
        <td class="num">${analytics.totalPrincipal ? ((v.principal / analytics.totalPrincipal) * 100).toFixed(1) : '0.0'}%</td>
      </tr>`).join('');
  }

  function renderNotifications(analytics) {
    const overdueCount = analytics.alerts.filter((a) => a.category === 'overdue').length;
    $('navLoanCount').textContent = state.loans.length;
    $('navAlertCount').textContent = overdueCount;
    const badge = $('notifBadge');
    if (overdueCount > 0) {
      badge.textContent = overdueCount > 9 ? '9+' : String(overdueCount);
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }

    $('notifList').innerHTML = analytics.alerts.slice(0, 6).map(renderAlertItemHtml).join('') ||
      '<div class="empty-state compact-empty"><p>Không có thông báo mới.</p></div>';
  }

  function renderGauge() {
    const personal = state.mode === 'personal';
    const text = $('dtiText');
    const fill = $('dtiFill');
    if (!personal) {
      const rows = state.loans.filter((l) => l._isValid && !isPaid(l));
      const avg = rows.length ? rows.reduce((t, l) => t + Number(l._dti), 0) / rows.length : 0;
      const red = rows.filter((l) => l._dti > 50).length;
      const warn = rows.filter((l) => l._dti > 30 && l._dti <= 50).length;
      const late = rows.filter((l) => l.is_overdue).length;
      text.innerHTML = `<strong>${avg.toFixed(1)}%</strong> tỷ lệ nợ trung bình của ${rows.length} người trong bộ kiểm thử. ${red} người trên 50%, ${warn} người từ 30–50%, ${late} khoản quá hạn.`;
      fill.style.width = `${Math.min(100, avg)}%`;
      fill.className = avg > 50 ? 'red' : avg > 30 ? 'yellow' : 'green';
      return;
    }
    const total = state.loans.filter((l) => l._isValid && !isPaid(l)).reduce((t, l) => t + Number(l.monthly_payment), 0);
    if (!(state.income > 0)) {
      text.textContent = 'Hãy nhập thu nhập lớn hơn 0 để tính tỷ lệ nợ.';
      fill.style.width = '0';
      return;
    }
    const pct = (total / state.income) * 100;
    const [level, label] = pct > 50 ? ['red', 'Báo động đỏ'] : pct > 30 ? ['yellow', 'Cảnh báo bẫy tiêu dùng'] : ['green', 'An toàn'];
    const overdue = state.loans.filter((l) => l._isValid && l.is_overdue).length;
    text.innerHTML = `<strong>${pct.toFixed(1)}%</strong> thu nhập dành để trả góp (${fmtVnd(total)}/tháng). ${overdue ? `Báo động đỏ: ${overdue} khoản quá hạn.` : label + '.'}`;
    fill.style.width = `${Math.min(100, pct)}%`;
    fill.className = overdue ? 'red' : level;
  }

  function renderAll() {
    renderDueBanner();
    setStatusUI();
    renderGauge();
    const analytics = computeAnalytics();
    renderNotifications(analytics);
    if (state.activeView === 'overview') renderOverview(analytics);
    if (state.activeView === 'loans') renderLoansTable();
    if (state.activeView === 'platforms') renderPlatforms(analytics);
    if (state.activeView === 'alerts') renderAlerts(analytics);
    if (state.activeView === 'risk') renderRisk(analytics);
    if (state.activeView === 'reports') renderReports(analytics);
    refreshIcons();
  }

  const BANNER_ICONS = {
    late: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
    soon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    safe: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path class="db-tick" pathLength="1" d="m8.5 12 2.5 2.5 4.5-5"/>',
  };

  function renderDueBanner() {
    let box = $('dueBanner');
    if (!box) {
      $('view-overview').insertAdjacentHTML('afterbegin', '<div id="dueBanner" role="status"><span class="db-icon" aria-hidden="true"></span><div class="db-text"><strong></strong><p></p></div><button class="btn btn-outline" type="button"></button></div>');
      box = $('dueBanner');
      box.querySelector('button').addEventListener('click', () => {
        const level = box.dataset.level;
        $('resetFiltersBtn').click();
        if (level === 'late') $('statusFilter').value = 'overdue';
        else if (level === 'soon') $('dueFilter').value = '7';
        else $('sortSelect').value = 'due_asc';
        switchView('loans');
      });
    }
    const open = state.loans.filter((l) => l._isValid && !isPaid(l));
    const late = open.filter((l) => l.is_overdue);
    const soon = open.filter((l) => !l.is_overdue && daysLeft(l) >= 0 && daysLeft(l) <= 7);
    const next = open.filter((l) => !l.is_overdue && daysLeft(l) >= 0).sort((x, y) => daysLeft(x) - daysLeft(y))[0];
    const sum = (list) => fmtVnd(list.reduce((t, l) => t + Number(l.monthly_payment), 0));
    const level = late.length ? 'late' : soon.length ? 'soon' : 'safe';
    const [title, note, action] = level === 'late' ? [`${late.length} khoản đã quá hạn`, `Cần trả ${sum(late)} để tránh phát sinh thêm phí phạt.`, 'Xử lý ngay']
      : level === 'soon' ? [`${soon.length} khoản sắp đến hạn`, `Tổng ${sum(soon)} trong 7 ngày tới.`, 'Xem các khoản này']
      : ['Không có khoản quá hạn', next ? `Kỳ gần nhất còn ${daysLeft(next)} ngày: ${next.item_name}, ${fmtVnd(next.monthly_payment)}.` : 'Hiện chưa có kỳ nào cần trả.', 'Xem lịch trả'];
    if (box.dataset.key === level + title + note) return; // không đổi thì không chạy lại hiệu ứng
    box.dataset.key = level + title + note;
    box.dataset.level = level;
    box.querySelector('.db-icon').innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${BANNER_ICONS[level]}</svg>`;
    box.querySelector('strong').textContent = title;
    box.querySelector('p').textContent = note;
    box.querySelector('button').textContent = action;
    box.querySelector('button').hidden = !open.length;
  }

  function switchView(view) {
    if (!VIEW_TITLES[view]) return;
    state.activeView = view;
    document.body.classList.remove('quiet');
    if (location.hash.slice(1) !== view && (location.hash || view !== 'overview')) history.pushState(null, '', `#${view}`);
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.hidden = sec.id !== `view-${view}`;
    });
    $('pageTitle').textContent = VIEW_TITLES[view];
    document.querySelector('.dti-bar').hidden = view === 'about' || view === 'guide';
    $('appShell').classList.remove('mobile-open');
    renderAll();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------- SIMULATOR RESULT UI ---------- */
  function renderSimResult(container, sim, item) {
    const breakdownRows = sim.breakdown.map((r) => `
      <tr>
        <td class="code-cell">Kỳ ${r.period}</td>
        <td class="num">${fmtVnd(r.fee)}</td>
        <td class="num">${fmtVnd(r.cumulativePenalty)}</td>
        <td class="num">${fmtVnd(r.balanceAfter)}</td>
      </tr>`).join('');

    container.innerHTML = `
      <div class="card-header" style="margin-bottom:10px">
        <div>
          <h3>Kết quả mô phỏng — ${escapeHtml(item.id || 'Khoản mới')}</h3>
          <p>${sim.source === 'api' ? 'Tính trực tiếp từ Flask /api/simulate' : 'Ước tính dự phòng trình duyệt (theo phí đã nhập)'}</p>
        </div>
        ${renderStatusBadge(sim.risk.level, `${sim.risk.label}${sim.risk.dti_percent !== null ? ' • ' + sim.risk.dti_percent + '%' : ''}`)}
      </div>
      <div class="sim-kpi-row">
        <div class="sim-mini-box"><span>Dư nợ gốc</span><strong>${fmtVnd(item.principal_amount)}</strong></div>
        <div class="sim-mini-box accent"><span>Phí phạt dự kiến (${sim.periods} kỳ)</span><strong>${fmtVnd(sim.totalPenalty)}</strong></div>
        <div class="sim-mini-box"><span>Tổng gốc dồn + phạt</span><strong>${fmtVnd(sim.totalPayable)}</strong></div>
      </div>
      <div class="table-scroll">
        <table class="data-table compact">
          <thead><tr><th>Kỳ trễ</th><th>Phí phát sinh</th><th>Phạt cộng dồn</th><th>Gốc dồn + phạt</th></tr></thead>
          <tbody>${breakdownRows}</tbody>
        </table>
      </div>
      <div class="sim-advice-box"><strong>Khuyến nghị:</strong> ${escapeHtml(sim.advice)}</div>`;
    container.hidden = false;
  }

  function readFormPayload(form) {
    const fd = new FormData(form);
    return {
      id: String(fd.get('id') || '').trim(),
      item_name: String(fd.get('item_name') || '').trim(),
      platform: String(fd.get('platform') || 'SPayLater'),
      category: String(fd.get('category') || 'Khác').trim() || 'Khác',
      principal_amount: Number(fd.get('principal_amount')),
      monthly_payment: Number(fd.get('monthly_payment')),
      monthly_income_vnd: Number(fd.get('monthly_income_vnd')),
      due_date: String(fd.get('due_date') || todayIso()),
      periods: Number(fd.get('periods') || 3),
      compound: String(fd.get('compound') || 'true'),
      remaining_terms: Number(fd.get('remaining_terms') || 3),
      late_fee_fixed: Number(fd.get('late_fee_fixed') || 0),
      late_fee_rate: Number(fd.get('late_fee_pct') || 0) / 100,
    };
  }

  /* ---------- MODALS ---------- */
  function fillExtra(form, l) {
    form.remaining_terms.value = l.remaining_terms ?? 3;
    form.late_fee_fixed.value = l.late_fee_fixed ?? 30000;
    form.late_fee_pct.value = +(Number(l.late_fee_rate ?? 0.05) * 100).toFixed(2);
    if (state.mode === 'personal') form.monthly_income_vnd.value = state.income;
    form.monthly_income_vnd.readOnly = state.mode === 'personal';
  }

  function openLoanModal(loan = null) {
    const form = $('loanForm');
    form.reset();
    $('modalSimPreview').hidden = true;
    state.editingLoanId = loan ? loan.id : null;

    if (loan) {
      $('loanModalTitle').textContent = `Chỉnh sửa khoản nợ ${loan.id}`;
      $('modalSaveBtn').innerHTML = '<i data-lucide="save"></i> Lưu thay đổi';
      form.id.value = loan.id || '';
      form.id.readOnly = true;
      form.item_name.value = loan.item_name || '';
      form.platform.value = loan.platform || 'SPayLater';
      form.category.value = loan.category || 'Điện tử';
      form.principal_amount.value = loan.principal_amount ?? '';
      form.monthly_payment.value = loan.monthly_payment ?? '';
      form.monthly_income_vnd.value = loan.monthly_income_vnd ?? '';
      form.due_date.value = loan.due_date || isoLocal(new Date(Date.now() + 14 * 86400000));
      form.periods.value = Math.min(36, Math.max(1, Number(loan.overdue_periods || 3)));
    } else {
      $('loanModalTitle').textContent = 'Thêm khoản nợ BNPL mới';
      $('modalSaveBtn').innerHTML = '<i data-lucide="plus"></i> Thêm khoản nợ';
      form.id.readOnly = false;
      form.category.value = 'Điện tử';
      form.due_date.value = isoLocal(new Date(Date.now() + 14 * 86400000));
    }
    fillExtra(form, loan || {});
    $('loanModal').hidden = false;
    refreshIcons();
  }

  function openDetailModal(id) {
    const loan = state.loans.find((x) => x.id === id);
    if (!loan) return;
    state.detailLoanId = id;
    $('scheduleModalTitle').textContent = `Chi tiết khoản ${loan.id}`;
    $('scheduleModalSub').textContent = `${loan.item_name} • ${loan.platform}`;
    $('scheduleMeta').innerHTML = `
      <div class="meta-chip"><span>Dư nợ gốc</span><strong>${fmtVnd(loan.principal_amount)}</strong></div>
      <div class="meta-chip"><span>Trả mỗi tháng</span><strong>${fmtVnd(loan.monthly_payment)}</strong></div>
      <div class="meta-chip"><span>Thu nhập tháng</span><strong>${fmtVnd(loan.monthly_income_vnd)}</strong></div>
      <div class="meta-chip"><span>Chỉ số DTI</span><strong>${loan._dti === null ? '-' : loan._dti.toFixed(1) + '%'}</strong></div>
      <div class="meta-chip"><span>Phí phạt ước tính</span><strong>${fmtVnd(loan._lateFee)}</strong></div>
      <div class="meta-chip"><span>Mức rủi ro</span><strong>${escapeHtml(loan._riskLabel)}</strong></div>`;

    const terms = Number(loan.remaining_terms ?? loan.total_terms ?? 3);
    const base = parseDateSafe(loan.due_date) || new Date();
    let rows = '';
    const late = overdueCount(loan);
    for (let i = 0; i < terms; i++) {
      const d = addMonths(base, i, loan.anchor_day);
      rows += `
        <tr>
          <td class="code-cell">Kỳ ${i + 1}</td>
          <td class="num">${isoLocal(d)}</td>
          <td class="num">${fmtVnd(loan.monthly_payment)}</td>
          <td>${renderStatusBadge(i < late ? 'red' : 'neutral', i < late ? 'Đã quá hạn' : 'Dự kiến')}</td>
        </tr>`;
    }
    $('scheduleModalBody').innerHTML = `
      <table class="data-table compact">
        <thead><tr><th>Kỳ thanh toán</th><th>Ngày dự kiến</th><th>Số tiền</th><th>Trạng thái</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    $('scheduleModal').hidden = false;
    refreshIcons();
  }

  function openDeleteModal(id) {
    state.deletingLoanId = id;
    $('deleteLoanLabel').textContent = id;
    $('confirmDeleteModal').hidden = false;
  }

  function upsertLoan(payload, isEdit) {
    if (!payload.id || !payload.item_name) {
      toast('Vui lòng nhập đầy đủ mã khoản nợ và tên món đồ.', 'warning');
      return false;
    }
    if (isEdit) {
      const idx = state.rawLoans.findIndex((x) => x.id === state.editingLoanId);
      if (idx === -1) return false;
      state.rawLoans[idx] = { ...state.rawLoans[idx], ...payload, _edited: true };
      toast(`Đã cập nhật khoản ${payload.id} (phiên hiện tại).`, 'success');
    } else {
      if (state.rawLoans.some((x) => x.id.toLowerCase() === payload.id.toLowerCase())) {
        toast(`Mã khoản ${payload.id} đã tồn tại.`, 'warning');
        return false;
      }
      state.rawLoans.unshift({ ...payload, total_terms: payload.remaining_terms, is_overdue: false, _edited: true });
      toast(`Đã thêm khoản ${payload.id} (phiên hiện tại).`, 'success');
    }
    commit();
    return true;
  }

  /* ---------- EXPORT HELPERS ---------- */
  function exportCsv(list = state.loans) {
    const header = ['Ma', 'Ten mon do', 'Nen tang', 'Nhom SP', 'Du no goc', 'Tra moi thang', 'Thu nhap thang', 'Ngay den han', 'Trang thai', 'DTI (%)', 'Muc rui ro', 'Phi phat uoc tinh'];
    const rows = list.map((l) => [
      l.id, l.item_name, l.platform, l.category,
      l.principal_amount, l.monthly_payment, l.monthly_income_vnd, l.due_date,
      l._statusText, l._dti === null ? '' : l._dti.toFixed(1), l._riskLabel, l._lateFee,
    ].map((c) => `"${String(c ?? '').replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`).join(','));
    const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bnpl_risk_report_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Đã tải xuống file CSV.', 'success');
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(state.rawLoans, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bnpl_data_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Đã tải xuống file JSON.', 'success');
  }

  /* ---------- DATA LOADING ---------- */
  async function loadData(showToast = false) {
    $('loadingSkeleton').hidden = false;
    $('errorBanner').hidden = true;
    document.querySelectorAll('.view-section').forEach((s) => (s.hidden = true));

    try {
      let data = store.get(`bnpl_loans_${state.mode}`, null);
      if (!data && state.mode === 'personal') data = DEMO;
      if (!data) {
        const res = await fetch('./sample_data.json', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
      }
      if (!Array.isArray(data)) throw new Error('Invalid JSON');
      state.rawLoans = JSON.parse(JSON.stringify(data));
      state.dataSource = 'json';
    } catch (err) {
      state.dataSource = 'error';
      state.rawLoans = [];
      state.loans = [];
      $('loadingSkeleton').hidden = true;
      $('errorBanner').hidden = false;
      $('errorMessage').textContent = `Không đọc được dữ liệu (${err.message}).`;
      setStatusUI();
      refreshIcons();
      return;
    }

    state.hasSessionEdits = false;
    derive();
    $('loadingSkeleton').hidden = true;
    const fromHash = location.hash.slice(1);
    switchView(VIEW_TITLES[fromHash] ? fromHash : state.activeView);
    if (showToast) toast('Đã đồng bộ lại dữ liệu gốc.', 'info');
  }

  /* ---------- EVENTS ---------- */
  function bindEvents() {
    // Sidebar nav
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('collapseSidebarBtn').addEventListener('click', () => {
      $('appShell').classList.toggle('sidebar-collapsed');
      setTimeout(() => Object.values(state.charts).forEach((c) => c.resize()), 260);
    });

    $('mobileMenuBtn').addEventListener('click', () => $('appShell').classList.add('mobile-open'));
    $('sidebarBackdrop').addEventListener('click', () => $('appShell').classList.remove('mobile-open'));

    // Global search
    $('globalSearch').addEventListener('input', (e) => {
      $('tableSearch').value = e.target.value;
      state.page = 1;
      if (state.activeView === 'loans') renderLoansTable();
    });
    $('globalSearch').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && state.activeView !== 'loans') switchView('loans');
    });

    // Popovers
    const togglePopover = (panelId, otherId) => {
      $(otherId).hidden = true;
      $(panelId).hidden = !$(panelId).hidden;
    };
    $('notifBtn').addEventListener('click', (e) => { e.stopPropagation(); togglePopover('notifPopover', 'accountMenu'); });
    $('accountBtn').addEventListener('click', (e) => { e.stopPropagation(); togglePopover('accountMenu', 'notifPopover'); });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.popover-anchor')) {
        $('notifPopover').hidden = true;
        $('accountMenu').hidden = true;
      }
    });

    $('notifViewAllBtn').addEventListener('click', () => { $('notifPopover').hidden = true; switchView('alerts'); });
    $('menuRefreshBtn').addEventListener('click', () => { $('accountMenu').hidden = true; loadData(true); });
    $('menuSettingsBtn').addEventListener('click', () => { $('accountMenu').hidden = true; switchView('settings'); });

    $('dismissFallbackBtn').addEventListener('click', () => {
      $('fallbackBanner').hidden = true;
      localStorage.setItem('bnpl_hide_fallback_banner', '1');
    });
    $('retryLoadBtn').addEventListener('click', () => loadData(true));

    // Quick navigation buttons
    $('openAddModalBtn').addEventListener('click', () => openLoanModal(null));
    $('heroAddBtn').addEventListener('click', () => openLoanModal(null));
    $('loansAddBtn').addEventListener('click', () => openLoanModal(null));
    $('quickSimBtn').addEventListener('click', () => switchView('simulator'));
    $('viewAllLoansBtn').addEventListener('click', () => switchView('loans'));
    $('viewAllAlertsBtn').addEventListener('click', () => switchView('alerts'));

    // Chart metric switch
    document.querySelectorAll('#chartMetricGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#chartMetricGroup .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.chartMetric = btn.dataset.metric;
        renderOverview(computeAnalytics());
        refreshIcons();
      });
    });

    // Loans tabs & filters
    document.querySelectorAll('#loanTabs .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#loanTabs .tab-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.loanTab = btn.dataset.tab;
        state.page = 1;
        renderLoansTable();
        refreshIcons();
      });
    });

    ['tableSearch', 'platformFilter', 'statusFilter', 'riskFilter', 'dueFilter', 'sortSelect'].forEach((id) => {
      $(id).addEventListener('input', () => {
        state.page = 1;
        renderLoansTable();
        refreshIcons();
      });
    });

    $('toggleInvalid').addEventListener('change', (e) => {
      state.showInvalid = e.target.checked;
      $('settingShowInvalid').checked = e.target.checked;
      state.page = 1;
      renderLoansTable();
      refreshIcons();
    });

    $('resetFiltersBtn').addEventListener('click', () => {
      $('tableSearch').value = '';
      $('globalSearch').value = '';
      $('platformFilter').value = 'all';
      $('statusFilter').value = 'all';
      $('riskFilter').value = 'all';
      $('dueFilter').value = 'all';
      state.loanTab = 'all';
      document.querySelectorAll('#loanTabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'all'));
      state.page = 1;
      renderLoansTable();
      refreshIcons();
    });

    $('paginationControls').addEventListener('click', (e) => {
      const btn = e.target.closest('.page-btn');
      if (!btn || btn.disabled) return;
      state.page = Number(btn.dataset.page);
      renderLoansTable();
      refreshIcons();
    });

    // Alerts filter
    document.querySelectorAll('#alertsFilterGroup .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#alertsFilterGroup .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.alertFilter = btn.dataset.alert;
        renderAlerts(computeAnalytics());
        refreshIcons();
      });
    });

    // Platform card click -> jump to Loans filtered by platform
    $('platformsGrid').addEventListener('click', (e) => {
      const card = e.target.closest('.platform-card');
      if (!card) return;
      $('platformFilter').value = card.dataset.filterPlatform;
      state.loanTab = 'all';
      state.page = 1;
      document.querySelectorAll('#loanTabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'all'));
      switchView('loans');
    });

    // Delegated row/alert action buttons
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action][data-id]');
      if (!btn) return;
      const { action, id } = btn.dataset;
      if (action === 'detail') openDetailModal(id);
      if (action === 'edit') openLoanModal(state.loans.find((x) => x.id === id));
      if (action === 'delete') openDeleteModal(id);
      if (action === 'paid') markPaid(id);
      if (action === 'sim') {
        const loan = state.loans.find((x) => x.id === id);
        if (!loan) return;
        $('notifPopover').hidden = true;
        const form = $('simForm');
        form.id.value = loan.id;
        form.item_name.value = loan.item_name || '';
        form.platform.value = loan.platform || 'SPayLater';
        form.category.value = loan.category || 'Điện tử';
        form.principal_amount.value = loan.principal_amount || '';
        form.monthly_payment.value = loan.monthly_payment || '';
        form.monthly_income_vnd.value = loan.monthly_income_vnd || '';
        form.due_date.value = loan.due_date || todayIso();
        fillExtra(form, loan);
        switchView('simulator');
        $('simCalcOnlyBtn').click();
      }
    });

    // Simulator view form
    $('simCalcOnlyBtn').addEventListener('click', async () => {
      const form = $('simForm');
      if (!form.reportValidity()) return;
      const payload = readFormPayload(form);
      const sim = await runSimulation(payload);
      renderSimResult($('simResultPanel'), sim, payload);
      refreshIcons();
    });

    $('simForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = readFormPayload(e.target);
      if (upsertLoan(payload, false)) {
        const sim = await runSimulation(payload);
        renderSimResult($('simResultPanel'), sim, payload);
        refreshIcons();
      }
    });

    // Add/Edit modal
    const closeLoan = () => { $('loanModal').hidden = true; };
    $('closeLoanModal').addEventListener('click', closeLoan);
    $('cancelLoanModal').addEventListener('click', closeLoan);
    $('modalSimBtn').addEventListener('click', async () => {
      const form = $('loanForm');
      if (!form.reportValidity()) return;
      const payload = readFormPayload(form);
      const sim = await runSimulation(payload);
      renderSimResult($('modalSimPreview'), sim, payload);
      refreshIcons();
    });
    $('loanForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = readFormPayload(e.target);
      const ok = upsertLoan(payload, Boolean(state.editingLoanId));
      if (ok) closeLoan();
    });

    // Detail modal
    const closeDetail = () => { $('scheduleModal').hidden = true; };
    $('closeScheduleModal').addEventListener('click', closeDetail);
    $('doneScheduleModal').addEventListener('click', closeDetail);
    $('scheduleSimBtn').addEventListener('click', () => {
      const id = state.detailLoanId;
      closeDetail();
      if (!id) return;
      const loan = state.loans.find((x) => x.id === id);
      if (!loan) return;
      const form = $('simForm');
      form.id.value = loan.id;
      form.item_name.value = loan.item_name || '';
      form.platform.value = loan.platform || 'SPayLater';
      form.category.value = loan.category || 'Điện tử';
      form.principal_amount.value = loan.principal_amount || '';
      form.monthly_payment.value = loan.monthly_payment || '';
      form.monthly_income_vnd.value = loan.monthly_income_vnd || '';
      form.due_date.value = loan.due_date || todayIso();
      fillExtra(form, loan);
      switchView('simulator');
      $('simCalcOnlyBtn').click();
    });

    // Delete modal
    const closeDelete = () => { $('confirmDeleteModal').hidden = true; state.deletingLoanId = null; };
    $('closeDeleteModal').addEventListener('click', closeDelete);
    $('cancelDeleteBtn').addEventListener('click', closeDelete);
    $('confirmDeleteBtn').addEventListener('click', () => {
      if (!state.deletingLoanId) return;
      offerUndo(`Đã xóa khoản ${state.deletingLoanId}.`);
      state.rawLoans = state.rawLoans.filter((x) => x.id !== state.deletingLoanId);
      toast(`Đã xóa khoản ${state.deletingLoanId} khỏi phiên.`, 'info');
      closeDelete();
      commit();
    });

    // Close modals on backdrop click or ESC
    ['loanModal', 'scheduleModal', 'confirmDeleteModal'].forEach((id) => {
      $(id).addEventListener('click', (e) => { if (e.target === $(id)) $(id).hidden = true; });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        $('loanModal').hidden = true;
        $('scheduleModal').hidden = true;
        $('confirmDeleteModal').hidden = true;
        $('notifPopover').hidden = true;
        $('accountMenu').hidden = true;
      }
    });

    // Exports & Print
    $('exportCsvBtn').addEventListener('click', () => exportCsv(getFilteredLoans()));
    $('reportExportCsvBtn').addEventListener('click', () => exportCsv());
    $('reportExportJsonBtn').addEventListener('click', exportJson);
    $('printReportBtn').addEventListener('click', () => window.print());

    // Settings
    $('settingShowInvalid').addEventListener('change', (e) => {
      state.showInvalid = e.target.checked;
      $('toggleInvalid').checked = e.target.checked;
      renderAll();
    });
    $('settingCompactMode').addEventListener('change', (e) => {
      state.compactMode = e.target.checked;
      document.body.classList.toggle('compact-table', state.compactMode);
    });
    $('settingPageSize').addEventListener('change', (e) => {
      setPageSize(e.target.value);
    });
    $('tablePageSize').addEventListener('change', (e) => setPageSize(e.target.value));
    let saved = null;
    try { saved = localStorage.getItem('bnpl_page_size'); } catch { /* bỏ qua */ }
    setPageSize(saved || '10', false);
    window.addEventListener('resize', () => {
      if ($('tablePageSize').value === 'auto') setPageSize('auto', false);
    });
    // Phím ← → để lật trang khi đang ở bảng khoản nợ
    document.addEventListener('keydown', (e) => {
      if (state.activeView !== 'loans' || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.target.closest('input, select, textarea') || document.querySelector('.modal-overlay:not([hidden])')) return;
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      state.page = Math.max(1, state.page + step);
      renderLoansTable();
      refreshIcons();
    });
    window.addEventListener('popstate', () => switchView(location.hash.slice(1) || 'overview'));
    document.querySelector('#loansTable thead').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (!th) return;
      const [first, second = first] = th.dataset.sort.split(' ');
      $('sortSelect').value = $('sortSelect').value === first ? second : first;
      $('sortSelect').dispatchEvent(new Event('input'));
    });
    window.dispatchEvent(new CustomEvent('bnpl:ready', { detail: { state, commit, toast, addMonths } }));
    $('checkApiBtn').addEventListener('click', async () => {
      const box = $('apiCheckResult');
      box.hidden = false;
      box.className = 'api-check-box';
      box.textContent = 'Đang gửi yêu cầu đến /api/health...';
      try {
        const res = await fetch('/api/health');
        const txt = await res.text();
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${txt.slice(0, 120)}`);
        box.className = 'api-check-box ok';
        box.textContent = `API hoạt động bình thường: ${txt}`;
      } catch (err) {
        box.className = 'api-check-box fail';
        box.textContent = `API chưa sẵn sàng (${err.message}). Giao diện đang tự động chạy chế độ dự phòng.`;
      }
    });
    $('resetDataBtn').addEventListener('click', () => {
      localStorage.removeItem('bnpl_hide_fallback_banner');
      localStorage.removeItem(`bnpl_loans_${state.mode}`);
      loadData(true);
    });
  }

  // Đổi chế độ: khung chờ ngắn, rồi các khối trượt lên lần lượt như khi mở trang
  let modeSeq = 0;
  let enterTimer;
  async function switchMode() {
    const seq = ++modeSeq;
    clearTimeout(enterTimer);
    document.body.classList.remove('entering', 'quiet');
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.querySelectorAll('.view-section').forEach((sec) => { sec.hidden = true; });
      $('loadingSkeleton').hidden = false;
      await new Promise((done) => setTimeout(done, 350));
    }
    if (seq !== modeSeq) return;
    document.body.classList.add('entering');
    await loadData(false);
    enterTimer = setTimeout(() => document.body.classList.remove('entering'), 1200);
  }

  document.addEventListener('DOMContentLoaded', () => {
    state.mode = store.get('bnpl_mode', 'personal');
    state.income = store.get('bnpl_income', 10000000);
    ['loanForm', 'simForm'].forEach((id) => {
      $(id).monthly_income_vnd.closest('label, div').insertAdjacentHTML('afterend',
        [['remaining_terms', 'Số kỳ còn lại', 1, 1], ['late_fee_fixed', 'Phí trễ cố định/kỳ (đ)', 0, 1000], ['late_fee_pct', 'Lãi phạt (%/kỳ)', 0, 0.01]]
          .map(([n, t, min, step]) => `<label style="display:flex;flex-direction:column;gap:4px">${t}<input name="${n}" type="number" min="${min}" step="${step}" required></label>`).join(''));
      fillExtra($(id), {});
    });
    $('loadingSkeleton').insertAdjacentHTML('beforebegin', `<section class="dti-bar" aria-label="Tỷ lệ nợ trên thu nhập">
      <div class="dti-controls">
        <label>Chế độ<select id="modeSelect"><option value="personal">Cá nhân</option><option value="test">Dữ liệu kiểm thử</option></select></label>
        <label id="incomeBox">Thu nhập mỗi tháng (đ)<input id="incomeInput" type="number" min="1" step="100000"></label>
      </div>
      <div id="dtiGauge" class="dti-gauge">
        <p id="dtiText" aria-live="polite"></p>
        <div class="dti-track"><i id="dtiFill"></i></div>
        <div class="dti-scale"><span style="left:0">0%</span><span style="left:30%">30% cảnh báo</span><span style="left:50%">50% báo động</span><span style="right:0">100%</span></div>
      </div>
      <small id="engineInfo"></small></section>`);
    const sync = () => { $('modeSelect').value = state.mode; $('incomeInput').value = state.income; $('incomeBox').hidden = state.mode !== 'personal'; };
    sync();
    $('modeSelect').addEventListener('change', (e) => { state.mode = e.target.value; state.page = 1; store.set('bnpl_mode', state.mode); sync(); fillExtra($('simForm'), {}); switchMode(); });
    $('incomeInput').addEventListener('change', (e) => { state.income = Math.max(0, Number(e.target.value) || 0); if (!state.income) toast('Thu nhập phải lớn hơn 0.', 'warning'); store.set('bnpl_income', state.income); fillExtra($('simForm'), {}); derive(); renderAll(); });
    Object.assign(VIEW_TITLES, { about: 'Giới thiệu', guide: 'Hướng dẫn sử dụng' });
    bindEvents();
    document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => switchView(b.dataset.goto)));
    loadData(false);
  });
})();

// Hiệu ứng: đốm sáng đi theo chuột trên thẻ, thẻ sáng theo vị trí con trỏ
document.addEventListener('pointermove', (e) => {
  const card = e.target.closest('.card, .kpi-card, .platform-card');
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty('--mx', `${e.clientX - r.left}px`);
  card.style.setProperty('--my', `${e.clientY - r.top}px`);
});
