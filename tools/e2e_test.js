// Сквозной тест: подписанный initData -> допуск по тегу -> лобби -> старт админом -> тест -> результаты -> рейтинг.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createApp } = require('../server/app');

const TOKEN = '123456:TEST-TOKEN';
function sign(user) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AA', user: JSON.stringify(user) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  p.set('hash', crypto.createHmac('sha256', secret).update(dcs).digest('hex'));
  return p.toString();
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
  const parts = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'participants.json'), 'utf8'));
  const [A, B] = parts;
  const questions = path.join(__dirname, '..', 'data', 'questions.json');
  const core = createApp({
    botToken: TOKEN, dbPath: path.join(dir, 't.db'), questionsPath: questions,
    participantsPath: path.join(__dirname, '..', 'data', 'participants.json'),
    adminUsernames: new Set(['boss']), adminIds: new Set(), ratingName: 'full', timeLimitMin: 0,
  });
  const server = core.app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (init, p, body) => {
    const r = await fetch(base + p, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { Authorization: 'tma ' + init, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, j: await r.json().catch(() => ({})) };
  };
  const ok = (m) => console.log('  ✓', m);

  const uA = sign({ id: 1, username: A.tag, first_name: 'A' });
  const uB = sign({ id: 2, username: B.tag, first_name: 'B' });
  const uX = sign({ id: 3, username: 'stranger_not_in_list', first_name: 'X' });
  const uN = sign({ id: 4, first_name: 'NoTag' });
  const uAdmin = sign({ id: 9, username: 'Boss', first_name: 'Boss' });

  // авторизация
  assert.strictEqual((await call('bad', '/state')).status, 401); ok('подделка initData -> 401');
  assert.strictEqual((await call(uX, '/state')).status, 403); ok('тега нет в списке -> 403');
  assert.strictEqual((await call(uN, '/state')).status, 403); ok('нет username -> 403');
  assert.strictEqual((await call(uA, '/state')).status, 200); ok('тег из списка -> допущен');
  const old = sign({ id: 1, username: A.tag }).replace(/auth_date=\d+/, 'auth_date=1');
  assert.strictEqual((await call(old, '/state')).status, 401); ok('изменённые данные -> 401');
  const st = await call(uAdmin, '/state');
  assert.ok(st.j.me.isAdmin && !st.j.me.isParticipant); ok('админ определён по username (без учёта регистра)');
  assert.strictEqual((await call(uA, '/admin/overview')).status, 403); ok('участник не видит админку');

  // лобби
  assert.strictEqual((await call(uA, '/test')).status, 409); ok('тест недоступен до старта');
  await call(uA, '/join', {}); await call(uB, '/join', {});
  let ov = (await call(uAdmin, '/admin/overview')).j;
  assert.strictEqual(ov.counts.waiting, 2); ok('админ видит 2 ожидающих');
  assert.strictEqual((await call(uA, '/test')).status, 409); ok('до нажатия «Начать» вопросов нет');
  assert.strictEqual((await call(uAdmin, '/admin/start', {})).status, 200); ok('админ нажал «Начать»');

  // тест
  const t1 = (await call(uA, '/test')).j, t2 = (await call(uB, '/test')).j;
  assert.strictEqual(t1.questions.length, 24);
  assert.ok(!JSON.stringify(t1).includes('correct')); ok('правильные ответы клиенту не отправляются');
  assert.notDeepStrictEqual(t1.questions.map((q) => q.id), t2.questions.map((q) => q.id)); ok('порядок вопросов случайный (у каждого свой)');
  const all = JSON.parse(fs.readFileSync(questions, 'utf8'));
  const byId = new Map(all.map((q) => [q.id, q]));
  const rightOf = (id) => byId.get(id).options.map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0);

  assert.strictEqual((await call(uA, '/answer', { qid: 1, selected: [] })).status, 400);
  assert.strictEqual((await call(uA, '/answer', { qid: 1, selected: [0, 1, 2, 3] })).status, 400);
  assert.strictEqual((await call(uA, '/answer', { qid: 1, selected: [7] })).status, 400); ok('допустимо только 1–3 ответа из 4');

  // A отвечает на все правильно (повторно открывая — ответы сохраняются)
  for (const q of t1.questions) assert.strictEqual((await call(uA, '/answer', { qid: q.id, selected: rightOf(q.id) })).status, 200);
  // B: 12 правильно, остальные неверно (выбираем один заведомо неверный вариант, либо пропуск)
  let i = 0;
  for (const q of t2.questions) {
    if (i++ < 12) await call(uB, '/answer', { qid: q.id, selected: rightOf(q.id) });
    else { const wrong = [0, 1, 2, 3].find((k) => !byId.get(q.id).options[k].correct); await call(uB, '/answer', { qid: q.id, selected: [wrong] }); }
  }
  ov = (await call(uAdmin, '/admin/overview')).j;
  assert.strictEqual(ov.counts.in_progress, 2); ok('админ видит, что оба проходят');

  await call(uA, '/submit', {}); await call(uB, '/submit', {});
  const rA = (await call(uA, '/results')).j.result, rB = (await call(uB, '/results')).j.result;
  assert.deepStrictEqual(rA, { correct: 24, total: 24, percent: 100 });
  assert.deepStrictEqual(rB, { correct: 12, total: 24, percent: 50 }); ok('подсчёт: A=100%, B=50%');
  assert.ok(!('answers' in rA)); ok('в результатах нет разбора ответов');

  // повторный вход: результаты сохраняются
  assert.deepStrictEqual((await call(uA, '/results')).j.result, rA); ok('при повторном входе результат сохранён');

  // рейтинг
  const rating = (await call(uB, '/rating')).j.rating;
  assert.strictEqual(rating[0].percent, 100); assert.strictEqual(rating[1].percent, 50);
  assert.deepStrictEqual(Object.keys(rating[0]).sort(), ['mine', 'name', 'percent', 'place']); ok('рейтинг для участников: только имя и %');
  ov = (await call(uAdmin, '/admin/overview')).j;
  assert.strictEqual(ov.rating.length, 2); assert.strictEqual(ov.rating[0].tag, A.tag); ok('у админа рейтинг сформирован автоматически');

  // защита от переотправки/правки
  assert.strictEqual((await call(uA, '/answer', { qid: 1, selected: [0] })).status, 409); ok('после сдачи ответы менять нельзя');

  // завершение сессии и новая
  assert.strictEqual((await call(uAdmin, '/admin/overview')).j.current.status, 'running');
  await call(uAdmin, '/admin/stop', {});
  assert.strictEqual((await call(uAdmin, '/admin/overview')).j.current.status, 'finished'); ok('админ завершил сессию');
  assert.strictEqual((await call(uA, '/results')).j.result.percent, 100); ok('результаты остались после завершения');
  await call(uAdmin, '/admin/new', {});
  assert.strictEqual((await call(uA, '/state')).j.session.status, 'lobby');
  assert.strictEqual((await call(uA, '/results')).j.result.percent, 100); ok('новая сессия: прошлый результат виден, рейтинг прежний');

  // досрочная остановка: незаконченные автоматически сдаются
  await call(uA, '/join', {}); await call(uB, '/join', {});
  await call(uAdmin, '/admin/start', {});
  const t3 = (await call(uA, '/test')).j;
  await call(uA, '/answer', { qid: t3.questions[0].id, selected: rightOf(t3.questions[0].id) });
  await call(uAdmin, '/admin/stop', {});
  const rr = (await call(uA, '/results')).j.result;
  assert.strictEqual(rr.total, 24); assert.strictEqual(rr.correct, 1); ok('при остановке админом работы сдаются автоматически');

  // CSV
  const csv = core.exportCsv();
  assert.ok(csv.csv.includes('Место') && csv.csv.includes('@' + A.tag)); ok('экспорт CSV работает');

  server.close(); core.close();
  console.log('\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ');
})().catch((e) => { console.error('\nОШИБКА:', e.message); process.exit(1); });
