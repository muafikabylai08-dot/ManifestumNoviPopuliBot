(() => {
  const tg = window.Telegram && window.Telegram.WebApp;
  const initData = (tg && tg.initData) || '';
  const $app = document.getElementById('app');
  let S = null;            // последнее состояние с сервера
  let timer = null;        // интервал опроса
  let clock = null;        // интервал таймера теста
  let T = null;            // состояние теста
  let skew = 0;            // разница часов клиента и сервера

  if (tg) { tg.ready(); tg.expand(); try { tg.disableVerticalSwipes && tg.disableVerticalSwipes(); } catch (e) {} }

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel) => $app.querySelector(sel);

  async function api(path, body) {
    const r = await fetch('/api' + path, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { Authorization: 'tma ' + initData, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'error'); e.status = r.status; e.data = j; throw e; }
    return j;
  }

  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 2200);
  }
  const confirmDlg = (msg) => new Promise((res) => {
    if (tg && tg.showConfirm) tg.showConfirm(msg, res); else res(window.confirm(msg));
  });
  function stopTimers() { clearInterval(timer); clearInterval(clock); timer = clock = null; }
  function poll(fn, ms) { clearInterval(timer); timer = setInterval(fn, ms); }
  function setClosingConfirm(on) { try { tg && (on ? tg.enableClosingConfirmation() : tg.disableClosingConfirmation()); } catch (e) {} }
  function view(html) { $app.innerHTML = html; }
  function backBtn(fn) { const b = $('[data-back]'); if (b) b.onclick = fn; }

  // ---------- старт ----------
  async function init() {
    if (!initData) {
      return view('<div class="center"><h1>Откройте через Telegram</h1><p class="muted">Это мини-приложение работает только внутри Telegram.</p></div>');
    }
    try {
      S = await api('/state');
      skew = S.serverTime - Date.now();
      menu();
    } catch (e) {
      if (e.status === 403 && e.data && e.data.error === 'not_allowed') {
        const u = e.data.username;
        return view(`<div class="center stack"><h1>Доступ закрыт</h1>
          <p>${u ? `Ваш Telegram-тег <b>@${esc(u)}</b> не найден в списке участников.` : 'У вашего аккаунта не задан Telegram-тег (username), по которому проверяется доступ.'}</p>
          <p class="muted">${u ? 'Обратитесь к организаторам, чтобы вас внесли в список.' : 'Задайте username в настройках Telegram и откройте приложение снова.'}</p>
          <button class="btn" id="exit">Закрыть</button></div>`), ($('#exit').onclick = () => tg && tg.close());
      }
      view('<div class="center stack"><h1>Ошибка</h1><p class="muted">Не удалось подключиться. Попробуйте ещё раз.</p><button class="btn" id="r">Повторить</button></div>');
      $('#r').onclick = init;
    }
  }

  async function refresh() { S = await api('/state'); skew = S.serverTime - Date.now(); return S; }

  // ---------- меню ----------
  function menu() {
    stopTimers(); setClosingConfirm(false);
    const st = S.session.status, at = S.attempt && S.attempt.status;
    const label = { lobby: 'Ожидает начала', running: 'Идёт', finished: 'Завершён' }[st];
    let startTxt = 'Начать тест', startOff = false, hint = '';
    if (at === 'submitted') { startTxt = 'Тест пройден'; startOff = true; hint = 'Результат — во вкладке «Результаты».'; }
    else if (at === 'in_progress') startTxt = 'Продолжить тест';
    else if (at === 'waiting') startTxt = 'Вы в ожидании…';
    else if (st === 'finished') { startOff = true; hint = 'Тест завершён. Дождитесь нового запуска.'; }
    view(`
      <h1>Здравствуйте, ${esc(S.me.name)}!</h1>
      <div class="muted">Тест: <span class="chip ${st === 'running' ? 'run' : ''}">${label}</span></div>
      ${hint ? `<div class="card muted">${hint}</div>` : ''}
      <div class="stack" style="margin-top:8px">
        ${S.me.isParticipant ? `<button class="btn" id="start" ${startOff ? 'disabled' : ''}>${startTxt}</button>` : ''}
        ${S.me.isParticipant ? '<button class="btn sec" id="results">Результаты</button>' : ''}
        <button class="btn sec" id="rating">Рейтинг</button>
        ${S.me.isAdmin ? '<button class="btn sec" id="admin">Панель АДМИН</button>' : ''}
        <button class="btn sec" id="exit">Выйти</button>
      </div>`);
    // обновлять статус в меню
    poll(async () => { try { const prev = JSON.stringify([S.session.status, S.attempt]); await refresh(); if (prev !== JSON.stringify([S.session.status, S.attempt])) menu(); } catch (e) {} }, 4000);
    const b = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
    b('start', onStart); b('results', results); b('rating', rating); b('admin', admin);
    b('exit', () => (tg ? tg.close() : window.close()));
  }

  async function onStart() {
    try {
      if (!S.attempt) S = await api('/join', {});
      await refresh();
      if (S.attempt && S.attempt.status === 'in_progress') return test();
      if (S.attempt && S.attempt.status === 'waiting') return waiting();
      menu();
    } catch (e) {
      toast(e.data && e.data.error === 'session_finished' ? 'Тест уже завершён' : 'Не удалось начать. Повторите.');
      try { await refresh(); } catch (_) {}
      menu();
    }
  }

  // ---------- ожидание ----------
  function waiting() {
    stopTimers();
    view(`<div class="center stack">
      <h1>Вы в списке участников</h1>
      <p class="muted">Ожидайте. Тест начнётся, когда администратор нажмёт «Начать».<br>Не закрывайте приложение.</p>
      <div class="muted">⏳</div>
      <button class="btn sec" id="back">В меню</button></div>`);
    $('#back').onclick = menu;
    poll(async () => {
      try {
        await refresh();
        const a = S.attempt && S.attempt.status;
        if (a === 'in_progress') test();
        else if (!a || S.session.status === 'finished') { toast('Тест не был запущен'); menu(); }
      } catch (e) {}
    }, 2000);
  }

  // ---------- тест ----------
  async function test() {
    stopTimers();
    try {
      const d = await api('/test');
      skew = d.serverTime - Date.now();
      T = { qs: d.questions, ans: d.answers || {}, i: 0, deadline: d.deadline };
      const firstOpen = T.qs.findIndex((q) => !T.ans[q.id]);
      T.i = firstOpen === -1 ? T.qs.length - 1 : firstOpen;
      setClosingConfirm(true);
      renderQ();
      poll(checkAlive, 5000);
      if (T.deadline) clock = setInterval(tickClock, 1000);
    } catch (e) { await refresh().catch(() => {}); menu(); }
  }

  async function checkAlive() {
    try { await refresh(); if (!S.attempt || S.attempt.status !== 'in_progress') { toast('Тест завершён'); results(); } } catch (e) {}
  }
  function tickClock() {
    const el = $('#clock'); if (!el) return;
    const left = Math.max(0, Math.round((T.deadline - (Date.now() + skew)) / 1000));
    el.textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
    if (left === 0) checkAlive();
  }

  function renderQ() {
    const q = T.qs[T.i], sel = T.ans[q.id] || [], last = T.i === T.qs.length - 1;
    view(`
      <div class="row" style="align-items:center;flex:none"><span class="muted">Вопрос ${T.i + 1} из ${T.qs.length}</span>${T.deadline ? '<span id="clock" class="chip" style="flex:none"></span>' : ''}</div>
      <div class="progress"><i style="width:${((T.i + 1) / T.qs.length) * 100}%"></i></div>
      <div class="q">${esc(q.text)}</div>
      <div class="muted">Выберите от 1 до 3 ответов</div>
      <div class="stack">${q.options.map((o, k) => `<button class="opt ${sel.includes(k) ? 'on' : ''}" data-k="${k}"><span class="box">✓</span><span>${esc(o)}</span></button>`).join('')}</div>
      <div class="row" style="margin-top:auto;padding-top:8px">
        <button class="btn sec" id="prev" ${T.i === 0 ? 'disabled' : ''}>Назад</button>
        ${last ? '<button class="btn" id="finish">Закончить тест</button>' : '<button class="btn" id="next">Далее</button>'}
      </div>`);
    if (T.deadline) tickClock();
    $app.querySelectorAll('.opt').forEach((b) => (b.onclick = () => pick(q, Number(b.dataset.k))));
    $('#prev').onclick = () => { T.i--; renderQ(); };
    const n = $('#next'); if (n) n.onclick = () => { if (!(T.ans[q.id] || []).length) return toast('Выберите хотя бы один ответ'); T.i++; renderQ(); };
    const f = $('#finish'); if (f) f.onclick = finish;
  }

  async function pick(q, k) {
    const cur = new Set(T.ans[q.id] || []);
    if (cur.has(k)) cur.delete(k);
    else { if (cur.size >= 3) return toast('Можно выбрать не более 3 ответов'); cur.add(k); }
    const arr = [...cur].sort();
    T.ans[q.id] = arr;
    renderQ();
    if (!arr.length) { delete T.ans[q.id]; return; }   // пустой выбор на сервер не шлём
    try { await api('/answer', { qid: q.id, selected: arr }); }
    catch (e) { if (e.status === 409) checkAlive(); else toast('Не удалось сохранить ответ'); }
  }

  async function finish() {
    const missing = T.qs.filter((q) => !(T.ans[q.id] || []).length).length;
    const ok = await confirmDlg(missing ? `Без ответа: ${missing}. Закончить тест?` : 'Закончить тест? Изменить ответы будет нельзя.');
    if (!ok) return;
    try { await api('/submit', {}); } catch (e) { toast('Не удалось отправить. Повторите.'); return; }
    results();
  }

  // ---------- результаты ----------
  async function results() {
    stopTimers(); setClosingConfirm(false);
    let r = null;
    try { r = (await api('/results')).result; await refresh(); } catch (e) {}
    if (!r) {
      view('<h1>Результаты</h1><div class="card muted">Вы ещё не проходили тест.</div><button class="btn sec" id="back" style="margin-top:auto">В меню</button>');
    } else {
      const C = 2 * Math.PI * 52, dash = (r.percent / 100) * C;
      view(`<h1>Результаты</h1>
        <div class="ring"><svg viewBox="0 0 120 120" width="190" height="190">
          <circle cx="60" cy="60" r="52" fill="none" stroke="var(--card)" stroke-width="12"/>
          <circle cx="60" cy="60" r="52" fill="none" stroke="var(--accent)" stroke-width="12" stroke-linecap="round" stroke-dasharray="${dash} ${C}"/></svg>
          <div class="pct">${String(r.percent).replace('.', ',')}%</div></div>
        <div class="center"><b style="font-size:20px">${r.correct} из ${r.total}</b><div class="muted">правильных ответов</div></div>
        <button class="btn sec" id="back" style="margin-top:auto">В меню</button>`);
    }
    $('#back').onclick = menu;
  }

  // ---------- рейтинг ----------
  async function rating() {
    stopTimers();
    let list = [];
    try { list = (await api('/rating')).rating; } catch (e) {}
    view(`<h1>Рейтинг</h1>
      ${list.length ? `<div class="list">${list.map((x) => `<div class="li ${x.mine ? 'mine' : ''}"><span class="pl">${x.place}</span><span class="nm">${esc(x.name)}</span><span class="pc">${String(x.percent).replace('.', ',')}%</span></div>`).join('')}</div>` : '<div class="card muted">Пока нет результатов.</div>'}
      <button class="btn sec" id="back" style="margin-top:auto">В меню</button>`);
    $('#back').onclick = menu;
  }

  // ---------- админ ----------
  let adminSession = null;
  async function admin() {
    stopTimers();
    const draw = async () => {
      let o;
      try { o = await api('/admin/overview' + (adminSession ? '?session=' + adminSession : '')); } catch (e) { return toast('Ошибка загрузки'); }
      const st = o.current.status, viewing = o.session.id === o.current.id;
      const stTxt = { lobby: 'Ожидание старта', running: 'Тест идёт', finished: 'Завершён' }[st];
      const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      view(`<h1>Панель АДМИН</h1>
        <div class="row" style="align-items:center;flex:none"><span>Сессия №${o.current.id}: <span class="chip ${st === 'running' ? 'run' : ''}">${stTxt}</span></span>
          <select id="sess" style="flex:none">${o.sessions.map((s) => `<option value="${s.id}" ${s.id === o.session.id ? 'selected' : ''}>Сессия №${s.id}</option>`).join('')}</select></div>
        <div class="stats card"><div><b>${o.counts.waiting}</b><span class="muted">ждут</span></div><div><b>${o.counts.in_progress}</b><span class="muted">проходят</span></div><div><b>${o.counts.submitted}</b><span class="muted">закончили</span></div></div>
        ${st === 'lobby' ? `<button class="btn" id="go" ${o.counts.waiting ? '' : 'disabled'}>Начать тест${o.counts.waiting ? ` (${o.counts.waiting})` : ''}</button>` : ''}
        ${st === 'running' ? '<button class="btn danger" id="stop">Остановить тест</button>' : ''}
        ${st === 'finished' ? '<button class="btn" id="new">Новый тест</button>' : ''}
        ${st === 'lobby' && !o.counts.waiting ? '<div class="muted">Нет ожидающих участников — кнопка станет активной, когда кто-то нажмёт «Начать тест».</div>' : ''}
        ${viewing && o.waiting.length ? `<h2>Ожидают</h2><div class="list">${o.waiting.map((n) => `<div class="li"><span class="nm">${esc(n)}</span></div>`).join('')}</div>` : ''}
        ${viewing && o.inProgress.length ? `<h2>Проходят</h2><div class="list">${o.inProgress.map((p) => `<div class="li"><span class="nm">${esc(p.name)}</span><span class="muted">${p.answered}/${o.total}</span></div>`).join('')}</div>` : ''}
        <h2>Рейтинг</h2>
        ${o.rating.length ? `<div class="list">${o.rating.map((x) => `<div class="li"><span class="pl">${x.place}</span><span class="nm">${esc(x.name)}<small>@${esc(x.tag)} · ${esc(x.city)} · ${fmt(x.seconds)}</small></span><span class="pc">${String(x.percent).replace('.', ',')}%<small>${x.correct}/${x.total}</small></span></div>`).join('')}</div>` : '<div class="card muted">Пока нет завершённых работ.</div>'}
        <div class="muted">CSV с результатами: отправьте боту команду /export</div>
        <button class="btn sec" id="back">В меню</button>`);
      const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
      on('back', () => { adminSession = null; menu(); });
      on('go', async () => { if (await confirmDlg(`Начать тест для ${o.counts.waiting} чел.?`)) act('/admin/start'); });
      on('stop', async () => { if (await confirmDlg('Остановить тест? Все незаконченные работы будут отправлены как есть.')) act('/admin/stop'); });
      on('new', () => act('/admin/new'));
      const sel = $('#sess'); if (sel) sel.onchange = () => { adminSession = Number(sel.value) === o.current.id ? null : Number(sel.value); draw(); };
    };
    const act = async (p) => { try { await api(p, {}); } catch (e) { toast('Действие не выполнено'); } draw(); };
    await draw();
    poll(draw, 3000);
  }

  init();
})();
