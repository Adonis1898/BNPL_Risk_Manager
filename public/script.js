let loans = [];
const fmt = (n) => Number(n || 0).toLocaleString('vi-VN') + ' đ';

function classifyLocal(item) {
  const bad =
    Number(item.principal_amount) <= 0 ||
    Number(item.monthly_payment) <= 0 ||
    Number(item.monthly_income_vnd) <= 0 ||
    Number(item.overdue_periods) < 0;
  const income = Number(item.monthly_income_vnd || 0);
  const dti = income > 0 ? (Number(item.monthly_payment || 0) / income) * 100 : null;
  if (bad) return { level: 'invalid', label: 'Dữ liệu lỗi', dti };
  if (item.is_overdue) return { level: 'red', label: 'Quá hạn', dti };
  if (dti !== null && dti > 50) return { level: 'red', label: 'Báo động đỏ (>50%)', dti };
  if (dti !== null && dti > 30) return { level: 'yellow', label: 'Cảnh báo (>30%)', dti };
  return { level: 'green', label: 'An toàn', dti };
}

function renderPlatformChart(byPlatform) {
  const box = document.getElementById('platformChart');
  const entries = Object.entries(byPlatform).sort((a, b) => b[1] - a[1]);
  const maxVal = entries.length ? entries[0][1] : 1;
  box.innerHTML = entries
    .map(([k, v]) => `
      <div class="bar-row">
        <div class="bar-label"><span>${k}</span><strong>${fmt(v)}</strong></div>
        <div class="bar-track"><div class="bar-fill" style="width:${((v / maxVal) * 100).toFixed(1)}%"></div></div>
      </div>
    `)
    .join('');
}

function renderReminders(reminders) {
  const box = document.getElementById('reminderList');
  box.innerHTML = reminders
    .slice(0, 6)
    .map((r) => `
      <div class="reminder-item ${r.alert_level}">
        <strong>${r.id}</strong> — ${r.platform} | Hạn: ${r.due_date} (<strong>${r.alert_text}</strong>) | ${fmt(r.monthly_payment)}
      </div>
    `)
    .join('');
}

function showSchedule(item) {
  const terms = Math.max(1, Number(item.remaining_terms || item.total_terms || 3));
  const payment = Number(item.monthly_payment || 0);
  const box = document.getElementById('scheduleBox');
  document.getElementById('scheduleTitle').textContent = `Lịch trả nợ dự kiến — ${item.id} (${item.item_name})`;
  let html = '<table><thead><tr><th>Kỳ</th><th>Ngày dự kiến</th><th>Số tiền</th></tr></thead><tbody>';
  const baseDate = new Date(item.due_date || '2027-01-01');
  for (let i = 0; i < terms; i++) {
    const d = new Date(baseDate);
    d.setMonth(d.getMonth() + i);
    html += `<tr><td>Kỳ ${i + 1}</td><td>${d.toISOString().slice(0, 10)}</td><td>${fmt(payment)}</td></tr>`;
  }
  html += '</tbody></table>';
  document.getElementById('scheduleBody').innerHTML = html;
  box.style.display = 'block';
}

function renderTable() {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const risk = document.getElementById('riskFilter').value;
  const showInvalid = document.getElementById('toggleInvalid').checked;
  const sortBy = document.getElementById('sortSelect').value;

  const enriched = loans.map((item) => {
    const st = classifyLocal(item);
    const fee =
      item.estimated_late_fee ??
      (item.is_overdue
        ? (Number(item.late_fee_fixed || 0) +
            Number(item.monthly_payment || 0) * Number(item.late_fee_rate || 0.05)) *
          Math.max(1, Number(item.overdue_periods || 1))
        : 0);
    return { ...item, _st: st, _fee: fee };
  });

  enriched.sort((a, b) => {
    if (sortBy === 'late_fee') return b._fee - a._fee;
    if (sortBy === 'monthly_payment') return Number(b.monthly_payment || 0) - Number(a.monthly_payment || 0);
    return Number(b.principal_amount || 0) - Number(a.principal_amount || 0);
  });

  const tbody = document.getElementById('loanRows');
  const rows = enriched.filter((item) => {
    if (!showInvalid && item._st.level === 'invalid') return false;
    if (risk !== 'all' && item._st.level !== risk) return false;
    return !q || `${item.id} ${item.item_name} ${item.platform}`.toLowerCase().includes(q);
  });

  tbody.innerHTML = rows
    .map((item, idx) => `
      <tr class="${item._st.level}">
        <td>${item.id}</td>
        <td>${item.item_name}</td>
        <td>${item.platform}</td>
        <td>${fmt(item.principal_amount)}</td>
        <td>${fmt(item.monthly_payment)}</td>
        <td>${item._st.dti === null ? '-' : item._st.dti.toFixed(1) + '%'}</td>
        <td>${fmt(item._fee)}</td>
        <td>${item._st.label}</td>
        <td><button class="secondary" data-idx="${idx}">Xem</button></td>
      </tr>
    `)
    .join('');

  tbody.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => showSchedule(rows[Number(btn.dataset.idx)]));
  });
}

