const { DateTime } = require('luxon');

const WEEKDAY_NAMES_PT = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

function clampDayInMonth(dt, day) {
  const lastDay = dt.daysInMonth;
  return dt.set({ day: Math.min(day, lastDay) });
}

// Converte 0=domingo..6=sábado (convenção usada no resto do app) para o
// weekday do luxon, que é 1=segunda..7=domingo.
function toLuxonWeekday(dayOfWeek) {
  return dayOfWeek === 0 ? 7 : dayOfWeek;
}

function parseTimeOfDay(timeOfDay) {
  const [hh, mm] = String(timeOfDay).split(':').map((n) => parseInt(n, 10));
  return { hh, mm: mm || 0 };
}

/**
 * Calcula o primeiro next_fire_at ao criar um lembrete novo, a partir de
 * "agora" no fuso do usuário.
 */
function computeInitialNextFireAt(draft, timezone) {
  const now = DateTime.now().setZone(timezone);
  const { hh, mm } = parseTimeOfDay(draft.time_of_day);

  if (draft.recurrence === 'once') {
    return DateTime.fromISO(draft.starts_at_iso, { zone: timezone });
  }

  if (draft.recurrence === 'daily') {
    let candidate = now.set({ hour: hh, minute: mm, second: 0, millisecond: 0 });
    if (candidate <= now) candidate = candidate.plus({ days: 1 });
    return candidate;
  }

  if (draft.recurrence === 'weekly') {
    const targetWeekday = toLuxonWeekday(draft.day_of_week);
    let candidate = now.set({ hour: hh, minute: mm, second: 0, millisecond: 0 });
    const diff = (targetWeekday - candidate.weekday + 7) % 7;
    candidate = candidate.plus({ days: diff });
    if (candidate <= now) candidate = candidate.plus({ days: 7 });
    return candidate;
  }

  if (draft.recurrence === 'monthly') {
    let candidate = clampDayInMonth(
      now.set({ hour: hh, minute: mm, second: 0, millisecond: 0 }),
      draft.day_of_month
    );
    if (candidate <= now) {
      candidate = clampDayInMonth(
        now.plus({ months: 1 }).set({ day: 1, hour: hh, minute: mm, second: 0, millisecond: 0 }),
        draft.day_of_month
      );
    }
    return candidate;
  }

  throw new Error(`Recorrência desconhecida: ${draft.recurrence}`);
}

/**
 * Calcula a próxima ocorrência depois que um lembrete recorrente acabou de disparar.
 * Retorna null para lembretes 'once' (não repetem).
 */
function computeNextOccurrence(reminder, timezone) {
  const current = DateTime.fromJSDate(new Date(reminder.next_fire_at)).setZone(timezone);

  if (reminder.recurrence === 'once') return null;
  if (reminder.recurrence === 'daily') return current.plus({ days: 1 });
  if (reminder.recurrence === 'weekly') return current.plus({ weeks: 1 });
  if (reminder.recurrence === 'monthly') {
    return clampDayInMonth(current.plus({ months: 1 }).set({ day: 1 }), reminder.day_of_month).set({
      hour: current.hour,
      minute: current.minute,
      second: 0,
      millisecond: 0,
    });
  }
  return null;
}

function describeRecurrence(reminder, timezone) {
  const time = String(reminder.time_of_day).slice(0, 5);
  if (reminder.recurrence === 'once') {
    const dt = DateTime.fromJSDate(new Date(reminder.next_fire_at)).setZone(timezone).setLocale('pt-BR');
    return `uma vez, em ${dt.toFormat("cccc, dd/MM 'às' HH:mm")}`;
  }
  if (reminder.recurrence === 'daily') return `todo dia às ${time}`;
  if (reminder.recurrence === 'weekly') return `toda ${WEEKDAY_NAMES_PT[reminder.day_of_week]} às ${time}`;
  if (reminder.recurrence === 'monthly') return `todo dia ${reminder.day_of_month} do mês às ${time}`;
  return '';
}

module.exports = { computeInitialNextFireAt, computeNextOccurrence, describeRecurrence, WEEKDAY_NAMES_PT };
