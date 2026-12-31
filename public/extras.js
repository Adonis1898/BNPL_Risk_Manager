// Tính năng bổ sung: thử khoản mua mới, sao lưu/khôi phục, lịch nhắc hạn, hiệu ứng
window.addEventListener('bnpl:ready', ({ detail: { state, commit, toast, addMonths } }) => {
  const $ = (id) => document.getElementById(id);
  const vnd = (n) => `${Math.round(n).toLocaleString('vi-VN')} đ`;
  const unpaid = () => state.rawLoans.filter((l) => Number(l.remaining_terms ?? 1) > 0 && Number(l.monthly_payment) > 0);

  // ---- Thử trước khi mua ----
  $('view-simulator').insertAdjacentHTML('beforeend', `
    <div class="card extra-card"><h3>Có nên mua trả góp thêm không?</h3>
      <div class="extra-row">
        <label>Giá món đồ (đ)<input id="buyPrice" type="number" min="0" step="100000" placeholder="3000000"></label>
        <label>Số kỳ (tháng)<input id="buyTerms" type="number" min="1" max="36" value="3"></label>
      </div>
      <p id="buyResult" aria-live="polite">Nhập giá để xem tỷ lệ nợ trên thu nhập sau khi mua.</p></div>`);
  const check = () => {
    const price = Number($('buyPrice').value), terms = Math.floor(Number($('buyTerms').value));
    const out = $('buyResult');
    out.className = '';
    if (!(price > 0 && terms >= 1)) { out.textContent = 'Nhập giá và số kỳ lớn hơn 0.'; return; }
    if (state.mode !== 'personal' || !(state.income > 0)) { out.textContent = 'Hãy chọn chế độ Cá nhân và nhập thu nhập.'; return; }
    const now = unpaid().reduce((s, l) => s + Number(l.monthly_payment), 0);
    const add = price / terms;
    const before = (now / state.income) * 100, after = ((now + add) / state.income) * 100;
    const late = state.loans.some((l) => l.is_overdue && Number(l.remaining_terms ?? 1) > 0);
    const [cls, verdict] = late || after > 50 ? ['bad', late ? 'Không nên: bạn đang có khoản quá hạn.' : 'Không nên: vượt ngưỡng báo động 50%.']
      : after > 30 ? ['warn', 'Cân nhắc kỹ: vượt ngưỡng an toàn 30%.'] : ['good', 'Trong ngưỡng an toàn.'];
    out.className = cls;
    out.textContent = `${verdict} Mỗi tháng thêm ${vnd(add)}, tỷ lệ nợ từ ${before.toFixed(1)}% lên ${after.toFixed(1)}% (chưa tính lãi và phí).`;
  };
  $('buyPrice').addEventListener('input', check);
  $('buyTerms').addEventListener('input', check);

  // ---- Lịch nhắc hạn + khôi phục dữ liệu ----
  $('view-reports').insertAdjacentHTML('beforeend', `
    <div class="card extra-card"><h3>Nhắc hạn và khôi phục</h3>
      <p>Tải lịch .ics để Google Calendar hoặc điện thoại nhắc trước 2 ngày. Khôi phục nhận file JSON đã tải từ trang này.</p>
      <div class="extra-row">
        <button class="btn btn-coral" id="icsBtn" type="button">Tải lịch nhắc hạn</button>
        <button class="btn btn-outline" id="importBtn" type="button">Khôi phục từ JSON</button>
        <input id="importFile" type="file" accept=".json,application/json" hidden>
      </div></div>`);

  $('icsBtn').addEventListener('click', () => {
    const esc = (s) => String(s).replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, ' ');
    const day = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const stamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    const events = [];
    unpaid().forEach((l) => {
      const first = new Date(`${l.due_date}T00:00:00`);
      if (Number.isNaN(first.getTime())) return;
      for (let i = 0; i < Math.min(Number(l.remaining_terms ?? 1), 36); i++) {
        events.push('BEGIN:VEVENT', `UID:${esc(l.id)}-${i}@bnpl`, `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${day(addMonths(first, i, Number(l.due_anchor) || first.getDate()))}`,
          `SUMMARY:${esc(`Trả ${l.platform}: ${l.item_name} (${vnd(l.monthly_payment)})`)}`,
          'BEGIN:VALARM', 'TRIGGER:-P2D', 'ACTION:DISPLAY', 'DESCRIPTION:Sắp đến hạn', 'END:VALARM', 'END:VEVENT');
      }
    });
    if (!events.length) return toast('Không có kỳ nào cần nhắc.', 'info');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//BNPL//VI', ...events, 'END:VCALENDAR'].join('\r\n')], { type: 'text/calendar' }));
    a.download = 'bnpl_lich_tra_no.ics';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const ok = Array.isArray(data) && data.length && data.every((l) => l && /^[\w-]{1,40}$/.test(l.id) && typeof l.item_name === 'string')
        && new Set(data.map((l) => l.id)).size === data.length;
      if (!ok) throw new Error('cần danh sách khoản nợ có mã không trùng và tên món đồ');
      if (state.rawLoans.length && !window.confirm(`Thay ${state.rawLoans.length} khoản hiện tại bằng ${data.length} khoản trong file?`)) return;
      state.rawLoans = data;
      state.page = 1;
      commit();
      toast(`Đã khôi phục ${data.length} khoản.`, 'success');
    } catch (err) {
      toast(`Không đọc được file: ${err.message}.`, 'warning');
    }
  });

  // ---- Hiệu ứng: nghiêng thẻ 3D và gợn sóng khi bấm ----
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let tilted;
  const reset = () => { if (tilted) tilted.style.transform = ''; tilted = null; };
  document.addEventListener('pointermove', (e) => {
    const card = e.pointerType === 'mouse' && e.target.closest('.kpi-card, .platform-card');
    if (card !== tilted) reset();
    if (!card) return;
    const r = card.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    card.style.setProperty('--mx', `${x * 100}%`);
    card.style.setProperty('--my', `${y * 100}%`);
    card.style.transform = `perspective(800px) rotateX(${(0.5 - y) * 6}deg) rotateY(${(x - 0.5) * 6}deg) translateY(-3px)`;
    tilted = card;
  });
  document.documentElement.addEventListener('pointerleave', reset);
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.btn, .nav-item');
    if (!btn) return;
    const dot = document.createElement('span');
    dot.className = 'ripple';
    dot.style.cssText = `left:${e.clientX}px;top:${e.clientY}px`;
    document.body.appendChild(dot);
    setTimeout(() => dot.remove(), 600);
  });
});

