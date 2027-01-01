const { google } = require('googleapis');
const db = require('./db');

function newOAuthClient() {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
}

/**
 * Gera o link de autorização que a assistente manda no WhatsApp para o
 * usuário conectar o Google Calendar dele pela primeira vez.
 * O `state` carrega o número de telefone para sabermos, no callback,
 * de quem são os tokens recebidos.
 */
function buildAuthUrl(phoneNumber) {
  const oauth2Client = newOAuthClient();
  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent', // força retorno do refresh_token mesmo se já autorizou antes
    scope: [
      'https://www.googleapis.com/auth/calendar.events',
      'https://www.googleapis.com/auth/userinfo.email',
    ],
    state: phoneNumber,
  });
}

async function handleOAuthCallback(code, phoneNumber) {
  const oauth2Client = newOAuthClient();
  const { tokens } = await oauth2Client.getToken(code);
  oauth2Client.setCredentials(tokens);

  const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
  const { data: userInfo } = await oauth2.userinfo.get();

  await db.updateUser(phoneNumber, {
    google_refresh_token: tokens.refresh_token || null,
    google_access_token: tokens.access_token || null,
    google_token_expiry: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
    google_email: userInfo.email || null,
  });

  return userInfo.email;
}

async function getAuthorizedClientForUser(user) {
  if (!user.google_refresh_token) return null;

  const oauth2Client = newOAuthClient();
  oauth2Client.setCredentials({
    refresh_token: user.google_refresh_token,
    access_token: user.google_access_token,
    expiry_date: user.google_token_expiry ? new Date(user.google_token_expiry).getTime() : null,
  });

  // googleapis renova o access_token sozinho quando necessário; persistimos
  // o novo token para não precisar renovar de novo na próxima chamada.
  oauth2Client.on('tokens', async (tokens) => {
    const fields = {};
    if (tokens.access_token) fields.google_access_token = tokens.access_token;
    if (tokens.expiry_date) fields.google_token_expiry = new Date(tokens.expiry_date);
    if (Object.keys(fields).length > 0) {
      await db.updateUser(user.phone_number, fields);
    }
  });

  return oauth2Client;
}

/**
 * Cria o evento na agenda do usuário dono da reunião.
 * Retorna o ID do evento criado no Google Calendar (guardado em meetings.google_event_id).
 */
async function createEvent(user, { title, description, startsAt, endsAt }) {
  const authClient = await getAuthorizedClientForUser(user);
  if (!authClient) {
    throw new Error('USER_NOT_CONNECTED_TO_GOOGLE');
  }

  const calendar = google.calendar({ version: 'v3', auth: authClient });
  const timezone = user.timezone || process.env.TIMEZONE || 'America/Sao_Paulo';

  const { data } = await calendar.events.insert({
    calendarId: user.google_calendar_id || 'primary',
    requestBody: {
      summary: title,
      description: description || undefined,
      start: { dateTime: startsAt, timeZone: timezone },
      end: { dateTime: endsAt, timeZone: timezone },
    },
  });

  return data.id;
}

async function updateEvent(user, googleEventId, { startsAt, endsAt }) {
  const authClient = await getAuthorizedClientForUser(user);
  if (!authClient || !googleEventId) return;

  const calendar = google.calendar({ version: 'v3', auth: authClient });
  const timezone = user.timezone || process.env.TIMEZONE || 'America/Sao_Paulo';

  await calendar.events.patch({
    calendarId: user.google_calendar_id || 'primary',
    eventId: googleEventId,
    requestBody: {
      start: { dateTime: startsAt, timeZone: timezone },
      end: { dateTime: endsAt, timeZone: timezone },
    },
  });
}

async function deleteEvent(user, googleEventId) {
  if (!googleEventId) return;
  const authClient = await getAuthorizedClientForUser(user);
  if (!authClient) return;
  const calendar = google.calendar({ version: 'v3', auth: authClient });
  try {
    await calendar.events.delete({
      calendarId: user.google_calendar_id || 'primary',
      eventId: googleEventId,
    });
  } catch (err) {
    // evento já pode ter sido apagado manualmente no Google Calendar; não é fatal
    console.warn('[googleCalendar] Falha ao apagar evento (ignorando):', err.message);
  }
}

module.exports = {
  buildAuthUrl,
  handleOAuthCallback,
  createEvent,
  updateEvent,
  deleteEvent,
};
