const express = require('express');
const googleCalendar = require('../googleCalendar');
const db = require('../db');
const zapi = require('../zapi');

const router = express.Router();

router.get('/google/callback', async (req, res) => {
  const { code, state: phoneNumber, error } = req.query;

  if (error) {
    return res.send('Autorização cancelada. Pode fechar esta aba e tentar novamente pelo WhatsApp.');
  }
  if (!code || !phoneNumber) {
    return res.status(400).send('Requisição inválida.');
  }

  try {
    const email = await googleCalendar.handleOAuthCallback(code, phoneNumber);
    await db.setConversationState(phoneNumber, null, {});

    const user = await db.getOrCreateUser(phoneNumber);
    await zapi.sendText(
      phoneNumber,
      `Conectei sua agenda do Google (${email}). Agora pode me pedir para marcar reuniões, ex.: "marcar reunião quinta às 14h com o Dione".`
    );

    res.send(`
      <html><body style="font-family: sans-serif; text-align:center; padding-top: 60px;">
        <h2>Conectado com sucesso! ✅</h2>
        <p>Pode fechar esta aba e voltar para o WhatsApp.</p>
      </body></html>
    `);
  } catch (err) {
    console.error('[oauth] Erro no callback do Google:', err);
    res.status(500).send('Ocorreu um erro ao concluir a conexão. Peça um novo link pelo WhatsApp.');
  }
});

module.exports = router;