// ---- Phân tích thông minh: điểm sức khỏe, gợi ý trả nợ, dự báo 12 tháng, biểu đồ phí phạt ----
window.addEventListener('bnpl:ready', ({ detail: { state } }) => {
  const $ = (id) => document.getElementById(id);
  const vnd = (n) => `${Math.round(n).toLocaleString('vi-VN')} đ`;
  const charts = {};
  const draw = (id, config) => {
    if (!window.Chart) return;
    charts[id]?.destroy();
    charts[id] = new window.Chart($(id), config);
  };
  const options = (extra = {}) => ({
    maintainAspectRatio: false,
    plugins: { legend: { labels: { color: '#c3c7e0' } }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${vnd(c.parsed.y)}` } } },
    scales: {
      x: { ticks: { color: '#949abd' }, grid: { display: false } },
      y: { beginAtZero: true, ticks: { color: '#949abd', callback: (v) => `${(v / 1e6).toLocaleString('vi-VN')} tr` }, grid: { color: '#282d4f' } },
    },
    ...extra,
  });

  $('view-overview').insertAdjacentHTML('beforeend', `
    <div class="smart-grid">
      <div class="card extra-card"><h3>Điểm sức khỏe tài chính</h3>
        <div class="score-ring" id="scoreRing"><strong id="scoreValue">–</strong></div>
        <p id="scoreNote"></p></div>
      <div class="card extra-card"><h3>Nên trả khoản nào trước</h3><ol id="payOrder"></ol></div>
    </div>
    <div class="card extra-card"><h3>Dự báo tiền phải trả 12 tháng tới</h3>
      <p id="forecastNote"></p><div class="chart-box"><canvas id="forecastChart" role="img" aria-label="Biểu đồ tiền trả góp theo tháng"></canvas></div></div>`);

  let lastKey = '';
  const render = () => {
    const key = JSON.stringify([state.mode, state.income, state.loans]);
    if (key === lastKey) return; // dữ liệu không đổi thì không vẽ lại
    lastKey = key;
    const loans = state.loans.filter((l) => l._isValid && Number(l.remaining_terms ?? 1) > 0);
    const income = state.mode === 'personal' ? Number(state.income) : 0;
    const now = new Date();
    const months = Array(12).fill(0);
    let lastMonth = 0;
    loans.forEach((l) => {
      const due = new Date(`${l.due_date}T00:00:00`);
      const start = Number.isNaN(due.getTime()) ? 0 : Math.max(0, (due.getFullYear() - now.getFullYear()) * 12 + due.getMonth() - now.getMonth());
      const terms = Number(l.remaining_terms ?? 1);
      for (let i = 0; i < terms && start + i < 12; i++) months[start + i] += Number(l.monthly_payment);
      lastMonth = Math.max(lastMonth, start + terms - 1);
    });
    const end = new Date(now.getFullYear(), now.getMonth() + lastMonth, 1);
    $('forecastNote').textContent = loans.length
      ? `Nếu trả đúng hạn và không mua thêm, bạn hết nợ vào tháng ${end.getMonth() + 1}/${end.getFullYear()}.`
      : 'Bạn không còn khoản nào phải trả.';
    const labels = months.map((_, i) => { const d = new Date(now.getFullYear(), now.getMonth() + i, 1); return `T${d.getMonth() + 1}/${String(d.getFullYear()).slice(2)}`; });
    const datasets = [{ type: 'bar', label: 'Phải trả', data: months, borderRadius: 6,
      backgroundColor: months.map((v) => (!income ? '#8b7cf0' : v > income * 0.5 ? '#ef4444' : v > income * 0.3 ? '#f59e0b' : '#10b981')) }];
    if (income > 0) datasets.push({ type: 'line', label: 'Ngưỡng an toàn 30%', data: months.map(() => income * 0.3), borderColor: '#fbbf24', borderDash: [6, 6], pointRadius: 0 });
    draw('forecastChart', { type: 'bar', data: { labels, datasets }, options: options() });

    // Hai biểu đồ đường: số còn phải trả và tỷ lệ nợ (hoặc số đã trả cộng dồn)
    if (!$('trendGrid')) {
      const card = (id, title) => `<div class="card extra-card"><h3 id="${id}Title">${title}</h3><div class="trend-box"><canvas id="${id}" role="img" aria-labelledby="${id}Title"></canvas></div></div>`;
      $('forecastChart').closest('.card').insertAdjacentHTML('afterend', `<div id="trendGrid">${card('remainChart', 'Số tiền còn phải trả')}${card('ratioChart', 'Tỷ lệ nợ 12 tháng tới')}</div>`);
    }
    let rest = loans.reduce((s, l) => s + Number(l.monthly_payment) * Number(l.remaining_terms ?? 1), 0);
    const total = rest;
    const remain = months.map((v) => (rest = Math.max(0, rest - v)));
    const line = (label, data, color, extra) => ({ label, data, borderColor: color, backgroundColor: `${color}2e`, borderWidth: 3, cubicInterpolationMode: 'monotone', pointRadius: 3, pointHoverRadius: 7, pointBackgroundColor: color, ...extra });
    const trend = (id, lines, format) => {
      const o = options();
      o.maintainAspectRatio = false;
      o.interaction = { mode: 'index', intersect: false };
      o.scales = { ...o.scales, y: { ...o.scales?.y, beginAtZero: true, ticks: { ...o.scales?.y?.ticks, callback: format } } };
      o.plugins = { ...o.plugins, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${format(c.parsed.y)}` } } };
      draw(id, { type: 'line', data: { labels, datasets: lines }, options: o });
    };
    const money = (v) => (v >= 1e6 ? `${+(v / 1e6).toFixed(1)} tr` : vnd(v));
    trend('remainChart', [line('Còn phải trả sau tháng này', remain, '#22d3ee', { fill: true })], money);
    if (income > 0) {
      $('ratioChartTitle').textContent = 'Tỷ lệ nợ 12 tháng tới';
      const flat = (label, v, color) => line(label, months.map(() => v), color, { borderDash: [6, 6], borderWidth: 2, pointRadius: 0, tension: 0 });
      trend('ratioChart', [line('Tỷ lệ nợ', months.map((v) => +((v / income) * 100).toFixed(1)), '#a78bfa', { fill: true }), flat('Cảnh báo 30%', 30, '#fbbf24'), flat('Báo động 50%', 50, '#f87171')], (v) => `${v}%`);
    } else {
      $('ratioChartTitle').textContent = 'Số tiền đã trả cộng dồn';
      trend('ratioChart', [line('Đã trả', remain.map((v) => total - v), '#34d399', { fill: true })], money);
    }

    // Điểm = 100, trừ theo tỷ lệ nợ/thu nhập và số khoản quá hạn
    const overdue = loans.filter((l) => l.is_overdue).length;
    const dti = income > 0 ? (loans.reduce((s, l) => s + Number(l.monthly_payment), 0) / income) * 100 : null;
    const score = dti === null ? null : Math.max(0, Math.round(100 - dti - overdue * 20));
    $('scoreValue').textContent = score ?? '–';
    $('scoreRing').style.setProperty('--score', score ?? 0);
    $('scoreRing').style.setProperty('--ring', score >= 70 ? '#10b981' : score >= 45 ? '#f59e0b' : '#ef4444');
    $('scoreNote').textContent = score === null ? 'Chọn chế độ Cá nhân và nhập thu nhập để chấm điểm.'
      : overdue ? `${overdue} khoản quá hạn đang kéo điểm xuống. Hãy trả các khoản đó trước.`
      : dti > 30 ? `Trả góp đang chiếm ${dti.toFixed(0)}% thu nhập. Tạm ngừng mua trả góp thêm.`
      : `Trả góp chiếm ${dti.toFixed(0)}% thu nhập, trong ngưỡng an toàn.`;

    const rate = (l) => Number(l.late_fee_rate || 0);
    const order = [...loans].sort((a, b) => Number(b.is_overdue) - Number(a.is_overdue)
      || String(a.due_date).localeCompare(String(b.due_date)) || rate(b) - rate(a)).slice(0, 5);
    $('payOrder').replaceChildren(...order.map((l, i) => {
      const li = document.createElement('li');
      const days = Math.round((new Date(`${l.due_date}T00:00:00`) - new Date().setHours(0, 0, 0, 0)) / 864e5);
      const level = l.is_overdue || days < 0 ? 'late' : days <= 14 ? 'soon' : 'ok';
      const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
      const info = el('div', 'pay-info', '');
      info.append(el('b', '', l.item_name), el('small', '', `${l.platform} • hạn ${String(l.due_date).split('-').reverse().join('/')}`));
      info.lastChild.insertAdjacentHTML('afterbegin', window.bnplPlatformLogo?.(l.platform) || '');
      const money = el('div', 'pay-money', '');
      money.append(el('b', '', vnd(l.monthly_payment)),
        el('span', 'pay-chip', level === 'late' ? 'Quá hạn' : days === 0 ? 'Hôm nay' : Number.isFinite(days) ? `Còn ${days} ngày` : 'Chưa rõ hạn'));
      li.className = level;
      li.append(el('span', 'pay-rank', i + 1), info, money);
      return li;
    }));
  };
  let timer;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(render, 150); };
  // script.js cập nhật thanh tỷ lệ nợ và số khoản nợ sau mỗi lần dữ liệu đổi
  [$('dtiText'), $('navLoanCount')].forEach((el) => el && new MutationObserver(schedule).observe(el, { childList: true, characterData: true, subtree: true }));
  schedule();

  // Biểu đồ phí phạt cộng dồn, đọc từ bảng kết quả mô phỏng
  const panel = $('simResultPanel');
  new MutationObserver(() => {
    const rows = [...panel.querySelectorAll('tbody tr')];
    if (!rows.length || panel.querySelector('#penaltyChart')) return;
    panel.insertAdjacentHTML('beforeend', '<div class="chart-box"><canvas id="penaltyChart" role="img" aria-label="Biểu đồ phí phạt cộng dồn theo kỳ"></canvas></div>');
    const data = rows.map((r) => Number(r.cells[2].textContent.replace(/\D/g, '')));
    draw('penaltyChart', { type: 'line', data: { labels: rows.map((_, i) => `Kỳ ${i + 1}`), datasets: [{ label: 'Phạt cộng dồn', data, borderColor: '#f87171', backgroundColor: 'rgba(248,113,113,.2)', fill: true, tension: 0.3 }] }, options: options() });
  }).observe(panel, { childList: true });
});

