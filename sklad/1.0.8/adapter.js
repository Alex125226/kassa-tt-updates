/* «Склад МОРОЗ» для компьютера: общая база на сервере Supabase (та же, что у «Учёт ТТ»; данные склада — разделы sk_*).
   Подставляет window.claude.use("db" | "downloads" | "user") поверх Supabase, показывает вход,
   управление пользователями (для администратора) и делает ежедневную локальную резервную копию. */
(() => {
  "use strict";
  const CFG = {
    url: "https://fmpktiwswhgimzkargob.supabase.co",
    key: "sb_publishable_ZSAHvaUbBuiC9D2jvCJq3A_K42XZBcS",
  };
  const COLS = ["items", "suppliers", "shops", "docs", "settings"];
  const PFX = "sk_", dbCol = c => PFX + c, appCol = c => String(c || "").startsWith(PFX) ? c.slice(PFX.length) : null;
  const ROLE_NAMES = {admin: "Адміністратор", manager: "Менеджер", operator: "Оператор"};
  const ROLE_HINT = {admin: "усе + користувачі", manager: "усі документи й довідники", operator: "лише документи й графік"};
  window.__desktop = false;     // общая база, а не файл на компьютере
  window.__cloud = {};

  const sb = window.supabase.createClient(CFG.url, CFG.key, {auth: {persistSession: true, autoRefreshToken: true, storageKey: "sklad-moroz-auth"}});
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));

  /* ---------- styles for overlays ---------- */
  const css = document.createElement("style");
  css.textContent = `
  .cl-ov{position:fixed;inset:0;z-index:200;background:var(--bg,#EEF2F4);display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto}
  .cl-ov.dim{background:rgba(8,18,24,.55);align-items:flex-start}
  .cl-box{background:var(--panel,#fff);color:var(--ink,#14212B);border:1px solid var(--line,#D9E1E6);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.25);width:100%;max-width:420px;padding:26px 24px;display:grid;gap:14px;font-family:var(--f-body,system-ui)}
  .cl-box.wide{max-width:980px}
  .cl-box h2{margin:0;font-family:var(--f-display,system-ui);font-weight:500;font-size:20px}
  .cl-box label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted,#5B6B78)}
  .cl-box input,.cl-box select{font:inherit;font-size:14px;color:var(--ink,#14212B);background:var(--panel,#fff);border:1px solid var(--line,#D9E1E6);border-radius:8px;padding:8px 10px}
  .cl-err{color:var(--neg,#B42318);font-size:13px;min-height:1em}
  .cl-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between}
  .cl-tbl{width:100%;border-collapse:collapse;font-size:13px}
  .cl-tbl th{text-align:left;font-size:12px;color:var(--muted,#5B6B78);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--line,#D9E1E6)}
  .cl-tbl td{padding:6px 8px;border-bottom:1px solid var(--line,#D9E1E6);vertical-align:middle}
  .cl-net{position:fixed;right:16px;bottom:16px;z-index:250;background:var(--neg,#B42318);color:#fff;padding:8px 14px;border-radius:10px;font-size:13px;box-shadow:0 6px 24px rgba(0,0,0,.2)}
  .cl-me{font-size:11.5px;color:var(--rail-muted,#7F98A6);margin:6px 10px 0;line-height:1.4}
  .cl-me a{color:var(--rail-acc,#7CD0EA);cursor:pointer;text-decoration:none;margin-right:10px}
  `;
  document.head.appendChild(css);

  /* ---------- auth ---------- */
  let me = null; // {id, email, name, role}
  let authResolve; const authed = new Promise(r => authResolve = r);

  async function fn(body, name){
    const {data, error} = await sb.functions.invoke(name || "users", {body});
    if (error) { let msg = error.message; try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (_) {} throw new Error(msg); }
    if (data && data.error) throw new Error(data.error);
    return data;
  }
  function overlay(html, dim){ const o = document.createElement("div"); o.className = "cl-ov" + (dim ? " dim" : ""); o.innerHTML = html; document.body.appendChild(o); return o; }
  const ruAuthErr = m => /invalid login/i.test(m) ? "Невірний email або пароль." : /banned|disabled/i.test(m) ? "Користувача вимкнув адміністратор." : /fetch|network|failed to/i.test(m) ? "Немає зв'язку з сервером. Перевірте інтернет." : m;

  async function loadMe(){
    const {data: {user}} = await sb.auth.getUser();
    if (!user) return null;
    const {data, error} = await sb.from("profiles").select("name, role, active, email").eq("user_id", user.id).maybeSingle();
    if (error) throw error;
    if (!data || !data.active) { await sb.auth.signOut(); throw new Error("Доступ вимкнено. Зверніться до адміністратора."); }
    return {id: user.id, email: data.email || user.email, name: data.name, role: data.role};
  }

  async function showLogin(msg){
    let first = false;
    try { first = !(await fn({action: "status"})).hasUsers; } catch (_) {}
    const o = overlay(first ? `<form class="cl-box" autocomplete="on">
        <h2>Перший запуск</h2><div style="font-size:13px;color:var(--muted)">Створіть адміністратора спільної бази. Потім у меню «Користувачі» ви додасте інших працівників.</div>
        <label>Ваше ім'я<input name="name" required value=""></label>
        <label>Email (логін)<input name="email" type="email" required autocomplete="username"></label>
        <label>Пароль (не менше 8 символів)<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
        <label>Пароль ще раз<input name="password2" type="password" minlength="8" required autocomplete="new-password"></label>
        <div class="cl-err"></div><button class="btn pri" type="submit">Створити й увійти</button></form>`
      : `<form class="cl-box" autocomplete="on">
        <h2>Склад МОРОЗ</h2><div style="font-size:13px;color:var(--muted)">Вхід до спільної бази (ті самі логін і пароль, що в «Учёт ТТ»)</div>
        <label>Email<input name="email" type="email" required autocomplete="username"></label>
        <label>Пароль<input name="password" type="password" required autocomplete="current-password"></label>
        <div class="cl-err">${esc(msg || "")}</div><button class="btn pri" type="submit">Увійти</button>
        <div style="font-size:12px;color:var(--muted)"><a href="#" data-forgot style="color:var(--accent)">Забули пароль?</a> Новий пароль можна задати через лист на ваш email.</div></form>`);
    const f = o.querySelector("form"), err = o.querySelector(".cl-err");
    f.querySelector("input").focus();
    o.querySelector("[data-forgot]")?.addEventListener("click", ev => { ev.preventDefault(); o.remove(); recoverBox(f.email?.value || ""); });
    f.addEventListener("submit", async e => {
      e.preventDefault(); err.textContent = ""; const b = f.querySelector("button[type=submit]"); b.disabled = true;
      const v = Object.fromEntries(new FormData(f));
      try {
        if (first) {
          if (v.password !== v.password2) throw new Error("Паролі не збігаються.");
          await fn({action: "bootstrap", email: v.email, password: v.password, name: v.name});
        }
        const {error} = await sb.auth.signInWithPassword({email: String(v.email).trim().toLowerCase(), password: v.password});
        if (error) throw error;
        me = await loadMe(); o.remove(); started();
      } catch (ex) { err.textContent = ruAuthErr(ex.message || String(ex)); b.disabled = false; }
    });
  }
  function started(){ window.__cloud.me = me; authResolve(me); }
  /* ---------- forgotten password: email link → paste it here → set a new password ---------- */
  function recoverBox(email){
    const o = overlay(`<form class="cl-box" autocomplete="off">
      <h2>Новий пароль</h2>
      <div style="font-size:13px;color:var(--muted)">1. Вкажіть email і натисніть «Надіслати лист».</div>
      <label>Email<input name="email" type="email" required value="${esc(email)}"></label>
      <button class="btn" type="button" data-send>Надіслати лист</button>
      <div style="font-size:13px;color:var(--muted)">2. Відкрийте лист «Reset Your Password». <b>Не натискайте посилання в листі</b> — натисніть на нього правою кнопкою миші → «Копіювати адресу посилання» і вставте сюди. Якщо в листі є код із цифр — можна вставити код. Якщо ви вже натиснули посилання і відкрилася сторінка «localhost» — скопіюйте адресу цієї сторінки повністю й вставте її.</div>
      <label>Посилання або код із листа<input name="link"></label>
      <label>Новий пароль (не менше 8 символів)<input name="p1" type="password" minlength="8" autocomplete="new-password"></label>
      <label>Новий пароль ще раз<input name="p2" type="password" minlength="8" autocomplete="new-password"></label>
      <div class="cl-err"></div>
      <div class="cl-row"><button class="btn" type="button" data-back>Назад до входу</button><button class="btn pri" type="submit">Зберегти пароль і увійти</button></div></form>`);
    const f = o.querySelector("form"), err = o.querySelector(".cl-err");
    const say = (t, ok) => { err.textContent = t; err.style.color = ok ? "var(--pos,#167A3E)" : ""; };
    o.querySelector("[data-back]").addEventListener("click", () => { o.remove(); showLogin(); });
    o.querySelector("[data-send]").addEventListener("click", async ev => {
      const em = String(f.email.value || "").trim().toLowerCase(); if (!em) return say("Вкажіть email.");
      ev.target.disabled = true; say("Надсилаю…", true);
      const {error} = await sb.auth.resetPasswordForEmail(em);
      ev.target.disabled = false;
      if (error) return say(/rate|limit|seconds/i.test(error.message) ? "Лист уже надсилався нещодавно. Зачекайте хвилину-дві й перевірте пошту (і папку «Спам»)." : ruAuthErr(error.message));
      say("Лист надіслано. Перевірте пошту, зокрема папку «Спам».", true);
    });
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); say("");
      const em = String(f.email.value || "").trim().toLowerCase(), raw = String(f.link.value || "").trim();
      if (f.p1.value.length < 8) return say("Пароль — не менше 8 символів.");
      if (f.p1.value !== f.p2.value) return say("Паролі не збігаються.");
      if (!raw) return say("Вставте посилання або код із листа.");
      const b = f.querySelector("button[type=submit]"); b.disabled = true;
      try {
        let res;
        const hp = new URLSearchParams((raw.split("#")[1] || ""));
        if (hp.get("access_token") && hp.get("refresh_token")) res = await sb.auth.setSession({access_token: hp.get("access_token"), refresh_token: hp.get("refresh_token")});
        else if (/^\d{6,10}$/.test(raw)) res = await sb.auth.verifyOtp({email: em, token: raw, type: "recovery"});
        else {
          let tok = ""; try { const u = new URL(raw); tok = u.searchParams.get("token") || u.searchParams.get("token_hash") || ""; } catch (_) {}
          if (!tok) throw new Error("У посиланні немає коду. Скопіюйте адресу посилання з листа повністю.");
          res = await sb.auth.verifyOtp({token_hash: tok, type: "recovery"});
        }
        if (res.error) throw new Error(/expired|invalid/i.test(res.error.message) ? "Посилання застаріло або вже використане. Надішліть лист ще раз." : res.error.message);
        const {error} = await sb.auth.updateUser({password: f.p1.value});
        if (error) throw error;
        me = await loadMe(); o.remove(); started();
      } catch (ex) { say(ruAuthErr(ex.message || String(ex))); b.disabled = false; }
    });
  }


  (async () => {
    try { const {data: {session}} = await sb.auth.getSession(); if (session) { me = await loadMe(); if (me) return started(); } }
    catch (ex) { return showLogin(ruAuthErr(ex.message || String(ex))); }
    showLogin();
  })();
  sb.auth.onAuthStateChange(ev => { if (ev === "SIGNED_OUT" && me) location.reload(); });

  /* ---------- data: cache + realtime ---------- */
  const cache = new Map(COLS.map(c => [c, new Map()]));
  const listeners = new Map(COLS.map(c => [c, new Set()]));
  const loadedCols = new Set();
  const pending = new Set(); let raf = 0;
  function notify(c){ pending.add(c); if (!raf) raf = requestAnimationFrame(flush); }
  function flush(){ raf = 0; for (const c of pending) { const snap = {docs: [...cache.get(c)].map(([id, d]) => ({id, data: () => d}))}; for (const l of listeners.get(c)) try { l.ok(snap); } catch (e) { console.error(e); } } pending.clear(); }

  async function fullLoad(){
    const fresh = new Map(COLS.map(c => [c, new Map()]));
    const page = 1000; let from = 0;
    for (;;) {
      const {data, error} = await sb.from("records").select("col,id,data").like("col", PFX + "%").order("col").order("id").range(from, from + page - 1);
      if (error) throw error;
      for (const r of data) { const c = appCol(r.col); if (fresh.has(c)) fresh.get(c).set(r.id, r.data); }
      if (data.length < page) break; from += page;
    }
    for (const c of COLS) { cache.set(c, fresh.get(c)); loadedCols.add(c); notify(c); }
    backupSoon();
  }
  let channel = null, online = true;
  function netBanner(on){
    let b = document.getElementById("cl-net");
    if (on) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement("div"); b.id = "cl-net"; b.className = "cl-net"; document.body.appendChild(b); }
    b.textContent = "Немає зв'язку з сервером — зміни не зберігаються. Перепідключаюся…";
  }
  function subscribe(){
    if (channel) sb.removeChannel(channel);
    channel = sb.channel("records-sklad")
      .on("postgres_changes", {event: "*", schema: "public", table: "records"}, p => {
        const row = p.eventType === "DELETE" ? p.old : p.new; const c = row && appCol(row.col); if (!c || !cache.has(c)) return;
        if (p.eventType === "DELETE") cache.get(c).delete(row.id); else cache.get(c).set(row.id, row.data);
        notify(c);
      })
      .subscribe(status => {
        if (status === "SUBSCRIBED") { if (!online) { online = true; netBanner(true); fullLoad().catch(() => {}); } }
        else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") { online = false; netBanner(false); setTimeout(() => { if (!online) subscribe(); }, 5000); }
      });
  }
  window.addEventListener("online", () => fullLoad().catch(() => {}));
  setInterval(() => { if (online) fullLoad().catch(() => {}); }, 10 * 60 * 1000); // страховка від пропущенных событий

  function mapErr(error){
    const m = error && (error.message || ""), c = error && error.code;
    if (c === "42501" || /row-level security/i.test(m)) return {code: "permission_denied", message: `Роль «${ROLE_NAMES[me?.role] || ""}» не може змінювати цей розділ — зверніться до адміністратора`};
    if (/fetch|network|Failed to/i.test(m)) return {code: "unavailable", message: "немає зв'язку з сервером"};
    return {code: c || "unknown", message: m || "помилка сервера"};
  }
  const dbApi = {
    collection(col){
      return {
        doc(id){
          return {
            async set(data){
              const prev = cache.get(col)?.get(id);
              cache.get(col)?.set(id, data); notify(col);
              const {error} = await sb.from("records").upsert({col: dbCol(col), id, data});
              if (error) { if (prev === undefined) cache.get(col)?.delete(id); else cache.get(col)?.set(id, prev); notify(col); throw mapErr(error); }
              backupSoon();
            },
            async delete(){
              const prev = cache.get(col)?.get(id);
              cache.get(col)?.delete(id); notify(col);
              const {error} = await sb.from("records").delete().eq("col", dbCol(col)).eq("id", id);
              if (error) { if (prev !== undefined) { cache.get(col)?.set(id, prev); notify(col); } throw mapErr(error); }
            },
          };
        },
        onSnapshot(ok, err){
          const l = {ok, err}; listeners.get(col)?.add(l);
          if (loadedCols.has(col)) notify(col);
          return () => listeners.get(col)?.delete(l);
        },
      };
    },
  };

  /* ---------- local daily backup ---------- */
  let bt = 0, lastBackup = 0;
  function backupSoon(){
    if (!window.localApi?.backup || Date.now() - lastBackup < 30 * 60 * 1000) return;
    clearTimeout(bt); bt = setTimeout(() => {
      const o = {}; for (const c of COLS) o[c] = [...cache.get(c)].map(([id, d]) => Object.assign({}, d, {id}));
      lastBackup = Date.now(); window.localApi.backup(JSON.stringify(o)).catch(() => {});
    }, 5000);
  }

  /* ---------- claude.use emulation ---------- */
  const downloads = {
    async save({filename, data}){
      const buf = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new TextEncoder().encode(String(data));
      return window.localApi.saveFile(filename, buf);
    },
  };
  /* ---------- who is online: Supabase presence in the shape of claude.use("room") ---------- */
  let roomObj = null;
  function roomApi(){
    if (roomObj) return roomObj;
    const peerId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
    let state = {}, handlers = [], ch = null, joined = false;
    const peers = () => { const out = []; const st = ch ? ch.presenceState() : {};
      for (const k in st) for (const m of st[k]) out.push({peer: m.peer || k, by: m.uid || null, isMe: m.uid === me?.id, sameTab: (m.peer || k) === peerId, kind: "viewer", guest: false, presence: m.p || {}, updatedAt: m.at || 0});
      return out; };
    const fire = () => { const all = peers(); for (const h of handlers) try { h({peers: all, joined: [], updated: [], left: []}); } catch (_) {} };
    const track = () => { if (ch && joined) ch.track({peer: peerId, uid: me?.id || null, p: state, at: Date.now()}).catch(() => {}); };
    const connect = () => {
      if (ch) sb.removeChannel(ch);
      joined = false;
      ch = sb.channel("online-sklad", {config: {presence: {key: peerId}}})
        .on("presence", {event: "sync"}, fire)
        .subscribe(st => { if (st === "SUBSCRIBED") { joined = true; track(); } else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT") setTimeout(connect, 5000); });
    };
    connect();
    roomObj = {
      async presence(patch){ for (const k in patch) { if (patch[k] === null) delete state[k]; else state[k] = patch[k]; } track(); },
      onPeers(h){ handlers.push(h); setTimeout(fire, 0); return () => { handlers = handlers.filter(x => x !== h); }; },
      connected: () => joined,
      emit: async () => {}, on: () => () => {},
    };
    return roomObj;
  }
  window.claude = {
    async use(name){
      if (name === "db") {
        await authed;
        try { await fullLoad(); } catch (ex) { netBanner(false); online = false; setTimeout(() => fullLoad().then(() => { online = true; netBanner(true); }).catch(() => {}), 5000); }
        subscribe(); railMe();
        return dbApi;
      }
      if (name === "downloads") return window.localApi ? downloads : null;
      if (name === "user") {
        await authed;
        return {isOwner: async () => me?.role === "admin", canEdit: async () => me?.role !== "operator", can: async () => !!me, id: async () => me?.id, me: async () => ({id: me?.id, name: me?.name, isOwner: me?.role === "admin", canEdit: true}),
          async profiles(ids){ ids = [].concat(ids || []); const out = {}; try { const {data} = await sb.rpc("user_names", {ids}); for (const r of data || []) out[r.user_id] = {id: r.user_id, name: r.name || "", isMe: r.user_id === me?.id}; } catch (_) {} return out; }};
      }
      if (name === "room") { await authed; return roomApi(); }
      return null; // фото-распознавание (sample) працює лише в онлайн-версії в Claude
    },
  };

  /* ---------- who is logged in (under the menu rail) ---------- */
  let appVer = ""; if (window.localApi?.info) window.localApi.info().then(i => { appVer = i.version; document.querySelector(".cl-me")?.remove(); railMe(); }).catch(() => {});
  function railMe(){
    const put = () => {
      const r = document.getElementById("rail"); if (!r || !me) return;
      if (r.querySelector(".cl-me")) return;
      const d = document.createElement("div"); d.className = "cl-me";
      d.innerHTML = `${esc(me.name || me.email)} · ${esc(ROLE_NAMES[me.role] || me.role)}${appVer ? ` · v${esc(appVer)}` : ""}<br>${me.role === "admin" ? `<a data-cl="users">Користувачі</a><a data-cl="log">Журнал</a>` : ""}<a data-cl="update">Оновити</a><a data-cl="logout">Вийти</a>`;
      r.appendChild(d);
    };
    put(); new MutationObserver(put).observe(document.getElementById("rail"), {childList: true});
  }
  document.addEventListener("click", e => { const a = e.target.closest && e.target.closest("[data-cl]"); if (a) { e.preventDefault(); menu(a.dataset.cl); } });

  /* ---------- users panel (admin) ---------- */
  async function usersPanel(){
    if (me?.role !== "admin") return alertBox("Користувачами керує адміністратор.");
    const o = overlay(`<div class="cl-box wide"><div class="cl-row"><h2>Користувачі та права</h2><button class="btn" data-x>Закрити</button></div><div data-body>Завантаження…</div></div>`, true);
    o.addEventListener("click", ev => { if (ev.target === o || ev.target.closest("[data-x]")) o.remove(); });
    const body = o.querySelector("[data-body]");
    async function draw(msg){
      let users = [];
      try { users = (await fn({action: "list"})).users || []; } catch (ex) { body.innerHTML = `<div class="cl-err">${esc(ex.message)}</div>`; return; }
      body.innerHTML = `<table class="cl-tbl"><thead><tr><th>Ім'я</th><th>Email (логін)</th><th>Роль</th><th>Регіони</th><th>Доступ</th><th></th></tr></thead><tbody>
        ${users.map(u => `<tr data-u="${u.user_id}"><td>${esc(u.name)}</td><td>${esc(u.email)}</td>
          <td><select data-f="role" ${u.user_id === me.id ? "disabled" : ""}>${Object.keys(ROLE_NAMES).map(r => `<option value="${r}" ${r === u.role ? "selected" : ""}>${ROLE_NAMES[r]} — ${ROLE_HINT[r]}</option>`).join("")}</select></td>
          <td>${u.role === "admin" ? `<span style="color:var(--muted)">усі</span>` : regionBoxes(u.regions || [], "data-reg")}</td>
          <td>${u.user_id === me.id ? "це ви" : `<label style="flex-direction:row;align-items:center;gap:6px;color:inherit"><input type="checkbox" data-f="active" ${u.active ? "checked" : ""}> ${u.active ? "увімкнено" : "вимкнено"}</label>`}</td>
          <td><button class="btn sm" data-pw>Новий пароль</button></td></tr>`).join("")}
        </tbody></table>
        <form data-new style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end;margin-top:6px;border-top:1px solid var(--line);padding-top:14px">
          <label>Ім'я<input name="name" required></label><label>Email (логін)<input name="email" type="email" required></label>
          <label>Пароль (не менше 8)<input name="password" type="text" minlength="8" required autocomplete="off"></label>
          <label>Роль<select name="role">${Object.keys(ROLE_NAMES).map(r => `<option value="${r}" ${r === "operator" ? "selected" : ""}>${ROLE_NAMES[r]}</option>`).join("")}</select></label>
          <div style="font-size:12px;color:var(--muted)">Регіони${regionBoxes([], "data-newreg")}</div>
          <button class="btn pri" type="submit">Додати</button></form>
        <div class="cl-err" data-msg>${esc(msg || "")}</div>
        <div style="font-size:12px;color:var(--muted)">Регіони: якщо нічого не позначено, працівник бачить усі точки. Якщо позначено регіон, він бачить лише точки цього регіону, їхні документи й залишки, а також спільні точки (наприклад, склад). Регіон точки задається в «Магазини».</div>
        <div style="font-size:12px;color:var(--muted)">Передайте працівникові його email і пароль — він зможе увійти на будь-якому комп'ютері з установленою програмою. Вимкнений користувач одразу втрачає доступ.</div>`;
      const say = (t, ok) => { const m = body.querySelector("[data-msg]"); m.textContent = t; m.style.color = ok ? "var(--pos)" : ""; };
      body.querySelector("[data-new]").addEventListener("submit", async ev => { ev.preventDefault(); const v = Object.fromEntries(new FormData(ev.target));
        v.regions = [...body.querySelectorAll("[data-newreg]:checked")].map(x => x.value);
        try { await fn({action: "create", ...v}); draw(); setTimeout(() => say(`Користувач ${v.email} додано.`, true), 50); } catch (ex) { say(ex.message); } });
      body.querySelectorAll("[data-u]").forEach(tr => {
        const uid = tr.dataset.u;
        tr.querySelector('[data-f="role"]')?.addEventListener("change", async ev => { try { await fn({action: "update", user_id: uid, role: ev.target.value}); say("Роль змінено.", true); } catch (ex) { say(ex.message); draw(); } });
        tr.querySelector('[data-f="active"]')?.addEventListener("change", async ev => { try { await fn({action: "update", user_id: uid, active: ev.target.checked}); draw(); } catch (ex) { say(ex.message); draw(); } });
        tr.querySelectorAll("[data-reg]").forEach(cb => cb.addEventListener("change", async () => { const regions = [...tr.querySelectorAll("[data-reg]:checked")].map(x => x.value); try { await fn({action: "update", user_id: uid, regions}); say(regions.length ? "Доступ обмежено регіонами: " + regions.join(", ") + ". Працівникові потрібно перезапустити програму." : "Тепер працівник бачить усі регіони.", true); } catch (ex) { say(ex.message); draw(); } }));
        tr.querySelector("[data-pw]").addEventListener("click", () => passwordBox(uid, tr.children[1].textContent));
      });
    }
    draw();
  }
  function passwordBox(uid, email){
    const self = !uid;
    const o = overlay(`<form class="cl-box"><h2>${self ? "Змінити мій пароль" : "Новий пароль"}</h2><div style="font-size:13px;color:var(--muted)">${esc(email || "")}</div>
      <label>Новий пароль (не менше 8 символів)<input name="p1" type="password" minlength="8" required autocomplete="new-password"></label>
      <label>Ще раз<input name="p2" type="password" minlength="8" required autocomplete="new-password"></label>
      <div class="cl-err"></div><div class="cl-row"><button class="btn" type="button" data-x>Скасувати</button><button class="btn pri" type="submit">Зберегти</button></div></form>`, true);
    const f = o.querySelector("form"), err = o.querySelector(".cl-err");
    o.querySelector("[data-x]").onclick = () => o.remove();
    f.addEventListener("submit", async ev => { ev.preventDefault(); const v = Object.fromEntries(new FormData(f));
      if (v.p1 !== v.p2) { err.textContent = "Паролі не збігаються."; return; }
      try { if (self) { const {error} = await sb.auth.updateUser({password: v.p1}); if (error) throw error; } else await fn({action: "password", user_id: uid, password: v.p1});
        o.remove(); alertBox("Пароль змінено."); } catch (ex) { err.textContent = ex.message; } });
  }
  async function logPanel(){
    if (me?.role !== "admin") return alertBox("Журнал змін доступний адміністратору.");
    const o = overlay(`<div class="cl-box wide"><div class="cl-row"><h2>Журнал змін</h2><button class="btn" data-x>Закрити</button></div><div data-body>Завантаження…</div></div>`, true);
    o.addEventListener("click", ev => { if (ev.target === o || ev.target.closest("[data-x]")) o.remove(); });
    const body = o.querySelector("[data-body]");
    try {
      const [{log}, {users}] = await Promise.all([fn({action: "log"}), fn({action: "list"})]);
      const who = Object.fromEntries((users || []).map(u => [u.user_id, u.name || u.email]));
      const OPS = {insert: "створив", update: "змінив", delete: "видалив"};
      const COLN = {docs: "документ", items: "товар", stores: "точку", suppliers: "постачальника", settings: "налаштування", orgs: "організацію", accounts: "касу/рахунок", articles: "статтю", employees: "працівника", shifts: "графік", owners: "належність", sk_docs: "складську накладну", sk_items: "товар складу", sk_shops: "магазин складу", sk_suppliers: "постачальника складу", sk_settings: "налаштування складу"};
      body.innerHTML = `<div style="max-height:70vh;overflow:auto"><table class="cl-tbl"><thead><tr><th>Коли</th><th>Хто</th><th>Що зробив</th><th>Об'єкт</th></tr></thead><tbody>
        ${(log || []).map(r => `<tr><td>${new Date(r.at).toLocaleString("uk-UA")}</td><td>${esc(r.user_id ? (who[r.user_id] || "—") : "автозавантаження")}</td><td>${OPS[r.op] || r.op} ${COLN[r.col] || r.col}</td><td>${esc(r.num || "")} ${esc(r.num ? "" : (r.kind || ""))}</td></tr>`).join("") || `<tr><td colspan="4">Поки порожньо.</td></tr>`}
        </tbody></table></div><div style="font-size:12px;color:var(--muted)">Останні 300 змін.</div>`;
    } catch (ex) { body.innerHTML = `<div class="cl-err">${esc(ex.message)}</div>`; }
  }

  function regionList(){ const l = cache.get("settings")?.get("regions")?.list; return Array.isArray(l) && l.length ? l : ["Днепр", "Полтава"]; }
  function regionBoxes(sel, attr){ return `<div style="display:flex;gap:10px;flex-wrap:wrap">${regionList().map(r => `<label style="flex-direction:row;align-items:center;gap:4px;color:inherit;font-size:13px"><input type="checkbox" ${attr} value="${esc(r)}" ${sel.includes(r) ? "checked" : ""}>${esc(r)}</label>`).join("")}</div>`; }

  /* ---------- Checkbox auto-import settings (admin) ---------- */
  async function checkboxPanel(){
    if (me?.role !== "admin") return alertBox("Настройки Checkbox доступны администратору.");
    const o = overlay(`<div class="cl-box wide"><div class="cl-row"><h2>Автозагрузка продаж из Checkbox</h2><button class="btn" data-x>Закрити</button></div><div data-body>Завантаження…</div></div>`, true);
    o.addEventListener("click", ev => { if (ev.target === o || ev.target.closest("[data-x]")) o.remove(); });
    const body = o.querySelector("[data-body]");
    const stores = () => [...cache.get("stores").entries()].map(([id, d]) => ({id, ...d}));
    const fmt = t => t ? new Date(t).toLocaleString("uk-UA") : "—";
    async function draw(msg, ok){
      let st;
      try { st = await fn({action: "status"}, "checkbox"); } catch (ex) { body.innerHTML = `<div class="cl-err">${esc(ex.message)}</div>`; return; }
      const s = st.state || {}, last = s.last || {}, unk = Object.entries(last.unknown || {});
      const noPrro = stores().filter(x => x.kind !== "warehouse" && !x.prro);
      body.innerHTML = `
        <div style="font-size:13px;color:var(--muted)">Сервер раз в сутки (в 00:20) забирает чеки из Checkbox за прошедший день и создаёт «Продажи» по каждой точке. «Загрузить сейчас» забирает и сегодняшние. Точка определяется по фискальному номеру ПРРО (заполняется в «Магазини и склады»). Повторная загрузка дня заменяет документ, а не дублирует его.</div>
        <div class="cl-row" style="justify-content:flex-start;gap:16px">
          <label style="flex-direction:row;align-items:center;gap:6px;color:inherit"><input type="checkbox" data-en ${s.enabled !== false ? "checked" : ""}> Загружать автоматически раз в сутки</label>
          <label>Загружать продажи с даты<input type="date" data-start value="${esc(s.start || "")}"></label>
          <button class="btn" data-runnow>Загрузить сейчас</button>
        </div>
        <div style="font-size:13px;background:var(--panel-2);border:1px solid var(--line);border-radius:8px;padding:10px">
          Последний запуск: <b>${fmt(s.last_run)}</b> · без ошибок: ${fmt(s.last_ok)}${s.done_until ? ` · полностью загружено по ${esc(s.done_until.split("-").reverse().join("."))}` : ""}<br>
          ${s.last_run ? `Чеков: ${last.receipts || 0} · документов: ${last.docs || 0} · нових товарів: ${last.newItems || 0}` : "Ещё не запускалась."}
          ${(last.errors || []).length ? `<div class="cl-err" style="margin-top:6px">${last.errors.map(esc).join("<br>")}</div>` : ""}
          ${unk.length ? `<div style="margin-top:6px;color:var(--warn)">Чеки с касс, которых нет в точках (не загружены): ${unk.map(([k, n]) => `${esc(k)} (${n})`).join(", ")}. Впишите эти номера ПРРО в нужные точки.</div>` : ""}
          ${noPrro.length ? `<div style="margin-top:6px;color:var(--muted)">Без номера ПРРО: ${noPrro.map(x => esc(x.name)).join(", ")}.</div>` : ""}
        </div>
        <h3 style="margin:4px 0 0;font-size:14px">Аккаунты Checkbox</h3>
        <table class="cl-tbl"><thead><tr><th>Назва</th><th>Вход</th><th>Включён</th><th></th></tr></thead><tbody>
          ${(st.accounts || []).map(a => `<tr data-a="${a.id}"><td>${esc(a.name || "—")}</td><td>${a.mode === "pin" ? `ключ ${esc(a.license_key)} + ПИН` : `логін ${esc(a.login)}`}${a.hasSecret ? "" : ` <span style="color:var(--neg)">нет пароля</span>`}</td>
            <td><input type="checkbox" data-act-on ${a.active ? "checked" : ""}></td>
            <td style="white-space:nowrap"><button class="btn sm" data-test>Проверить</button> <button class="btn sm" data-edit>Изменить</button> <button class="btn sm danger" data-del>Видалити</button></td></tr>`).join("") || `<tr><td colspan="4" style="color:var(--muted)">Аккаунтов нет — добавьте ниже.</td></tr>`}
        </tbody></table>
        <form data-accf style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;align-items:end;border-top:1px solid var(--line);padding-top:12px">
          <input type="hidden" name="id">
          <label>Назва (наприклад, ФОП Иванов)<input name="name" required></label>
          <label>Способ входа<select name="mode"><option value="login">Логин и пароль кассира</option><option value="pin">Ключ лицензии кассы + ПИН</option></select></label>
          <label data-m="login">Логин кассира<input name="login" autocomplete="off"></label>
          <label data-m="login">Пароль кассира<input name="password" type="password" autocomplete="new-password" placeholder="при изменении: пусто = не менять"></label>
          <label data-m="pin" hidden>Ключ лицензии кассы<input name="license_key" autocomplete="off"></label>
          <label data-m="pin" hidden>ПИН кассира<input name="pin" type="password" autocomplete="new-password"></label>
          <label>Ключ интеграции (если выдан Checkbox)<input name="access_key" autocomplete="off" placeholder="необязательно"></label>
          <button class="btn pri" type="submit">Зберегти аккаунт</button>
        </form>
        <div class="cl-err" data-msg></div>
        <div style="font-size:12px;color:var(--muted)">Пароли хранятся только на сервере и в программу обратно не передаются. Удобнее завести в Checkbox отдельного кассира для загрузки.</div>`;
      const say = (t, good) => { const m = body.querySelector("[data-msg]"); m.textContent = t || ""; m.style.color = good ? "var(--pos)" : ""; };
      if (msg) say(msg, ok);
      const f = body.querySelector("[data-accf]");
      const mode = () => { const pin = f.mode.value === "pin"; f.querySelectorAll("[data-m]").forEach(l => l.hidden = (l.dataset.m === "pin") !== pin); };
      f.mode.addEventListener("change", mode);
      f.addEventListener("submit", async ev => { ev.preventDefault(); const v = Object.fromEntries(new FormData(f)); if (!v.id) delete v.id;
        if (v.mode === "login" && !v.login) return say("Укажите логін кассира.");
        if (!v.id && v.mode === "login" && !v.password) return say("Укажите пароль кассира.");
        if (!v.id && v.mode === "pin" && (!v.license_key || !v.pin)) return say("Укажите ключ лицензии и ПИН.");
        try { await fn({action: "save", account: v}, "checkbox"); draw("Аккаунт сохранён. Нажмите «Проверить».", true); } catch (ex) { say(ex.message); } });
      body.querySelector("[data-en]").addEventListener("change", async ev => { try { await fn({action: "settings", enabled: ev.target.checked}, "checkbox"); say(ev.target.checked ? "Автозагрузка включена." : "Автозагрузка выключена.", true); } catch (ex) { say(ex.message); } });
      body.querySelector("[data-start]").addEventListener("change", async ev => { try { await fn({action: "settings", start: ev.target.value}, "checkbox"); say("Дата начала сохранена. Нажмите «Загрузить сейчас»: за один раз загружается неделя, для большего периода нажмите несколько раз.", true); } catch (ex) { say(ex.message); } });
      body.querySelector("[data-runnow]").addEventListener("click", async ev => { ev.target.disabled = true; ev.target.textContent = "Загружаю…";
        try { const r = await fn({action: "run"}, "checkbox"); await fullLoad().catch(() => {}); draw(`Готово: чеков ${r.receipts}, документов ${r.docs}, нових товарів ${r.newItems}.` + ((r.errors || []).length ? " Есть ошибки — см. выше." : ""), !(r.errors || []).length); }
        catch (ex) { say(ex.message); ev.target.disabled = false; ev.target.textContent = "Загрузить сейчас"; } });
      body.querySelectorAll("[data-a]").forEach(tr => {
        const id = tr.dataset.a, a = (st.accounts || []).find(x => x.id === id);
        tr.querySelector("[data-test]").addEventListener("click", async ev => { ev.target.disabled = true; say("Проверяю…", true);
          try { const r = await fn({action: "test", id}, "checkbox"); const known = new Set(stores().flatMap(x => [x.prro, ...(x.prroAlt || [])]).filter(Boolean).map(String));
            say(`Вход выполнен. Чеков сегодня: ${r.receiptsToday}. Кассы: ${(r.registers || []).map(n => n + (known.has(String(n)) ? " ✓" : " — нет в точках")).join(", ") || "—"}.`, true); }
          catch (ex) { say("Не удалось войти: " + ex.message); } ev.target.disabled = false; });
        tr.querySelector("[data-edit]").addEventListener("click", () => { f.id.value = id; f.name.value = a.name || ""; f.mode.value = a.mode; f.login.value = a.login || ""; f.password.value = ""; f.license_key.value = ""; f.pin.value = ""; mode(); f.name.focus(); say("Измените поля и нажмите «Зберегти аккаунт». Пустой пароль или ключ не меняется.", true); });
        tr.querySelector("[data-act-on]").addEventListener("change", async ev => { try { await fn({action: "save", account: {id, name: a.name, mode: a.mode, login: a.login, active: ev.target.checked}}, "checkbox"); } catch (ex) { say(ex.message); } });
        const del = tr.querySelector("[data-del]");
        del.addEventListener("click", async () => { if (!del.dataset.arm) { del.dataset.arm = 1; del.textContent = "Точно видалити?"; setTimeout(() => { delete del.dataset.arm; del.textContent = "Видалити"; }, 4000); return; }
          try { await fn({action: "delete", id}, "checkbox"); draw("Аккаунт удалён.", true); } catch (ex) { say(ex.message); } });
      });
    }
    draw();
  }
  function alertBox(t){ const o = overlay(`<div class="cl-box"><div>${esc(t)}</div><div class="cl-row"><span></span><button class="btn pri" data-x>OK</button></div></div>`, true); o.querySelector("[data-x]").onclick = () => o.remove(); }
  async function menu(cmd){
    if (cmd === "update") return updateBox();
    if (cmd === "update-reset") { if (window.localApi?.resetUpdate) window.localApi.resetUpdate(); return; }
    if (!me) return;
    if (cmd === "users") usersPanel();
    else if (cmd === "log") logPanel();
    else if (cmd === "checkbox") checkboxPanel();
    else if (cmd === "mypass") passwordBox(null, me.email);
    else if (cmd === "refresh") { try { await fullLoad(); } catch (_) { alertBox("Нет связи с сервером."); } }
    else if (cmd === "logout") { await sb.auth.signOut(); location.reload(); }
    else if (cmd === "update") updateBox();
    else if (cmd === "update-reset") { if (window.localApi?.resetUpdate) window.localApi.resetUpdate(); }
  }
  if (window.localApi?.onMenu) window.localApi.onMenu(menu);
  setTimeout(() => autoCheck().catch(() => {}), 3000); // also on the sign-in screen

  /* ---------- program updates (button «Оновити») ---------- */
  async function updateBox(){
    if (!window.localApi?.checkUpdate) return alertBox("Оновлення доступні лише в установленій програмі.");
    const o = overlay(`<div class="cl-box"><h2>Оновлення програми</h2><div data-b>Проверяю…</div></div>`, true);
    const b = o.querySelector("[data-b]");
    const close = `<button class="btn" data-x>Закрити</button>`;
    o.addEventListener("click", ev => { if (ev.target === o || ev.target.closest("[data-x]")) o.remove(); });
    const r = await window.localApi.checkUpdate();
    if (r.error) { b.innerHTML = `<div class="cl-err">${esc(r.error)}</div><div class="cl-row"><span></span>${close}</div>`; return; }
    if (!r.newer) { b.innerHTML = `<div>У вас остання версія <b>${esc(r.current)}</b>.</div><div class="cl-row"><span></span>${close}</div>`; return; }
    if (r.needInstaller) { b.innerHTML = `<div>Вийшла версія <b>${esc(r.latest)}</b>, але її потрібно встановити заново інсталятором${r.installer ? ` — <a href="${esc(r.installer)}" target="_blank" style="color:var(--accent)">завантажити</a>` : " — попросіть файл в адміністратора"}.</div><div style="white-space:pre-line;font-size:13px;color:var(--muted)">${esc(r.notes)}</div><div class="cl-row"><span></span>${close}</div>`; return; }
    b.innerHTML = `<div>Поточна версія: <b>${esc(r.current)}</b><br>Нова версія: <b>${esc(r.latest)}</b></div>
      ${r.notes ? `<div style="white-space:pre-line;font-size:13px;background:var(--panel-2);border:1px solid var(--line);border-radius:8px;padding:10px">${esc(r.notes)}</div>` : ""}
      <div style="font-size:12px;color:var(--muted)">Дані не зачіпаються — вони на сервері. Незбережені зміни у відкритому документі зникнуть, збережіть їх перед оновленням.</div>
      <div class="cl-err"></div><div class="cl-row">${close}<button class="btn pri" data-go-upd>Оновити зараз</button></div>`;
    b.querySelector("[data-go-upd]").onclick = async ev => {
      ev.target.disabled = true; ev.target.textContent = "Загружаю…";
      const a = await window.localApi.applyUpdate();
      if (a.error) { b.querySelector(".cl-err").textContent = a.error; ev.target.disabled = false; ev.target.textContent = "Повторити"; return; }
      ev.target.textContent = "Перезапуск…"; window.localApi.reloadApp();
    };
  }
  async function autoCheck(){
    if (!window.localApi?.checkUpdate) return;
    const r = await window.localApi.checkUpdate().catch(() => null);
    if (!r || r.error || !r.newer || document.getElementById("cl-upd")) return;
    const d = document.createElement("div"); d.id = "cl-upd"; d.className = "cl-net"; d.style.cssText = "background:var(--accent,#0E6A86);cursor:pointer";
    d.textContent = `Доступна нова версія ${r.latest} — натисніть, щоб оновити`; d.onclick = () => { d.remove(); updateBox(); };
    document.body.appendChild(d);
  }
  authed.then(() => { setTimeout(autoCheck, 4000); setInterval(autoCheck, 2 * 60 * 60 * 1000); });
})();
