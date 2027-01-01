const cron = require('node-cron');
const db = require('./db');
const zapi = require('./zapi');
const reminders = require('./reminders');
const { DateTime } = require('luxon');

const REMINDER_MINUTES_BEFORE = parseInt(process.env.REMINDER_MINUTES_BEFORE || '30', 10);

async function sendDueReminders() {
  const { rows } = await db.query(
    `SELECT m.*, u.timezone, u.display_name
     FROM meetings m
     JOIN users u ON u.phone_number = m.owner_phone_number
     WHERE m.status = 'confirmada'
       AND m.reminder_sent_at IS NULL
       AND m.starts_at <= now() + ($1 || ' minutes')::interval
       AND m.starts_at > now()`,
    [REMINDER_MINUTES_BEFORE]
  );

  for (const meeting of rows) {
    const timezone = meeting.timezone || process.env.TIMEZONE || 'America/Sao_Paulo';
    const horario = DateTime.fromJSDate(meeting.starts_at).setZone(timezone).setLocale('pt-BR').toFormat('HH:mm');
    try {
      await zapi.sendText(
        meeting.owner_phone_number,
        `⏰ Lembrete: "${meeting.title}" às ${horario}${meeting.participants_text ? ` com ${meeting.participants_text}` : ''}.`
      );
      await db.query('UPDATE meetings SET reminder_sent_at = now() WHERE id = $1', [meeting.id]);
    } catch (err) {
      console.error(`[scheduler] Falha ao enviar lembrete da reunião ${meeting.id}:`, err.message);
    }
  }
}

/**
 * Dispara os lembretes avulsos (diários/semanais/mensais/únicos) cujo
 * next_fire_at já chegou, manda a mensagem e recalcula a próxima ocorrência.
 */
async function sendDueStandaloneReminders() {
  const { rows } = await db.query(
    `SELECT r.*, u.timezone
     FROM reminders r
     JOIN users u ON u.phone_number = r.owner_phone_number
     WHERE r.status = 'ativo' AND r.next_fire_at <= now()`
  );

  for (const reminder of rows) {
    const timezone = reminder.timezone || process.env.TIMEZONE || 'America/Sao_Paulo';
    try {
      await zapi.sendText(reminder.owner_phone_number, `🔔 Lembrete: ${reminder.message}`);

      const nextOccurrence = reminders.computeNextOccurrence(reminder, timezone);
      if (nextOccurrence) {
        await db.query('UPDATE reminders SET next_fire_at = $2, updated_at = now() WHERE id = $1', [
          reminder.id,
          nextOccurrence.toISO(),
        ]);
      } else {
        // lembrete do tipo "once": já cumpriu o papel, não repete
        await db.query("UPDATE reminders SET status = 'cancelado', updated_at = now() WHERE id = $1", [reminder.id]);
      }
    } catch (err) {
      console.error(`[scheduler] Falha ao enviar lembrete avulso ${reminder.id}:`, err.message);
    }
  }
}

function start() {
  // roda a cada minuto; as condições nas queries evitam reenviar o mesmo aviso
  cron.schedule('* * * * *', () => {
    sendDueReminders().catch((err) => console.error('[scheduler] Erro no ciclo de lembretes de reunião:', err));
    sendDueStandaloneReminders().catch((err) => console.error('[scheduler] Erro no ciclo de lembretes avulsos:', err));
  });
  console.log(`[scheduler] Lembretes de reunião: ${REMINDER_MINUTES_BEFORE} min antes. Lembretes avulsos: checados a cada minuto.`);
}

module.exports = { start, sendDueReminders, sendDueStandaloneReminders };