/* ===== Hướng dẫn sử dụng có màn hình mô phỏng ===== */
(() => {
  const root = document.getElementById('guideApp');
  if (!root) return;
  const f = (label, value, hl) => `<div class="m-field${hl ? ' hl' : ''}"><small>${label}</small>${value}</div>`;
  const row = (a, b, c, hl) => `<div class="m-row${hl ? ' hl' : ''}"><span>${a}</span><b>${b}</b><em>${c}</em></div>`;
  const btn = (t, hl) => `<span class="m-btn${hl ? ' hl' : ''}">${t}</span>`;
  // [tên bước, trang đích, các thao tác, mẹo, màn hình mô phỏng]
  const steps = [
    ['Nhập thu nhập', 'overview', ['Ở đầu trang, chọn chế độ “Cá nhân”.', 'Bấm vào ô “Thu nhập mỗi tháng” và nhập số tiền, ví dụ 10000000.', 'Thanh đo bên cạnh tự tính phần trăm thu nhập đang dành để trả góp.'], 'Thu nhập càng sát thực tế thì cảnh báo càng đúng.',
      f('Chế độ', 'Cá nhân') + f('Thu nhập mỗi tháng (đ)', '10000000', 1) + '<div class="m-bar"><i style="width:33%"></i></div><p>33% thu nhập dành cho trả góp</p>'],
    ['Thêm khoản nợ', 'loans', ['Bấm nút “Thêm khoản nợ” ở đầu menu bên trái.', 'Điền tên món đồ, nền tảng BNPL, dư nợ gốc, số tiền trả mỗi tháng, ngày đến hạn và chế độ tính phí phạt.', 'Bấm “Tính rủi ro” để xem trước, rồi bấm “Thêm khoản nợ” để lưu.'], 'Lấy ngày đến hạn và phí phạt đúng theo hợp đồng trên ứng dụng BNPL.',
      f('Tên món đồ', 'Tai nghe') + f('Nền tảng', 'SPayLater') + f('Dư nợ gốc', '2.700.000 đ') + f('Ngày đến hạn', '10/01/2027') + btn('Thêm khoản nợ', 1)],
    ['Đọc mức rủi ro', 'overview', ['Đến 30%: an toàn.', 'Trên 30% đến 50%: cảnh báo, nên tạm dừng mua trả góp mới.', 'Trên 50% hoặc có khoản quá hạn: báo động đỏ, cần xử lý ngay.'], 'Phần trăm = tiền trả góp mỗi tháng chia cho thu nhập mỗi tháng.',
      row('An toàn', '≤ 30%', 'Xanh') + row('Cảnh báo', '30–50%', 'Vàng', 1) + row('Báo động', '> 50%', 'Đỏ')],
    ['Theo dõi hạn trả', 'alerts', ['Xem bảng trạng thái ở Tổng quan: đỏ là quá hạn, vàng là sắp đến hạn, xanh là ổn.', 'Bấm nút trên bảng để mở đúng danh sách cần xử lý.', 'Mục “Nên trả khoản nào trước” xếp sẵn thứ tự ưu tiên.'], 'Mở trang ít nhất mỗi tuần một lần.',
      row('Quá hạn', '1 khoản', btn('Xử lý ngay', 1)) + row('1. Tai nghe', '900.000 đ', 'còn 10 ngày') + row('2. Điện thoại', '1.500.000 đ', 'còn 18 ngày')],
    ['Đánh dấu đã trả', 'loans', ['Vào “Quản lý khoản nợ” và tìm khoản vừa thanh toán.', 'Bấm dấu ✓ ở cột Thao tác để ghi nhận một kỳ.', 'Bấm nhầm? Chọn “Hoàn tác” trong 8 giây.'], 'Dùng bộ lọc và tiêu đề cột để tìm, sắp xếp nhanh.',
      row('Tai nghe', '900.000 đ', btn('✓', 1)) + row('Điện thoại', '1.500.000 đ', btn('✓')) + '<div class="m-toast">Đã ghi nhận thanh toán · Hoàn tác</div>'],
    ['Mô phỏng phí phạt', 'simulator', ['Mở “Mô phỏng phí phạt” ở menu.', 'Điền thông tin khoản nợ, chọn “Số kỳ mô phỏng trễ hạn” rồi bấm “Tính toán rủi ro”.', 'Đổi số kỳ để so sánh khi trễ 1, 2 hoặc 3 kỳ.'], 'Thử trước để biết cái giá của việc trả trễ.',
      f('Khoản nợ', 'Tai nghe · 900.000 đ') + row('Trễ 1 kỳ', 'phí tăng', '▮') + row('Trễ 2 kỳ', 'tăng thêm', '▮▮') + row('Trễ 3 kỳ', 'cao nhất', '▮▮▮', 1)],
    ['Xuất và sao lưu', 'reports', ['Mở “Báo cáo thống kê”.', 'Bấm “Tải CSV” để xem bằng Excel, “Tải JSON” để sao lưu, “Khôi phục từ JSON” để nạp lại.', 'Ở trang khoản nợ, “Xuất CSV” chỉ xuất đúng những dòng đang lọc.'], 'Sao lưu JSON trước khi đổi máy hoặc xóa lịch sử trình duyệt.',
      row('Báo cáo', '4 khoản', 'sẵn sàng') + btn('Tải CSV') + btn('Tải JSON', 1)],
  ];
  root.innerHTML = `<div class="guide"><ol>${steps.map((s, i) => `<li><button type="button" data-i="${i}"><span>${i + 1}</span>${s[0]}</button></li>`).join('')}</ol><div class="g-text"></div><div class="mock" aria-label="Màn hình mô phỏng"><div class="m-top"><i></i><i></i><i></i><span></span></div><div class="m-body"></div></div></div>`;
  const q = (s) => root.querySelector(s);
  let current = 0;
  const show = (i) => {
    current = i;
    const [title, view, actions, tip, screen] = steps[i];
    root.querySelectorAll('[data-i]').forEach((b) => b.setAttribute('aria-current', String(Number(b.dataset.i) === i)));
    q('.g-text').innerHTML = `<h3>Bước ${i + 1}: ${title}</h3><ul>${actions.map((a) => `<li>${a}</li>`).join('')}</ul><p class="g-tip">Mẹo: ${tip}</p><a class="btn btn-outline" href="#${view}">Làm thử ngay</a> <button type="button" class="btn btn-outline" data-next>Bước tiếp theo</button>`;
    q('.m-top span').textContent = title;
    q('.m-body').innerHTML = screen;
  };
  root.addEventListener('click', (e) => {
    const step = e.target.closest('[data-i]');
    if (step) show(Number(step.dataset.i));
    if (e.target.closest('[data-next]')) show((current + 1) % steps.length);
  });
  show(0);
})();

