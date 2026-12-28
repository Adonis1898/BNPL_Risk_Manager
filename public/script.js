(() => {
  'use strict';

  const PLATFORM_COLORS = {
    Kredivo: '#4856c3',
    MoMo: '#0f172a',
    SPayLater: '#f59e0b',
    Fundiin: '#10b981',
    Khác: '#be6ae3',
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

  function formatLocalDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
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
    const startTime = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = end * eased;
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

  function estimateLateFee(item) {
    if (
      Number.isFinite(Number(item.estimated_late_fee)) &&
      item.estimated_late_fee !== undefined &&
      item.estimated_late_fee !== null &&
      !item._edited
    ) {
      return Number(item.estimated_late_fee);
    }
    if (!item.is_overdue) return 0;
    const fixed = Number(item.late_fee_fixed || 0);
    const payment = Number(item.monthly_payment || 0);
    const rate = Number(item.late_fee_rate ?? 0.05);
    const periods = Math.max(1, Number(item.overdue_periods || 1));
    return (fixed + payment * rate) * periods;
  }

  function classifyLoan(item) {
    const errs = validateLoan(item);
    const income = Number(item.monthly_income_vnd || 0);
    const payment = Number(item.monthly_payment || 0);
    const dti = income > 0 && Number.isFinite(payment) ? (payment / income) * 100 : null;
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

  function enrichLoan(item) {
    const meta = classifyLoan(item);
    return {
      ...item,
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

    loans.forEach((l) => {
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
          riskLabel: `Trễ ${Math.max(1, Number(l.overdue_periods || 1))} kỳ`,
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
    return sorted;
  }

  function computeAnalytics() {
    const valid = state.loans.filter((l) => l._isValid);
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

    const totalPrincipal = valid.reduce((s, l) => s + Number(l.principal_amount || 0), 0);
    const totalMonthly = valid.reduce((s, l) => s + Number(l.monthly_payment || 0), 0);
    const totalLateFee = valid.reduce((s, l) => s + Number(l._lateFee || 0), 0);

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
    const periods = Math.max(1, Math.min(3, Number(payload.periods || 3)));
    const compound = String(payload.compound) !== 'false';

    const dti = income > 0 ? (payment / income) * 100 : null;
    let riskLevel = 'green';
    let riskLabel = 'An toàn';
    if (dti === null || dti > 50) {
      riskLevel = 'red';
      riskLabel = dti === null ? 'Dữ liệu lỗi' : 'Báo động đỏ (>50%)';
    } else if (dti > 30) {
      riskLevel = 'yellow';
      riskLabel = 'Cảnh báo (>30%)';
    }

    // Khớp công thức cộng dồn từng kỳ của risk_simulator.py
    let cumulativePrincipal = 0;
    let totalPenalty = 0;
    let runningBalance = 0;
    const breakdown = [];
    for (let p = 1; p <= periods; p++) {
      cumulativePrincipal += payment;
      const base = compound ? runningBalance + payment : cumulativePrincipal;
      const fee = base * rate + fixedFee;
      totalPenalty += fee;
      runningBalance = compound ? base + fee : cumulativePrincipal + totalPenalty;
      breakdown.push({
        period: p,
        fee: Math.round(fee),
        cumulativePenalty: Math.round(totalPenalty),
        balanceAfter: Math.round(runningBalance),
      });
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
      totalPayable: Math.round(runningBalance),
      breakdown,
      advice,
    };
  }

  async function runSimulation(payload) {
    const local = simulateLocal(payload);
    try {
      const res = await fetch('/api/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          late_fee_fixed: Number(payload.late_fee_fixed ?? 30000),
          late_fee_rate: Number(payload.late_fee_rate ?? 0.05),
          compound: local.compound,
        }),
      });
      if (!res.ok) throw new Error('API simulate failed');
      const data = await res.json();
      const apiPenalty = data.simulation?.cumulative_penalty ?? data.simulation?.total_penalty;
      const apiPayable = data.simulation?.total_payable;
      return {
        ...local,
        source: 'api',
        risk: data.risk || local.risk,
        totalPenalty: apiPenalty !== undefined ? Math.round(Number(apiPenalty)) : local.totalPenalty,
        totalPayable: apiPayable !== undefined ? Math.round(Number(apiPayable)) : local.totalPayable,
      };
    } catch {
      return local;
    }
  }

  /* ---------- RENDER HELPERS ---------- */
  function renderPlatformPill(platform) {
    const color = PLATFORM_COLORS[platform] || PLATFORM_COLORS.Khác;
    return `<span class="plat-pill"><span class="dot" style="background:${color}"></span>${escapeHtml(platform)}</span>`;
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

    if (state.dataSource === 'api') {
      dots.classList.add('api');
      sideDot.classList.add('api');
      txt.textContent = 'Flask API Live';
      sideTitle.textContent = 'Backend Online';
      sideSub.textContent = '/api/dashboard đã đồng bộ';
      fallbackBanner.hidden = true;
      reportSrc.textContent = 'Nguồn dữ liệu: Flask API (/api/dashboard)';
    } else if (state.dataSource === 'fallback') {
      dots.classList.add('fallback');
      sideDot.classList.add('fallback');
      txt.textContent = 'Dự phòng JSON';
      sideTitle.textContent = 'Chế độ dự phòng';
      sideSub.textContent = 'sample_data.json';
      if (localStorage.getItem('bnpl_hide_fallback_banner') !== '1') fallbackBanner.hidden = false;
      reportSrc.textContent = 'Nguồn dữ liệu: Dự phòng cục bộ (sample_data.json)';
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
      grad.addColorStop(0, '#104baf');
      grad.addColorStop(0.52, '#655bcb');
      grad.addColorStop(1, '#be6ae3');
      state.charts.platformBar = new Chart(ctx, {
        type: 'bar',
        data: {
          labels,
          datasets: [{
            label: state.chartMetric === 'count' ? 'Số khoản' : 'Tổng dư nợ (VNĐ)',
            data: barValues,
            backgroundColor: state.chartMetric === 'count' ? '#0f172a' : grad,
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
              backgroundColor: '#0f172a',
              padding: 11,
              cornerRadius: 10,
              callbacks: {
                label: (c) => state.chartMetric === 'count' ? `${c.raw} khoản` : fmtVnd(c.raw),
              },
            },
          },
          scales: {
            x: { grid: { display: false }, ticks: { font: { family: 'Be Vietnam Pro', weight: '600' }, color: '#4b5563' } },
            y: {
              beginAtZero: true,
              grid: { color: '#f1f3f6' },
              ticks: {
                color: '#6b7280',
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
              <span class="prog-name"><span class="prog-dot" style="background:${PLATFORM_COLORS[name] || '#4856c3'}"></span>${escapeHtml(name)}</span>
              <span class="prog-val">${state.chartMetric === 'count' ? val + ' khoản' : fmtVnd(val)}</span>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${PLATFORM_COLORS[name] || '#4856c3'}"></div></div>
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
            borderColor: '#ffffff',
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
              backgroundColor: '#0f172a',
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
      const color = PLATFORM_COLORS[name] || '#4856c3';
      return `
        <div class="prog-row">
          <div class="prog-meta">
            <span class="prog-name"><span class="prog-dot" style="background:${color}"></span>${escapeHtml(name)}</span>
            <span class="prog-val">${fmtVnd(v.principal)} <span style="color:#6b7280;font-weight:500">(${pct.toFixed(1)}%)</span></span>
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

    const list = state.loans.filter((l) => {
      if (!state.showInvalid && !l._isValid) return false;

      if (state.loanTab === 'overdue' && (!l._isValid || !l.is_overdue)) return false;
      if (state.loanTab === 'warning' && (!l._isValid || (l._riskLevel !== 'yellow' && l._riskLevel !== 'red'))) return false;
      if (state.loanTab === 'safe' && l._riskLevel !== 'green') return false;
      if (state.loanTab === 'invalid' && l._isValid) return false;

      if (platform !== 'all' && l.platform !== platform) return false;
      if (status === 'overdue' && (!l._isValid || !l.is_overdue)) return false;
      if (status === 'ontime' && (!l._isValid || l.is_overdue)) return false;
      if (status === 'invalid' && l._isValid) return false;
      if (risk !== 'all' && l._riskLevel !== risk) return false;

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
      late_fee_desc: (a, b) => Number(b._lateFee || 0) - Number(a._lateFee || 0),
      dti_desc: (a, b) => Number(b._dti ?? -1) - Number(a._dti ?? -1),
      due_asc: (a, b) => a._dueTs - b._dueTs,
    };

    return mergeSort(list, comparators[sortBy] || comparators.principal_desc);
  }

  function renderLoansTable() {
    const filtered = getFilteredLoans();
    const total = filtered.length;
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
            <button class="row-btn" data-action="edit" data-id="${escapeHtml(l.id)}" title="Chỉnh sửa"><i data-lucide="pencil"></i></button>
            <button class="row-btn danger" data-action="delete" data-id="${escapeHtml(l.id)}" title="Xóa"><i data-lucide="trash-2"></i></button>
          </div>
        </td>
      </tr>`).join('');

    $('tableCountInfo').textContent = `Hiển thị ${start + 1}–${Math.min(start + pageItems.length, total)} trên tổng ${total} khoản nợ`;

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
      const color = PLATFORM_COLORS[name] || '#4856c3';
      return `
        <button class="platform-card" type="button" data-filter-platform="${escapeHtml(name)}">
          <div class="platform-card-head">
            <span class="platform-card-icon" style="background:${color}">${escapeHtml(name[0])}</span>
            <span class="badge neutral no-dot">${share}% tỷ trọng</span>
          </div>
          <div style="font-size:13px;font-weight:700;color:#4b5563;margin-bottom:4px">${escapeHtml(name)}</div>
          <strong>${fmtVnd(v.principal)}</strong>
          <div class="platform-card-stats">
            <div>Số khoản<b>${v.count}</b></div>
            <div>Quá hạn<b style="color:${v.overdue ? '#b91c1c' : '#047857'}">${v.overdue}</b></div>
            <div>DTI TB<b>${avgDti}%</b></div>
            <div>Lọc bảng<b style="color:#4856c3">Mở →</b></div>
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
              backgroundColor: '#4856c3',
              borderRadius: 8,
            },
            {
              label: 'Khoản quá hạn (×10 để dễ nhìn)',
              data: entries.map(([, v]) => v.overdue * 10),
              backgroundColor: '#0f172a',
              borderRadius: 8,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            tooltip: {
              backgroundColor: '#0f172a',
              callbacks: {
                label: (c) => c.datasetIndex === 0 ? `${c.raw} triệu đ` : `${c.raw / 10} khoản quá hạn`,
              },
            },
          },
          scales: {
            x: { grid: { display: false } },
            y: { beginAtZero: true, grid: { color: '#f1f3f6' } },
          },
        },
      });
    } else {
      const maxVal = Math.max(1, ...entries.map(([, v]) => v.principal));
      $('platformsCompareFallback').hidden = false;
      $('platformsCompareFallback').innerHTML = entries.map(([name, v]) => {
        const pct = ((v.principal / maxVal) * 100).toFixed(1);
        const color = PLATFORM_COLORS[name] || '#4856c3';
        return `
          <div class="prog-row">
            <div class="prog-meta">
              <span class="prog-name"><span class="prog-dot" style="background:${color}"></span>${escapeHtml(name)}</span>
              <span class="prog-val">${fmtVnd(v.principal)} (${v.overdue} quá hạn)</span>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${color}"></div></div>
          </div>`;
      }).join('');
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

    const cats = Object.entries(analytics.byCategory).sort((a, b) => b[1].principal - a[1].principal);

    if (typeof Chart !== 'undefined') {
      renderChartDestroy('riskDist');
      state.charts.riskDist = new Chart($('riskDistributionChart').getContext('2d'), {
        type: 'doughnut',
        data: {
          labels: ['An toàn (≤30%)', 'Cảnh báo (30–50%)', 'Báo động đỏ (>50%)', 'Quá hạn', 'Dữ liệu lỗi'],
          datasets: [{
            data: [rc.green, rc.yellow, rc.redDti, rc.overdue, rc.invalid],
            backgroundColor: ['#10b981', '#f59e0b', '#ff5a36', '#ef4444', '#7c3aed'],
            borderWidth: 3,
            borderColor: '#fff',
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

      $('categoryBarFallback').hidden = true;
      renderChartDestroy('catBar');
      state.charts.catBar = new Chart($('categoryBarChart').getContext('2d'), {
        type: 'bar',
        data: {
          labels: cats.map(([k]) => k),
          datasets: [{
            label: 'Tổng dư nợ (VNĐ)',
            data: cats.map(([, v]) => v.principal),
            backgroundColor: '#0f172a',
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
            x: { beginAtZero: true, grid: { color: '#f1f3f6' }, ticks: { callback: (v) => fmtShortVnd(v) } },
            y: { grid: { display: false } },
          },
        },
      });
    } else {
      const maxVal = Math.max(1, ...cats.map(([, v]) => v.principal));
      $('categoryBarFallback').hidden = false;
      $('categoryBarFallback').innerHTML = cats.map(([name, v]) => {
        const pct = ((v.principal / maxVal) * 100).toFixed(1);
        return `
          <div class="prog-row">
            <div class="prog-meta">
              <span class="prog-name">${escapeHtml(name)}</span>
              <span class="prog-val">${fmtVnd(v.principal)}</span>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:#0f172a"></div></div>
          </div>`;
      }).join('');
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
      <div class="meta-chip"><span>Tổng trả/tháng &amp; Phí phạt</span><strong>${fmtVnd(analytics.totalMonthly)} • ${fmtVnd(analytics.totalLateFee)}</strong></div>`;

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

  function renderAll() {
    setStatusUI();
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

  function switchView(view) {
    if (!VIEW_TITLES[view]) return;
    state.activeView = view;
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === view);
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.hidden = sec.id !== `view-${view}`;
    });
    $('pageTitle').textContent = VIEW_TITLES[view];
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
          <p>${sim.source === 'api' ? 'Tính trực tiếp từ Flask /api/simulate' : 'Ước tính dự phòng trình duyệt (công thức cơ bản 30.000đ + 5%/kỳ)'}</p>
        </div>
        ${renderStatusBadge(sim.risk.level, `${sim.risk.label}${sim.risk.dti_percent !== null ? ' • ' + sim.risk.dti_percent + '%' : ''}`)}
      </div>
      <div class="sim-kpi-row">
        <div class="sim-mini-box"><span>Dư nợ gốc</span><strong>${fmtVnd(item.principal_amount)}</strong></div>
        <div class="sim-mini-box accent"><span>Phí phạt dự kiến (${sim.periods} kỳ)</span><strong>${fmtVnd(sim.totalPenalty)}</strong></div>
        <div class="sim-mini-box"><span>Tổng phải trả kỳ trễ</span><strong>${fmtVnd(sim.totalPayable)}</strong></div>
      </div>
      <div class="table-scroll">
        <table class="data-table compact">
          <thead><tr><th>Kỳ trễ</th><th>Phí phát sinh</th><th>Phạt cộng dồn</th><th>Kỳ + phạt</th></tr></thead>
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
      due_date: String(fd.get('due_date') || '2027-01-15'),
      periods: Number(fd.get('periods') || 3),
      compound: String(fd.get('compound') || 'true'),
    };
  }

  /* ---------- MODALS ---------- */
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
      form.due_date.value = loan.due_date || '2027-01-15';
      form.periods.value = Math.min(3, Math.max(1, Number(loan.overdue_periods || 3)));
    } else {
      $('loanModalTitle').textContent = 'Thêm khoản nợ BNPL mới';
      $('modalSaveBtn').innerHTML = '<i data-lucide="plus"></i> Thêm khoản nợ';
      form.id.readOnly = false;
      form.category.value = 'Điện tử';
      form.due_date.value = '2027-01-15';
    }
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

    const terms = Math.max(1, Number(loan.remaining_terms || loan.total_terms || 3));
    const base = parseDateSafe(loan.due_date) || new Date();
    let rows = '';
    for (let i = 0; i < terms; i++) {
      const d = new Date(base);
      d.setMonth(d.getMonth() + i);
      rows += `
        <tr>
          <td class="code-cell">Kỳ ${i + 1}</td>
          <td class="num">${formatLocalDate(d)}</td>
          <td class="num">${fmtVnd(loan.monthly_payment)}</td>
          <td>${renderStatusBadge(i === 0 && loan.is_overdue ? 'red' : 'neutral', i === 0 && loan.is_overdue ? 'Đã quá hạn' : 'Dự kiến')}</td>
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
      state.rawLoans.unshift({
        remaining_terms: 3,
        late_fee_fixed: 30000,
        late_fee_rate: 0.05,
        is_overdue: false,
        overdue_periods: 0,
        ...payload,
        _edited: true,
      });
      toast(`Đã thêm khoản ${payload.id} (phiên hiện tại).`, 'success');
    }
    state.hasSessionEdits = true;
    state.loans = state.rawLoans.map(enrichLoan);
    renderAll();
    return true;
  }

  /* ---------- EXPORT HELPERS ---------- */
  function exportCsv() {
    const header = ['Ma', 'Ten mon do', 'Nen tang', 'Nhom SP', 'Du no goc', 'Tra moi thang', 'Thu nhap thang', 'Ngay den han', 'Trang thai', 'DTI (%)', 'Muc rui ro', 'Phi phat uoc tinh'];
    const rows = state.loans.map((l) => [
      l.id, l.item_name, l.platform, l.category,
      l.principal_amount, l.monthly_payment, l.monthly_income_vnd, l.due_date,
      l._statusText, l._dti === null ? '' : l._dti.toFixed(1), l._riskLabel, l._lateFee,
    ].map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(','));
    const csv = '\uFEFF' + [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bnpl_risk_report_${formatLocalDate(new Date())}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Đã tải xuống file CSV.', 'success');
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(state.rawLoans, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bnpl_data_${formatLocalDate(new Date())}.json`;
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
      const apiRes = await fetch('/api/dashboard?include_invalid=true&sort_by=principal_amount');
      if (!apiRes.ok) throw new Error(`HTTP ${apiRes.status}`);
      const data = await apiRes.json();
      if (!Array.isArray(data.loans)) throw new Error('Invalid API payload');
      state.rawLoans = data.loans;
      state.dataSource = 'api';
    } catch {
      try {
        const fbRes = await fetch('./sample_data.json');
        if (!fbRes.ok) throw new Error(`HTTP ${fbRes.status}`);
        const json = await fbRes.json();
        if (!Array.isArray(json)) throw new Error('Invalid JSON');
        state.rawLoans = json;
        state.dataSource = 'fallback';
      } catch (err) {
        state.dataSource = 'error';
        state.rawLoans = [];
        state.loans = [];
        $('loadingSkeleton').hidden = true;
        $('errorBanner').hidden = false;
        $('errorMessage').textContent = `Không thể kết nối Flask API lẫn ./sample_data.json (${err.message}).`;
        setStatusUI();
        refreshIcons();
        return;
      }
    }

    state.hasSessionEdits = false;
    state.loans = state.rawLoans.map(enrichLoan);
    $('loadingSkeleton').hidden = true;
    $(`view-${state.activeView}`).hidden = false;
    renderAll();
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
      if (state.activeView === 'loans') {
        renderLoansTable();
        refreshIcons();
      }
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

    ['tableSearch', 'platformFilter', 'statusFilter', 'riskFilter', 'sortSelect'].forEach((id) => {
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
        form.due_date.value = loan.due_date || '2027-01-15';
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
      form.due_date.value = loan.due_date || '2027-01-15';
      switchView('simulator');
      $('simCalcOnlyBtn').click();
    });

    // Delete modal
    const closeDelete = () => { $('confirmDeleteModal').hidden = true; state.deletingLoanId = null; };
    $('closeDeleteModal').addEventListener('click', closeDelete);
    $('cancelDeleteBtn').addEventListener('click', closeDelete);
    $('confirmDeleteBtn').addEventListener('click', () => {
      if (!state.deletingLoanId) return;
      state.rawLoans = state.rawLoans.filter((x) => x.id !== state.deletingLoanId);
      state.hasSessionEdits = true;
      state.loans = state.rawLoans.map(enrichLoan);
      toast(`Đã xóa khoản ${state.deletingLoanId} khỏi phiên.`, 'info');
      closeDelete();
      renderAll();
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
    $('exportCsvBtn').addEventListener('click', exportCsv);
    $('reportExportCsvBtn').addEventListener('click', exportCsv);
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
      state.pageSize = Number(e.target.value || 10);
      state.page = 1;
      if (state.activeView === 'loans') {
        renderLoansTable();
        refreshIcons();
      }
    });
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
      loadData(true);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    loadData(false);
  });
})();