async function loadDashboard() {
  const sortBy = document.getElementById('sortSelect').value;
  try {
    const res = await fetch(`/api/dashboard?sort_by=${encodeURIComponent(sortBy)}`);
    if (!res.ok) throw new Error('API unavailable');
    const data = await res.json();
    loans = data.loans || [];
    document.getElementById('kTotal').textContent = data.summary.total;
    document.getElementById('kOverdue').textContent = data.summary.overdue;
    document.getElementById('kInvalid').textContent = data.summary.invalid;
    document.getElementById('kPrincipal').textContent = fmt(data.summary.total_principal);
    renderPlatformChart(data.analytics.by_platform || {});
    renderReminders(data.reminders.reminders || []);
    document.getElementById('status').textContent = 'Đã đồng bộ từ Flask API (/api/dashboard).';
  } catch {
    const res = await fetch('./sample_data.json');
    loans = await res.json();
    const valid = loans.filter((x) => classifyLocal(x).level !== 'invalid');
    const byPlatform = {};
    valid.forEach((x) => {
      byPlatform[x.platform] = (byPlatform[x.platform] || 0) + Number(x.principal_amount || 0);
    });
    document.getElementById('kTotal').textContent = loans.length;
    document.getElementById('kOverdue').textContent = valid.filter((x) => x.is_overdue).length;
    document.getElementById('kInvalid').textContent = loans.length - valid.length;
    document.getElementById('kPrincipal').textContent = fmt(
      valid.reduce((s, x) => s + Number(x.principal_amount || 0), 0)
    );
    renderPlatformChart(byPlatform);
    renderReminders(
      valid
        .slice()
        .sort((a, b) => new Date(a.due_date) - new Date(b.due_date))
        .map((x) => ({
          id: x.id,
          platform: x.platform,
          due_date: x.due_date,
          monthly_payment: x.monthly_payment,
          alert_level: x.is_overdue ? 'red' : 'yellow',
          alert_text: x.is_overdue ? 'Quá hạn' : 'Sắp đến hạn',
        }))
    );
    document.getElementById('status').textContent = 'Đang chạy chế độ dự phòng từ sample_data.json.';
  }
  renderTable();
}

document.getElementById('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const item = {
    id: fd.get('id'),
    item_name: fd.get('item_name'),
    platform: fd.get('platform'),
    category: fd.get('category') || 'Điện tử',
    principal_amount: Number(fd.get('principal_amount')),
    monthly_payment: Number(fd.get('monthly_payment')),
    monthly_income_vnd: Number(fd.get('monthly_income_vnd')),
    due_date: fd.get('due_date'),
    remaining_terms: 3,
    late_fee_fixed: 30000,
    late_fee_rate: 0.05,
    is_overdue: false,
    overdue_periods: 0,
  };
  loans.unshift(item);
  const periods = Number(fd.get('periods') || 3);
  try {
    const res = await fetch('/api/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...item, periods, compound: true }),
    });
    const sim = await res.json();
    document.getElementById('simResult').innerHTML =
      `Đánh giá DTI: <strong>${sim.risk.label}</strong> (${sim.risk.dti_percent ?? '-'}%) | Phí phạt lũy kế ${periods} kỳ: <strong>${fmt(sim.simulation.total_penalty)}</strong>`;
  } catch {
    const st = classifyLocal(item);
    document.getElementById('simResult').innerHTML = `Đã thêm <strong>${item.id}</strong> — Phân loại: <strong>${st.label}</strong>`;
  }
  renderTable();
});

['searchInput', 'riskFilter', 'toggleInvalid'].forEach((id) =>
  document.getElementById(id).addEventListener('input', renderTable)
);
document.getElementById('sortSelect').addEventListener('change', loadDashboard);

loadDashboard();
