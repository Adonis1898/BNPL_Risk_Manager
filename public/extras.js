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
