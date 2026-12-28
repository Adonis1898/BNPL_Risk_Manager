(() => {
  'use strict';

  const PLATFORM_COLORS = {
    Kredivo: '#ff5a36',
    MoMo: '#0f172a',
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

    animateValue(\$('kpiTotal'), state.loans.length, false);
    animateValue(\$('kpiOverdue'), analytics.overdue.length, false);
    animateValue(\$('kpiInvalid'), analytics.invalid.length, false);
    animateValue(\$('kpiPrincipal'), analytics.totalPrincipal, true);

    const overduePct = analytics.valid.length ? ((analytics.overdue.length / analytics.valid.length) * 100).toFixed(1) : '0.0';
    \$('kpiTotalSub').textContent = `${analytics.valid.length} hợp lệ • ${state.hasSessionEdits ? 'có chỉnh sửa phiên' : 'bản gốc'}`;
    \$('kpiOverdueSub').textContent = `Chiếm ${overduePct}% tổng số khoản hợp lệ`;
    \$('kpiPlatformCount').textContent = `Phân bổ trên ${Object.keys(analytics.byPlatform).length} nền tảng BNPL`;

    // Platform entries sorted desc by principal
    const entries = Object.entries(analytics.byPlatform).sort((a, b) => b[1].principal - a[1].principal);
    const labels = entries.map(([k]) => k);
    const barValues = entries.map(([, v]) => (state.chartMetric === 'count' ? v.count : v.principal));
    const colors = labels.map((l) => PLATFORM_COLORS[l] || PLATFORM_COLORS.Khác);

    // Bar chart
    if (typeof Chart !== 'undefined') {
      \$('platformBarFallback').hidden = true;
      \$('platformBarWrap').hidden = false;
      renderChartDestroy('platformBar');
      const ctx = \$('platformBarChart').getContext('2d');
      const grad = ctx.createLinearGradient(0, 0, 0, 260);
      grad.addColorStop(0, '#ff5a36');
      grad.addColorStop(1, '#ffa07a');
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
      \$('platformBarWrap').hidden = true;
      \$('platformBarFallback').hidden = false;
      const maxVal = Math.max(1, ...barValues);
      \$('platformBarFallback').innerHTML = entries.map(([name, v]) => {
        const val = state.chartMetric === 'count' ? v.count : v.principal;
        const pct = ((val / maxVal) * 100).toFixed(1);
        return `
          <div class="prog-row">
            <div class="prog-meta">
              <span class="prog-name"><span class="prog-dot" style="background:${PLATFORM_COLORS[name] || '#ff5a36'}"></span>${escapeHtml(name)}</span>
              <span class="prog-val">${state.chartMetric === 'count' ? val + ' khoản' : fmtVnd(val)}</span>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${PLATFORM_COLORS[name] || '#ff5a36'}"></div></div>
          </div>`;
      }).join('');
    }

    // Donut chart
    \$('platformDonutTotal').textContent = fmtShortVnd(analytics.totalPrincipal);
    if (typeof Chart !== 'undefined') {
      renderChartDestroy('platformDonut');
      state.charts.platformDonut = new Chart(\$('platformDonutChart').getContext('2d'), {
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

    \$('platformProgressList').innerHTML = entries.map(([name, v]) => {
      const pct = analytics.totalPrincipal ? (v.principal / analytics.totalPrincipal) * 100 : 0;
      const color = PLATFORM_COLORS[name] || '#ff5a36';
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
    \$('overviewAlertsList').innerHTML = analytics.alerts.slice(0, 5).map(renderAlertItemHtml).join('') ||
      '<div class="empty-state compact-empty"><p>Không có cảnh báo nào cần chú ý.</p></div>';

    // Top 5 high principal loans
    const topLoans = mergeSort(analytics.valid, (a, b) => Number(b.principal_amount) - Number(a.principal_amount)).slice(0, 5);
    \$('overviewRecentRows').innerHTML = topLoans.map((l) => `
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
    const q = \$('tableSearch').value.trim().toLowerCase();
    const platform = \$('platformFilter').value;
    const status = \$('statusFilter').value;
    const risk = \$('riskFilter').value;
    const sortBy = \$('sortSelect').value;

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

    const tbody = \$('loansTableBody');
    const empty = \$('loansEmptyState');

    if (total === 0) {
      tbody.innerHTML = '';
      empty.hidden = false;
      \$('tableCountInfo').textContent = 'Hiển thị 0 khoản nợ';
      \$('paginationControls').innerHTML = '';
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

    \$('tableCountInfo').textContent = `Hiển thị ${start + 1}–${Math.min(start + pageItems.length, total)} trên tổng ${total} khoản nợ`;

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
    \$('paginationControls').innerHTML = pagHtml;
  }

  function renderPlatforms(analytics) {
    const entries = Object.entries(analytics.byPlatform).sort((a, b) => b[1].principal - a[1].principal);
    \$('platformsGrid').innerHTML = entries.map(([name, v]) => {
      const share = analytics.totalPrincipal ? ((v.principal / analytics.totalPrincipal) * 100).toFixed(1) : '0.0';
      const avgDti = v.dtiCount ? (v.dtiSum / v.dtiCount).toFixed(1) : '0.0';
      const color = PLATFORM_COLORS[name] || '#ff5a36';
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
            <div>Lọc bảng<b style="color:#ff5a36">Mở →</b></div>
          </div>
        </button>`;
    }).join('');

    if (typeof Chart !== 'undefined') {
      \$('platformsCompareFallback
