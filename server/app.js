const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { verifyInitData } = require('./auth');

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createApp(cfg) {
  const db = new Database(cfg.dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status TEXT NOT NULL,           -- lobby | running | finished
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS attempts(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      tag TEXT NOT NULL,
      tg_id INTEGER,
      status TEXT NOT NULL,           -- waiting | in_progress | submitted
      qorder TEXT,                    -- JSON: порядок id вопросов
      answers TEXT NOT NULL DEFAULT '{}',
      correct INTEGER,
      total INTEGER,
      percent REAL,
      joined_at INTEGER NOT NULL,
      started_at INTEGER,
      submitted_at INTEGER,
      UNIQUE(session_id, tag)
    );
  `);

  const questions = JSON.parse(fs.readFileSync(cfg.questionsPath, 'utf8'));
  const qById = new Map(questions.map((q) => [q.id, q]));
  const participants = new Map(
    JSON.parse(fs.readFileSync(cfg.participantsPath, 'utf8')).map((p) => [p.tag, p])
  );
  const limitMs = (cfg.timeLimitMin || 0) * 60000;

  // ---------- данные ----------
  const currentSession = () => {
    let s = db.prepare('SELECT * FROM sessions ORDER BY id DESC LIMIT 1').get();
    if (!s) {
      const id = db.prepare('INSERT INTO sessions(status, created_at) VALUES(?, ?)').run('lobby', Date.now()).lastInsertRowid;
      s = db.prepare('SELECT * FROM sessions WHERE id=?').get(id);
    }
    return s;
  };
  const getAttempt = (sid, tag) => db.prepare('SELECT * FROM attempts WHERE session_id=? AND tag=?').get(sid, tag);

  const fullName = (tag) => {
    const p = participants.get(tag);
    return p ? `${p.first} ${p.last}`.trim() : tag;
  };
  const ratingName = (tag) => {
    const p = participants.get(tag);
    if (!p) return tag;
    return cfg.ratingName === 'first' ? p.first || tag : `${p.first} ${p.last}`.trim();
  };

  function grade(att) {
    const answers = JSON.parse(att.answers || '{}');
    const order = JSON.parse(att.qorder || '[]');
    let correct = 0;
    for (const qid of order) {
      const q = qById.get(qid);
      const sel = answers[qid];
      if (!q || !Array.isArray(sel) || !sel.length) continue;
      const right = q.options.map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0);
      if (sel.length === right.length && right.every((i) => sel.includes(i))) correct++;
    }
    const total = order.length;
    return { correct, total, percent: total ? Math.round((correct / total) * 1000) / 10 : 0 };
  }

  function submitAttempt(att) {
    const g = grade(att);
    db.prepare('UPDATE attempts SET status=?, correct=?, total=?, percent=?, submitted_at=? WHERE id=?').run(
      'submitted', g.correct, g.total, g.percent, Date.now(), att.id
    );
  }

  function beginAttempt(attId) {
    db.prepare('UPDATE attempts SET status=?, qorder=?, started_at=? WHERE id=?').run(
      'in_progress', JSON.stringify(shuffle(questions.map((q) => q.id))), Date.now(), attId
    );
  }

  function finishSession(sid) {
    const tx = db.transaction(() => {
      db.prepare('UPDATE sessions SET status=?, finished_at=? WHERE id=?').run('finished', Date.now(), sid);
      for (const a of db.prepare("SELECT * FROM attempts WHERE session_id=? AND status='in_progress'").all(sid)) submitAttempt(a);
      db.prepare("DELETE FROM attempts WHERE session_id=? AND status='waiting'").run(sid);
    });
    tx();
  }

  function tick() {
    const s = currentSession();
    if (s.status === 'running' && limitMs && Date.now() > s.started_at + limitMs) finishSession(s.id);
  }

  function rowsFor(sid) {
    return db.prepare('SELECT * FROM attempts WHERE session_id=?').all(sid);
  }
  const byRank = (a, b) =>
    b.percent - a.percent || (a.submitted_at - a.started_at) - (b.submitted_at - b.started_at);

  function latestRatedSessionId() {
    const r = db.prepare("SELECT session_id AS id FROM attempts WHERE status='submitted' ORDER BY session_id DESC LIMIT 1").get();
    return r ? r.id : null;
  }

  function exportCsv(sid) {
    const s = sid || (currentSession().status === 'lobby' ? latestRatedSessionId() : currentSession().id) || latestRatedSessionId();
    if (!s) return null;
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = rowsFor(s).filter((a) => a.status === 'submitted').sort(byRank);
    const lines = [['Место', 'Фамилия Имя', 'Telegram', 'Город', 'Правильных', 'Всего', 'Процент', 'Время (сек)'].map(esc).join(';')];
    rows.forEach((a, i) => {
      const p = participants.get(a.tag) || {};
      lines.push([i + 1, `${p.last || ''} ${p.first || ''}`.trim(), '@' + a.tag, p.city || '', a.correct, a.total, a.percent, Math.round((a.submitted_at - a.started_at) / 1000)].map(esc).join(';'));
    });
    return { sessionId: s, csv: '﻿' + lines.join('\n') };
  }

  // ---------- http ----------
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (req, res) => res.type('text').send('ok'));
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: 0, etag: true }));

  const api = express.Router();

  api.use((req, res, next) => {
    const h = req.get('authorization') || '';
    const user = verifyInitData(h.startsWith('tma ') ? h.slice(4) : '', cfg.botToken, cfg.maxAgeSec || 86400);
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    const uname = (user.username || '').toLowerCase();
    const isAdmin = cfg.adminIds.has(String(user.id)) || (!!uname && cfg.adminUsernames.has(uname));
    const participant = uname ? participants.get(uname) || null : null;
    if (!participant && !isAdmin) return res.status(403).json({ error: 'not_allowed', username: user.username || null });
    req.u = {
      id: user.id,
      username: uname,
      isAdmin,
      participant,
      name: participant ? fullName(uname) : user.first_name || uname || 'Админ',
    };
    tick();
    next();
  });

  const adminOnly = (req, res, next) => (req.u.isAdmin ? next() : res.status(403).json({ error: 'admin_only' }));
  const participantOnly = (req, res, next) => (req.u.participant ? next() : res.status(403).json({ error: 'not_participant' }));

  function state(u) {
    const s = currentSession();
    const att = u.participant ? getAttempt(s.id, u.username) : null;
    return {
      me: { name: u.name, isAdmin: u.isAdmin, isParticipant: !!u.participant },
      session: {
        id: s.id,
        status: s.status,
        deadline: s.status === 'running' && limitMs ? s.started_at + limitMs : null,
      },
      attempt: att ? { status: att.status } : null,
      total: questions.length,
      serverTime: Date.now(),
    };
  }

  api.get('/state', (req, res) => res.json(state(req.u)));

  api.post('/join', participantOnly, (req, res) => {
    const s = currentSession();
    if (s.status === 'finished') return res.status(409).json({ error: 'session_finished' });
    if (!getAttempt(s.id, req.u.username)) {
      const id = db.prepare('INSERT INTO attempts(session_id, tag, tg_id, status, joined_at) VALUES(?,?,?,?,?)')
        .run(s.id, req.u.username, req.u.id, 'waiting', Date.now()).lastInsertRowid;
      if (s.status === 'running') beginAttempt(id);
    }
    res.json(state(req.u));
  });

  api.get('/test', participantOnly, (req, res) => {
    const s = currentSession();
    const att = getAttempt(s.id, req.u.username);
    if (!att || att.status !== 'in_progress' || s.status !== 'running') return res.status(409).json({ error: 'not_running' });
    const order = JSON.parse(att.qorder);
    res.json({
      deadline: limitMs ? s.started_at + limitMs : null,
      serverTime: Date.now(),
      answers: JSON.parse(att.answers),
      questions: order.map((id) => {
        const q = qById.get(id);
        return { id: q.id, text: q.text, options: q.options.map((o) => o.text) }; // флаги correct НЕ отправляются
      }),
    });
  });

  api.post('/answer', participantOnly, (req, res) => {
    const { qid, selected } = req.body || {};
    const s = currentSession();
    const att = getAttempt(s.id, req.u.username);
    if (!att || att.status !== 'in_progress' || s.status !== 'running') return res.status(409).json({ error: 'not_running' });
    const q = qById.get(qid);
    const sel = Array.isArray(selected) ? [...new Set(selected)] : null;
    if (!q || !sel || sel.length < 1 || sel.length > 3 || sel.some((i) => !Number.isInteger(i) || i < 0 || i > 3)) {
      return res.status(400).json({ error: 'bad_answer' });
    }
    const answers = JSON.parse(att.answers);
    answers[qid] = sel.sort();
    db.prepare('UPDATE attempts SET answers=? WHERE id=?').run(JSON.stringify(answers), att.id);
    res.json({ ok: true });
  });

  api.post('/submit', participantOnly, (req, res) => {
    const s = currentSession();
    const att = getAttempt(s.id, req.u.username);
    if (!att) return res.status(409).json({ error: 'no_attempt' });
    if (att.status === 'in_progress') submitAttempt(att);
    res.json({ ok: true });
  });

  api.get('/results', participantOnly, (req, res) => {
    const a = db.prepare("SELECT * FROM attempts WHERE tag=? AND status='submitted' ORDER BY session_id DESC LIMIT 1").get(req.u.username);
    res.json({ result: a ? { correct: a.correct, total: a.total, percent: a.percent } : null });
  });

  api.get('/rating', (req, res) => {
    const sid = latestRatedSessionId();
    if (!sid) return res.json({ rating: [] });
    const rows = rowsFor(sid).filter((a) => a.status === 'submitted').sort(byRank);
    res.json({
      rating: rows.map((a, i) => ({ place: i + 1, name: ratingName(a.tag), percent: a.percent, mine: a.tag === req.u.username })),
    });
  });

  // ---------- админ ----------
  api.get('/admin/overview', adminOnly, (req, res) => {
    const cur = currentSession();
    const sid = Number(req.query.session) || cur.id;
    const sess = db.prepare('SELECT * FROM sessions WHERE id=?').get(sid) || cur;
    const rows = rowsFor(sess.id);
    const cnt = (st) => rows.filter((a) => a.status === st).length;
    const submitted = rows.filter((a) => a.status === 'submitted').sort(byRank);
    res.json({
      current: { id: cur.id, status: cur.status },
      session: { id: sess.id, status: sess.status },
      sessions: db.prepare('SELECT id, status FROM sessions ORDER BY id DESC LIMIT 30').all(),
      counts: { waiting: cnt('waiting'), in_progress: cnt('in_progress'), submitted: cnt('submitted') },
      total: questions.length,
      deadline: cur.status === 'running' && limitMs ? cur.started_at + limitMs : null,
      serverTime: Date.now(),
      waiting: rows.filter((a) => a.status === 'waiting').map((a) => fullName(a.tag)),
      inProgress: rows.filter((a) => a.status === 'in_progress').map((a) => ({
        name: fullName(a.tag),
        answered: Object.keys(JSON.parse(a.answers)).length,
      })),
      rating: submitted.map((a, i) => ({
        place: i + 1,
        name: fullName(a.tag),
        tag: a.tag,
        city: (participants.get(a.tag) || {}).city || '',
        correct: a.correct,
        total: a.total,
        percent: a.percent,
        seconds: Math.round((a.submitted_at - a.started_at) / 1000),
      })),
    });
  });

  api.post('/admin/start', adminOnly, (req, res) => {
    const s = currentSession();
    if (s.status !== 'lobby') return res.status(409).json({ error: 'not_lobby' });
    db.transaction(() => {
      db.prepare('UPDATE sessions SET status=?, started_at=? WHERE id=?').run('running', Date.now(), s.id);
      for (const a of db.prepare("SELECT id FROM attempts WHERE session_id=? AND status='waiting'").all(s.id)) beginAttempt(a.id);
    })();
    res.json({ ok: true });
  });

  api.post('/admin/stop', adminOnly, (req, res) => {
    const s = currentSession();
    if (s.status !== 'running') return res.status(409).json({ error: 'not_running' });
    finishSession(s.id);
    res.json({ ok: true });
  });

  api.post('/admin/new', adminOnly, (req, res) => {
    const s = currentSession();
    if (s.status === 'running') return res.status(409).json({ error: 'still_running' });
    if (s.status === 'finished') db.prepare('INSERT INTO sessions(status, created_at) VALUES(?, ?)').run('lobby', Date.now());
    res.json({ ok: true });
  });

  api.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });
  app.use('/api', api);

  const isAdminUser = (from) =>
    !!from && (cfg.adminIds.has(String(from.id)) || (!!from.username && cfg.adminUsernames.has(from.username.toLowerCase())));

  return { app, exportCsv, isAdminUser, close: () => db.close(), stats: { questions: questions.length, participants: participants.size } };
}

module.exports = { createApp };
