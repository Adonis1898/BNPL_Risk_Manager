// Hiện dần khi cuộn và thanh tiến độ cuộn trang
(() => {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !window.IntersectionObserver) return;
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.remove('reveal');
    io.unobserve(e.target);
  }), { threshold: 0.08 });
  document.querySelectorAll('.view-section .card').forEach((el) => { el.classList.add('reveal'); io.observe(el); });
  const bar = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'scrollBar' }));
  document.addEventListener('scroll', (e) => {
    const el = e.target === document ? document.documentElement : e.target;
    const max = el.scrollHeight - el.clientHeight;
    if (max > 200) bar.style.transform = `scaleX(${el.scrollTop / max})`;
  }, true);
})();

// Chữ trong biểu đồ dùng cùng phông với trang
if (window.Chart) {
  window.Chart.defaults.font.family = "'Be Vietnam Pro', system-ui, sans-serif";
  document.fonts?.ready.then(() => Object.values(window.Chart.instances).forEach((c) => c.update('none')));
}
