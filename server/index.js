const fs = require('fs');
const path = require('path');

// Минимальная загрузка .env (без зависимостей)
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const { createApp } = require('./app');
const { startBot } = require('./bot');

const list = (v) => new Set((v || '').split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean));

if (!process.env.BOT_TOKEN) {
  console.error('Не задан BOT_TOKEN (токен от @BotFather).');
  process.exit(1);
}
const dataDir = path.join(__dirname, '..', 'data');
const cfg = {
  botToken: process.env.BOT_TOKEN,
  dbPath: process.env.DB_PATH || path.join(dataDir, 'app.db'),
  questionsPath: path.join(dataDir, 'questions.json'),
  participantsPath: path.join(dataDir, 'participants.json'),
  adminUsernames: list(process.env.ADMIN_USERNAMES),
  adminIds: list(process.env.ADMIN_IDS),
  ratingName: process.env.RATING_NAME === 'first' ? 'first' : 'full',
  timeLimitMin: Number(process.env.TIME_LIMIT_MIN) || 0,
};
if (!cfg.adminUsernames.size && !cfg.adminIds.size) console.warn('ВНИМАНИЕ: не задан ни ADMIN_USERNAMES, ни ADMIN_IDS — панели админа ни у кого не будет.');

const core = createApp(cfg);
const webhookSecret = require('crypto').createHash('sha256').update('wh:' + cfg.botToken).digest('hex').slice(0, 32);
let botHandler = null;
core.app.post(`/tg/${webhookSecret}`, (req, res) => { res.sendStatus(200); if (botHandler) botHandler(req.body); });
const port = Number(process.env.PORT) || 3000;
core.app.listen(port, () => console.log(`Сервер на порту ${port}. Вопросов: ${core.stats.questions}, допущено участников: ${core.stats.participants}`));

startBot({
  token: cfg.botToken,
  webappUrl: process.env.WEBAPP_URL,
  webhookSecret,
  isAdminUser: core.isAdminUser,
  exportCsv: core.exportCsv,
}).then((b) => { botHandler = b.handleUpdate; }).catch((e) => console.error('Бот не запущен:', e.message));
