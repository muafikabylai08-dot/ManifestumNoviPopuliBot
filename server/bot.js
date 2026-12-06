// Бот на long polling: /start присылает кнопку мини-аппа, /export (для админов) присылает CSV с результатами.
async function startBot({ token, webappUrl, webhookSecret, isAdminUser, exportCsv }) {
  const call = async (method, body) => {
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const j = await r.json();
    if (!j.ok) throw new Error(`${method}: ${j.description}`);
    return j.result;
  };

  if (webappUrl) {
    await call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Тест', web_app: { url: webappUrl } } });
  }

  const openKb = webappUrl
    ? { inline_keyboard: [[{ text: 'Открыть тест', web_app: { url: webappUrl } }]] }
    : undefined;

  async function onMessage(m) {
    const text = (m.text || '').trim();
    if (text.startsWith('/start')) {
      await call('sendMessage', { chat_id: m.chat.id, text: 'Добро пожаловать! Нажмите кнопку, чтобы открыть тест.', reply_markup: openKb });
    } else if (text.startsWith('/export') && isAdminUser(m.from)) {
      const out = exportCsv();
      if (!out) return call('sendMessage', { chat_id: m.chat.id, text: 'Пока нет завершённых результатов.' });
      const form = new FormData();
      form.append('chat_id', String(m.chat.id));
      form.append('document', new Blob([out.csv], { type: 'text/csv' }), `results_${out.sessionId}.csv`);
      const r = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form });
      if (!(await r.json()).ok) console.error('sendDocument failed');
    }
  }

  const handleUpdate = (u) => (u && u.message ? onMessage(u.message).catch((e) => console.error('bot handler:', e.message)) : null);

  // Webhook: Telegram сам «будит» сервис на бесплатном хостинге. Без HTTPS-адреса — long polling.
  if (webappUrl && /^https:/.test(webappUrl)) {
    await call('setWebhook', { url: `${webappUrl.replace(/\/$/, '')}/tg/${webhookSecret}`, allowed_updates: ['message'], drop_pending_updates: false });
    console.log('Бот запущен (webhook)');
    return { handleUpdate };
  }
  await call('deleteWebhook');
  let offset = 0;
  (async function loop() {
    for (;;) {
      try {
        const updates = await call('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] });
        for (const u of updates) { offset = u.update_id + 1; await handleUpdate(u); }
      } catch (e) {
        console.error('bot polling:', e.message);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
  console.log('Бот запущен (long polling)');
  return { handleUpdate };
}

module.exports = { startBot };
