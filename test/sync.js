/* طبقة Supabase: مزامنة البيانات + تسجيل الدخول + إدارة المستخدمين.
   تُحمَّل بعد سكربت المنظومة وتستبدل دوال المزامنة/الدخول دون تغيير باقي الكود. */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const KEYS = { facilities: 'id', departments: 'id', apps: 'id', assets: 'barcode', inventory: 'code', tickets: 'id', outages: 'id', notifications: 'id' };
  const NEWEST_FIRST = ['tickets', 'outages', 'notifications'];
  const GUEST_INSERT = ['tickets', 'outages', 'notifications'];
  const BASE = ['facilities', 'departments', 'apps'];

  // معرّفات لا تتصادم بين الأجهزة (تستخدمها المنظومة عند إنشاء بلاغ/توقف)
  window.newRecordSuffix = () => Date.now().toString(36).slice(-6).toUpperCase() + Math.random().toString(36).slice(2, 4).toUpperCase();

// امسح بيانات العرض التجريبي مبكرًا حتى لا تظهر حتى لو تعذر الاتصال بالسحابة.
  ['assets', 'inventory', 'tickets', 'outages', 'notifications', 'users'].forEach((k) => { state[k] = []; });

  const configured = CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && !/YOUR-/.test(CFG.SUPABASE_URL + CFG.SUPABASE_ANON_KEY);
  if (!configured || !window.supabase) { console.warn('Supabase غير مُعدّ — تم تعطيل بيانات العرض التجريبي.'); return; }

  const db = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  const SB = (window.SB = { db, snap: {}, busy: false, dirty: false, fails: 0 });
  const $ = (id) => document.getElementById(id);
  const val = (id) => ($(id)?.value || '').trim();
  const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
  const emailOf = (u) => `${String(u).trim().toLowerCase()}@${CFG.LOGIN_DOMAIN || 'helpdesk.local'}`;
  const gateSession = () => ({ mode: 'gate', userId: null, userName: '', phone: '', role: 'guest', roleLabel: '', facilityId: '', facilityIds: [], permissions: [] });
  const canReadInventory = () => hasPermission('admin_panel') || (state.session?.role === 'storekeeper' && hasPermission('inventory_manage'));

  /* ---------- مؤشر المزامنة ---------- */
  function setSync(st, detail) {
    const L = { syncing: 'مزامنة سحابية: جاري المزامنة...', synced: 'مزامنة سحابية: متصل', error: 'مزامنة سحابية: تعذر الاتصال', offline: 'مزامنة سحابية: غير متصل (سيُرسل لاحقًا)' };
    const now = getCurrentFormattedDateTime();
    state.cloudSync.status = st;
    state.cloudSync.label = L[st];
    state.cloudSync.detail = detail || (st === 'synced' ? `تمت المزامنة (${now})` : L[st]);
    if (st === 'synced') state.cloudSync.lastSyncedAt = now;
    renderActivityAndSyncIndicators();
  }

  /* ---------- تحميل البيانات ---------- */
  async function fetchAll(table) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from(table).select('collection,id,data,created_at')
        .order('created_at', { ascending: false }).order('id').range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }

  async function loadUsers() {
    const { data, error } = await db.from('hd_profiles').select('*').order('created_at');
    if (error) throw error;
    state.users = data.map((p) => ({ id: p.id, username: p.username, ...p.data }));
  }

  async function loadData() {
    const staff = state.session.mode === 'staff';
    let rows;
    if (staff) {
      rows = await fetchAll('hd_records');
    } else {
      rows = await fetchAll('hd_public_records');
    }
    const by = {};
    Object.keys(KEYS).forEach((k) => (by[k] = []));
    rows.forEach((r) => by[r.collection] && by[r.collection].push(r));
    Object.keys(KEYS).forEach((k) => {
      const desc = NEWEST_FIRST.includes(k);
      const list = by[k].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : ((a.created_at < b.created_at) === desc ? 1 : -1)));
      if (list.length || !BASE.includes(k)) state[k] = list.map((r) => r.data);
      SB.snap[k] = new Map(state[k].map((o) => [String(o[KEYS[k]]), JSON.stringify(o)]));
    });
    if (staff && hasPermission('admin_panel')) await loadUsers(); else state.users = [];
    populateSelectOptions();
    generateAutoInventoryCode();
    refreshViews();
  }

  /* ---------- الإرسال (فروقات فقط) ---------- */
  async function pushChanges() {
    if (SB.busy) { SB.dirty = true; return false; }
    SB.busy = true;
    try {
      do {
        SB.dirty = false;
        const guest = state.session.mode !== 'staff';
        for (const k of Object.keys(KEYS)) {
          const cur = new Map(state[k].map((o) => [String(o[KEYS[k]]), o]));
          const old = SB.snap[k] || (SB.snap[k] = new Map());
          const up = [], del = [];
          cur.forEach((o, id) => { const s = JSON.stringify(o); if (old.get(id) !== s) up.push({ collection: k, id, data: o, s }); });
          old.forEach((s, id) => { if (!cur.has(id)) del.push(id); });
          if (guest) {
            const ins = up.filter((r) => !old.has(r.id) && GUEST_INSERT.includes(k));
            for (const part of chunks(ins, 100)) {
              const { error } = await db.from('hd_records').insert(part.map(({ collection, id, data }) => ({ collection, id, data })));
              if (error) throw error;
            }
            up.forEach((r) => old.set(r.id, r.s)); // تعديلات الزائر غير المسموحة تُهمل
            continue;
          }
          for (const part of chunks(up, 300)) {
            const { error } = await db.from('hd_records').upsert(part.map(({ collection, id, data }) => ({ collection, id, data })), { onConflict: 'collection,id' });
            if (error) throw error;
            part.forEach((r) => old.set(r.id, r.s));
          }
          for (const part of chunks(del, 100)) {
            const { error } = await db.from('hd_records').delete().eq('collection', k).in('id', part);
            if (error) throw error;
            part.forEach((id) => old.delete(id));
          }
        }
      } while (SB.dirty);
      SB.fails = 0;
      setSync('synced');
    } catch (e) {
      console.error('sync error', e);
      SB.fails++;
      setSync(navigator.onLine ? 'error' : 'offline', e.message);
      clearTimeout(SB.retry);
      SB.retry = setTimeout(pushChanges, Math.min(60000, 4000 * 2 ** SB.fails));
      return false;
    } finally {
      SB.busy = false;
    }
    return true;
  }

  window.markCloudSyncPendingAndSync = function () {
    setSync('syncing');
    clearTimeout(SB.timer);
    SB.timer = setTimeout(pushChanges, 400);
  };

  window.triggerCloudSyncNow = async function () {
    try {
      const synced = await pushChanges();
      if (!synced) {
        showBanner('لم تكتمل المزامنة. راجع حالة الاتصال ورسالة الخطأ ثم أعد المحاولة.', 'error');
        return;
      }
      await loadData();
      refreshViews();
      showBanner('تمت مزامنة البيانات مع السحابة.');
    } catch (e) { showBanner('تعذرت المزامنة: ' + e.message, 'error'); }
  };

  /* ---------- التحديث اللحظي من الأجهزة الأخرى ---------- */
  function refreshViews() {
    ['updateOutageEmergencyBanner', 'renderFacilityAppOutageBoxes', 'renderNotifications', 'renderTicketsList',
      'renderAssets', 'renderAppsAndOutages', 'renderInventory', 'renderAdminUsersTable'].forEach((f) => { try { window[f](); } catch (e) { /* تجاهل */ } });
    try { if (state.activeTab === 'dashboard') renderDashboard(); if (state.activeTab === 'reports') renderReports(); } catch (e) { /* تجاهل */ }
  }

  function notifyNew(n) {
    if (state.session.mode !== 'staff' || !getUserScopedNotifications().some((x) => x.id === n.id)) return;
    showBanner(n.text);
    try { navigator.vibrate && navigator.vibrate(150); } catch (e) { /* تجاهل */ }
    if (document.hidden && window.Notification && Notification.permission === 'granted') {
      navigator.serviceWorker?.ready.then((r) => r.showNotification('منظومة الدعم الفني', { body: n.text, icon: './icons/icon-192.png', dir: 'rtl', lang: 'ar' }));
    }
  }

  function onRemoteChange(p) {
    const r = p.eventType === 'DELETE' ? p.old : p.new;
    const k = r && r.collection;
    if (!KEYS[k]) return;
    const arr = state[k], snap = SB.snap[k] || (SB.snap[k] = new Map());
    const idx = arr.findIndex((o) => String(o[KEYS[k]]) === r.id);
    if (p.eventType === 'DELETE') {
      if (idx > -1) arr.splice(idx, 1);
      snap.delete(r.id);
    } else {
      const s = JSON.stringify(r.data);
      if (snap.get(r.id) === s) return; // صدى تغييرنا نحن
      snap.set(r.id, s);
      if (idx > -1) arr[idx] = r.data; else if (NEWEST_FIRST.includes(k)) arr.unshift(r.data); else arr.push(r.data);
      if (k === 'notifications' && p.eventType === 'INSERT') notifyNew(r.data);
    }
    clearTimeout(SB.rt);
    SB.rt = setTimeout(refreshViews, 250);
  }

  function mapPersistentNotification(row) {
    return {
      id: row.id,
      userId: row.recipient_id,
      text: row.message || row.title || 'لديك إشعار جديد',
      time: row.created_at ? new Date(row.created_at).toLocaleString('ar-EG') : '',
      read: !!row.read_at,
      isPersistent: true,
      notificationType: row.notification_type,
      requestId: row.request_id,
      itemId: row.item_id || (row.metadata && (row.metadata.ticket_id || row.metadata.item_id)) || '',
      createdAt: row.created_at
    };
  }

  async function loadPersistentNotifications() {
    if (state.session.mode !== 'staff' || !state.session.userId) return;
    const { data, error } = await db.from('app_notifications')
      .select('id,recipient_id,notification_type,title,message,request_id,item_id,metadata,created_at,read_at')
      .eq('recipient_id', state.session.userId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw error;
    state.notifications = state.notifications.filter((n) => !n.isPersistent);
    const rows = (data || []).map(mapPersistentNotification);
    state.notifications = rows.concat(state.notifications);
    renderNotifications();
  }

  function onPersonalNotificationChange(payload) {
    const row = payload.new || payload.old;
    if (!row || row.recipient_id !== state.session.userId) return;
    if (payload.eventType === 'DELETE') {
      state.notifications = state.notifications.filter((n) => n.id !== row.id);
      renderNotifications();
      return;
    }
    const mapped = mapPersistentNotification(row);
    const index = state.notifications.findIndex((n) => n.id === mapped.id);
    if (index >= 0) state.notifications[index] = mapped;
    else state.notifications.unshift(mapped);
    renderNotifications();
    if (payload.eventType === 'INSERT') notifyNew(mapped);
  }

  window.markAllUserNotificationsRead = async function () {
    if (state.session.mode === 'staff' && state.session.userId) {
      const { error } = await db.from('app_notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('recipient_id', state.session.userId)
        .is('read_at', null);
      if (error) {
        showBanner('تعذر تحديث حالة الإشعارات: ' + error.message, 'error');
        return;
      }
    }
    state.notifications.forEach((n) => { n.read = true; });
    renderNotifications();
  };

  function subscribe() {
    if (SB.ch) db.removeChannel(SB.ch);
    SB.ch = db.channel('records-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'hd_records' }, onRemoteChange)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'app_notifications',
        filter: 'recipient_id=eq.' + state.session.userId
      }, onPersonalNotificationChange)
      .subscribe();
  }

  /* ---------- تسجيل الدخول والخروج ---------- */
  async function enterStaff() {
    const { data: { user } } = await db.auth.getUser();
    if (!user) return false;
    const { data: prof } = await db.from('hd_profiles').select('*').eq('id', user.id).maybeSingle();
    if (!prof) { showBanner('هذا الحساب غير مفعّل في المنظومة. راجع مدير النظام.', 'error'); return false; }
    const d = prof.data || {}, perms = d.permissions || [], inf = inferRoleFromPermissions(perms);
    const roleLabels = { admin: 'مدير النظام', facility_manager: 'مدير المنشأة', technician: 'مهندس الدعم الفني', storekeeper: 'أمين المخزن', work_order_manager: 'مسؤول أوامر الشغل', digital_transformation: 'مسؤول التحول الرقمي' };
    const effectiveRole = Object.prototype.hasOwnProperty.call(roleLabels, d.role) ? d.role : inf.role;
    const effectiveRoleLabel = roleLabels[effectiveRole] || d.roleLabel || inf.roleLabel;
    state.session = {
      mode: 'staff', userId: prof.id, userName: d.name || prof.username, phone: d.phone || '',
      role: effectiveRole, roleLabel: effectiveRoleLabel,
      facilityId: (d.facilityIds || [])[0] || 'FAC-01', facilityIds: [...(d.facilityIds || [])], permissions: [...perms]
    };
    state.activeTab = hasPermission('dashboard_view') ? 'dashboard' : 'tickets';
    await loadData();
    await loadPersistentNotifications();
    subscribe();
    if (SB.notificationPoll) clearInterval(SB.notificationPoll);
    SB.notificationPoll = setInterval(() => {
      if (state.session.mode === 'staff' && document.visibilityState !== 'hidden') {
        loadPersistentNotifications().catch((e) => console.warn('تعذر تحديث إشعارات المستخدم:', e));
      }
    }, 10000);
    applySessionPermissions();
    window.dispatchEvent(new Event('sb:login'));
    return true;
  }

  window.handleStaffLogin = async function (event) {
    event.preventDefault();
    const u = val('staff-login-user'), p = $('staff-login-pass')?.value || '';
    if (!u || !p) return showBanner('أدخل اسم المستخدم وكلمة المرور.', 'error');
    const { error } = await db.auth.signInWithPassword({ email: emailOf(u), password: p });
    if (error) return showBanner('اسم المستخدم أو كلمة المرور غير صحيحة.', 'error');
    try {
      if (await enterStaff()) showBanner(`تم تسجيل الدخول بنجاح بصلاحية: ${state.session.roleLabel}`);
      else { state.session = gateSession(); await db.auth.signOut(); }
    } catch (e) { showBanner('تعذر تحميل البيانات: ' + e.message, 'error'); }
    if ($('staff-login-pass')) $('staff-login-pass').value = '';
  };

  window.logoutToGate = async function () {
    state.session = gateSession();
    if (SB.ch) { db.removeChannel(SB.ch); SB.ch = null; }
    if (SB.notificationPoll) { clearInterval(SB.notificationPoll); SB.notificationPoll = null; }
    await db.auth.signOut();
    try { await loadData(); } catch (e) { /* تجاهل */ }
    applySessionPermissions();
  };

  db.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT' && state.session.mode === 'staff') window.logoutToGate(); });

  /* ---------- إدارة المستخدمين (أدمن) ---------- */
  // دالة حفظ المستخدمين وصلاحياتهم.
  window.saveUserWithPermissions = async function (event) {
    event.preventDefault();
    if (!hasPermission('admin_panel')) return showBanner('ليس لديك صلاحية حفظ أو تعديل المستخدمين.', 'error');
    const editId = val('usr-edit-id'), name = val('usr-name'), pass = val('usr-password');
    const perms = getCheckedPermissionKeys(), role = val('usr-role');
    const roleLabels = { admin: 'مدير النظام', facility_manager: 'مدير المنشأة', technician: 'مهندس الدعم الفني', storekeeper: 'أمين المخزن', work_order_manager: 'مسؤول أوامر الشغل', digital_transformation: 'مسؤول التحول الرقمي' };
    const roleLabel = roleLabels[role];
    if (!roleLabel) return showBanner('اختر الدور الوظيفي للمستخدم.', 'error');
    let fac = [];
    if (role === 'facility_manager') { const f = val('usr-single-facility') || state.facilities[0]?.id; if (f) fac = [f]; }
    else fac = Array.from(document.querySelectorAll('.usr-fac-chk:checked')).map((el) => el.value);
    const existing = state.users.find((u) => u.id === editId);
    const username = (existing ? existing.username : val('usr-username')).toLowerCase();
    if (!name || !username) return;
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) return showBanner('اسم المستخدم: حروف إنجليزية صغيرة وأرقام و . _ - فقط (3 إلى 30).', 'error');
    const data = { name, role, roleLabel, facilityIds: fac, permissions: perms };
    try {
      if (pass && pass.length < 6) throw new Error('كلمة المرور 6 أحرف على الأقل.');
      if (editId) {
        const { error } = await db.from('hd_profiles').update({ data }).eq('id', editId);
        if (error) throw error;
        if (pass) { const r = await db.rpc('hd_admin_set_password', { target: editId, new_password: pass }); if (r.error) throw r.error; }
      } else {
        if (!pass) throw new Error('أدخل كلمة مرور (6 أحرف على الأقل) للمستخدم الجديد.');
        // db.functions.invoke يرسل توكن الجلسة الحالية تلقائيًا في Authorization
        const { data: res, error: fe } = await db.functions.invoke('admin-create-user', {
          body: { username, password: pass, profileData: data }
        });
        if (fe) {
          let detail = fe.message || 'خطأ غير معروف';
          try {
            const status = fe.context && fe.context.status;
            const j = await fe.context.json();
            detail = `HTTP ${status} — ` + (j.stage ? `[${j.stage}] ${j.message}` : (j.message || JSON.stringify(j)));
          } catch (_) { /* خطأ شبكة/CORS: لا يوجد رد قابل للقراءة */ }
          throw new Error(detail);
        }
        if (!res || res.ok !== true) throw new Error((res && res.message) || 'رد غير متوقع من الدالة');
      }
      await loadUsers();
      resetUserForm();
      populateSelectOptions();
      renderAdminUsersTable();
      recordProgramActivity(`حفظ صلاحيات المستخدم (${name}) — الدور: ${roleLabel}`);
      showBanner(`تم حفظ المستخدم (${name}) بصلاحياته (${perms.length} صلاحية)`);
    } catch (e) {
      console.error('saveUser failed:', e);
      showBanner('تعذر الحفظ: ' + (e.message || e), 'error');
    }
  };

  window.applyUserPasswordChange = async function (userId) {
    const u = state.users.find((x) => x.id === userId), p = val('modal-new-user-password');
    if (!u || p.length < 6) return showBanner('كلمة المرور 6 أحرف على الأقل.', 'error');
    const { error } = await db.rpc('hd_admin_set_password', { target: userId, new_password: p });
    if (error) return showBanner('تعذر تغيير كلمة المرور: ' + error.message, 'error');
    closeUserActionModal();
    recordProgramActivity(`تغيير كلمة المرور للمستخدم (${u.name})`);
    showBanner(`تم تحديث كلمة المرور للمستخدم (${u.name}) بنجاح.`);
  };

  window.executeDeleteUser = async function (userId) {
    const t = state.users.find((x) => x.id === userId);
    if (!t || t.username === 'admin') return;
    const { error } = await db.rpc('hd_admin_delete_user', { target: userId });
    if (error) return showBanner('تعذر حذف المستخدم: ' + error.message, 'error');
    await loadUsers();
    closeUserActionModal();
    populateSelectOptions();
    renderAdminUsersTable();
    recordProgramActivity(`حذف المستخدم (${t.name})`);
    showBanner(`تم حذف المستخدم (${t.name}) بنجاح.`);
  };

  /* ---------- الإقلاع ---------- */
  window.addEventListener('online', () => { setSync('syncing'); pushChanges(); });
  window.addEventListener('offline', () => setSync('offline'));
  window.addEventListener('load', async () => {
    try {
      setSync('syncing');
      const { data: { session } } = await db.auth.getSession();
      if (!(session && (await enterStaff()))) {
        if (session) await db.auth.signOut();
        state.session = gateSession();
        await loadData();
        applySessionPermissions();
      }
      setSync('synced');
    } catch (e) {
      console.error(e);
      setSync(navigator.onLine ? 'error' : 'offline', e.message);
    }
  });
})();
