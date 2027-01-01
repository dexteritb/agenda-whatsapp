const axios = require('axios');

function baseUrl() {
  const { ZAPI_INSTANCE_ID, ZAPI_TOKEN } = process.env;
  return `https://api.z-api.io/instances/${ZAPI_INSTANCE_ID}/token/${ZAPI_TOKEN}`;
}

function client() {
  return axios.create({
    baseURL: baseUrl(),
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.ZAPI_CLIENT_TOKEN
        ? { 'Client-Token': process.env.ZAPI_CLIENT_TOKEN }
        : {}),
    },
    timeout: 15000,
  });
}

/**
 * Envia uma mensagem de texto simples para um número.
 * phoneNumber deve estar no formato DDI+DDD+numero, só dígitos (ex.: 5593991446311).
 */
async function sendText(phoneNumber, message) {
  try {
    await client().post('/send-text', {
      phone: phoneNumber,
      message,
    });
  } catch (err) {
    console.error(
      `[zapi] Falha ao enviar mensagem para ${phoneNumber}:`,
      err.response ? err.response.data : err.message
    );
    throw err;
  }
}

/**
 * Normaliza o payload de webhook recebido da Z-API para o formato que o
 * resto da aplicação usa. A Z-API manda formatos ligeiramente diferentes
 * dependendo do tipo de evento (texto, figurinha, etc.) — aqui tratamos
 * apenas mensagens de texto recebidas de um contato (ignora mensagens
 * enviadas pelo próprio número conectado, grupos e outros tipos).
 *
 * Ajuste este parser se o formato do seu webhook Z-API vier diferente —
 * confira o payload real em "Webhooks" > "Ao receber" no painel da Z-API.
 */
function parseIncomingWebhook(body) {
  if (!body) return null;
  if (body.fromMe) return null; // mensagem enviada pelo próprio WhatsApp conectado
  if (body.isGroup) return null; // esta assistente é 1:1 por número; ignore grupos

  const phoneNumber = body.phone;
  const text =
    (body.text && body.text.message) ||
    body.body ||
    (body.message && body.message.text) ||
    null;

  if (!phoneNumber || !text) return null;

  return {
    phoneNumber: String(phoneNumber).replace(/\D/g, ''),
    text: String(text).trim(),
    senderName: body.senderName || body.chatName || null,
    raw: body,
  };
}

module.exports = { sendText, parseIncomingWebhook };
