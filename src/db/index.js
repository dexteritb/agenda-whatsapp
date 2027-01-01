const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

async function query(text, params) {
  return pool.query(text, params);
}

/**
 * Busca o usuário pelo número de WhatsApp, criando um registro vazio
 * se ainda não existir. É esta função que garante a separação por
 * número: toda a lógica da assistente parte de um usuário já
 * isolado pelo telefone.
 */
async function getOrCreateUser(phoneNumber) {
  const existing = await query('SELECT * FROM users WHERE phone_number = $1', [phoneNumber]);
  if (existing.rows.length > 0) return existing.rows[0];

  const inserted = await query(
    `INSERT INTO users (phone_number) VALUES ($1)
     ON CONFLICT (phone_number) DO UPDATE SET phone_number = EXCLUDED.phone_number
     RETURNING *`,
    [phoneNumber]
  );
  return inserted.rows[0];
}

async function updateUser(phoneNumber, fields) {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClauses = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const values = keys.map((k) => fields[k]);
  await query(
    `UPDATE users SET ${setClauses}, updated_at = now() WHERE phone_number = $1`,
    [phoneNumber, ...values]
  );
}

async function setConversationState(phoneNumber, state, context = {}) {
  await query(
    `UPDATE users SET conversation_state = $2, conversation_context = $3, updated_at = now()
     WHERE phone_number = $1`,
    [phoneNumber, state, JSON.stringify(context)]
  );
}

async function logMessage(phoneNumber, direction, body) {
  await query(
    'INSERT INTO message_log (phone_number, direction, body) VALUES ($1, $2, $3)',
    [phoneNumber, direction, body]
  );
}

async function getRecentMessages(phoneNumber, limit = 10) {
  const result = await query(
    `SELECT direction, body, created_at FROM message_log
     WHERE phone_number = $1 ORDER BY created_at DESC LIMIT $2`,
    [phoneNumber, limit]
  );
  return result.rows.reverse();
}

module.exports = {
  pool,
  query,
  getOrCreateUser,
  updateUser,
  setConversationState,
  logMessage,
  getRecentMessages,
};