/* ===== Danh sách chọn bo góc, mượt, có logo nền tảng (màn cảm ứng vẫn dùng bộ chọn của máy) ===== */
(() => {
  let menu = null;
  let owner = null;
  const close = (refocus) => {
    if (!menu) return;
    const old = menu;
    const select = owner;
    menu = owner = null;
    select.removeAttribute('aria-expanded');
    old.classList.add('out');
    setTimeout(() => old.remove(), 160);
    if (refocus) select.focus();
  };
  const open = (select) => {
    close();
    owner = select;
    select.setAttribute('aria-expanded', 'true');
    select.focus();
    menu = document.createElement('div');
    menu.className = 'dd-menu';
    menu.setAttribute('role', 'listbox');
    [...select.options].forEach((opt, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.disabled = opt.disabled;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(i === select.selectedIndex));
      item.textContent = opt.textContent;
      item.insertAdjacentHTML('afterbegin', window.bnplPlatformLogo?.(opt.textContent) || '');
      item.addEventListener('click', () => {
        const changed = select.selectedIndex !== i;
        select.selectedIndex = i;
        close(true);
        if (changed) ['input', 'change'].forEach((type) => select.dispatchEvent(new Event(type, { bubbles: true })));
      });
      menu.appendChild(item);
    });
    menu.addEventListener('click', (e) => e.stopPropagation());
    (select.closest('.modal-overlay') || document.body).appendChild(menu);
    const r = select.getBoundingClientRect();
    const below = innerHeight - r.bottom - 12;
    const up = below < Math.min(menu.scrollHeight, 220) && r.top > below;
    menu.style.minWidth = `${r.width}px`;
    menu.style.maxHeight = `${Math.min(320, up ? r.top - 12 : below)}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
    if (up) { menu.style.bottom = `${innerHeight - r.top + 6}px`; menu.classList.add('up'); }
    else menu.style.top = `${r.bottom + 6}px`;
    menu.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
  };

  document.addEventListener('mousedown', (e) => {
    const select = e.target.closest('select');
    if (select && !select.disabled && !select.multiple && matchMedia('(pointer: fine)').matches) {
      e.preventDefault();
      if (owner === select) close(); else open(select);
    } else if (menu && !menu.contains(e.target)) close();
  }, true);

  window.addEventListener('keydown', (e) => {
    if (!menu) {
      if (e.target.matches?.('select') && ['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) { e.preventDefault(); open(e.target); }
      return;
    }
    if (e.key === 'Tab') { close(true); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    const at = items.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) { e.preventDefault(); items[(to + items.length) % items.length]?.focus(); }
  }, true);

  window.addEventListener('scroll', (e) => { if (menu && !menu.contains(e.target)) close(); }, true);
  window.addEventListener('resize', () => close());
  window.addEventListener('hashchange', () => close());
})();
