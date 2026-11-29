(function () {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
  let deferred = null;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const bar = document.createElement('div');
  bar.className = 'no-print';
  bar.style.cssText = 'position:fixed;bottom:calc(12px + env(safe-area-inset-bottom));left:12px;z-index:60;display:flex;flex-direction:column;gap:8px';
  const mk = (txt, fn) => {
    const b = document.createElement('button');
    b.textContent = txt; b.onclick = fn;
    b.style.cssText = 'display:none;padding:10px 14px;border-radius:14px;background:#0f766e;color:#fff;font:700 13px Cairo,sans-serif;border:0;box-shadow:0 6px 18px rgba(0,0,0,.25)';
    bar.appendChild(b); return b;
  };
  const inst = mk('📲 تثبيت التطبيق', async () => {
    if (deferred) { deferred.prompt(); await deferred.userChoice; deferred = null; inst.style.display = 'none'; }
    else alert('على الآيفون: اضغط زر المشاركة ثم "إضافة إلى الشاشة الرئيسية".');
  });
  const notif = mk('🔔 تفعيل التنبيهات', async () => { await Notification.requestPermission(); refresh(); });
  function refresh() {
    notif.style.display = window.Notification && Notification.permission === 'default' && typeof state !== 'undefined' && state.session.mode === 'staff' ? 'block' : 'none';
  }
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; if (!standalone) inst.style.display = 'block'; });
  addEventListener('appinstalled', () => (inst.style.display = 'none'));
  if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone) inst.style.display = 'block';
  addEventListener('sb:login', refresh);
  document.addEventListener('visibilitychange', refresh);
  document.body.appendChild(bar);
})();
