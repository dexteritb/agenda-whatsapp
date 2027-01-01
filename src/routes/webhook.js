const express = require('express');
const zapi = require('../zapi');
const conversationManager = require('../conversationManager');

const router = express.Router();

router.post('/zapi', async (req, res) => {
  // valida que a chamada veio mesmo da Z-API, usando um segredo configurado
  // tanto aqui (.env) quanto no painel da Z-API (query param "?secret=...")
  if (process.env.ZAPI_WEBHOOK_SECRET && req.query.secret !== process.env.ZAPI_WEBHOOK_SECRET) {
    return res.status(401).send('unauthorized');
  }

  // responde já para a Z-API não re-tentar o webhook; o processamento
  // continua em segundo plano
  res.status(200).send('ok');

  try {
    const incoming = zapi.parseIncomingWebhook(req.body);
    if (!incoming) return;
    await conversationManager.handleIncomingMessage(incoming.phoneNumber, incoming.text, incoming.senderName);
  } catch (err) {
    console.error('[webhook] Erro ao processar mensagem recebida:', err);
  }
});

module.exports = router;
