const { DateTime } = require('luxon');
const db = require('./db');
const zapi = require('./zapi');
const nlu = require('./nlu');
const googleCalendar = require('./googleCalendar');
const reminders = require('./reminders');

const DEFAULT_TZ = process.env.TIMEZONE || 'America/Sao_Paulo';

function formatDateTimePt(iso, timezone) {
  return DateTime.fromISO(iso, { zone: timezone || DEFAULT_TZ }).setLocale('pt-BR').toFormat("cccc, dd/MM 'às' HH:mm");
}

async function reply(phoneNumber, text) {
  await db.logMessage(phoneNumber, 'out', text);
  await zapi.sendText(phoneNumber, text);
}

/**
 * Ponto de entrada único para cada mensagem recebida no WhatsApp.
 * Tudo aqui é isolado por phoneNumber: usuário, estado de conversa e
 * reuniões de uma pessoa nunca se misturam com os de outra.
 */
async function handleIncomingMessage(phoneNumber, text, senderName) {
  const user = await db.getOrCreateUser(phoneNumber);
  await db.logMessage(phoneNumber, 'in', text);

  // --- Onboarding: nome ainda não coletado ---
  if (!user.display_name) {
    if (user.conversation_state === 'aguardando_nome_onboarding') {
      const name = text.trim();
      await db.updateUser(phoneNumber, { display_name: name });
      await startGoogleConnectionStep(phoneNumber, name);
      return;
    }
    await db.setConversationState(phoneNumber, 'aguardando_nome_onboarding');
    await reply(
      phoneNumber,
      `Oi! Eu sou a assistente de agendamento de reuniões. 🙂\nComo você se chama?`
    );
    return;
  }

  // --- Onboarding: aguardando o usuário concluir a conexão com o Google Calendar ---
  if (user.conversation_state === 'aguardando_conexao_google' && !user.google_refresh_token) {
    await reply(
      phoneNumber,
      'Ainda não vi a confirmação da conexão com o Google Calendar. Clique no link que mandei acima para autorizar — assim que conectar, já pode me pedir para marcar reuniões.'
    );
    return;
  }

  const refreshedUser = await db.getOrCreateUser(phoneNumber); // pega estado/contexto mais recente
  const pendingContext = refreshedUser.conversation_context || {};
  const recentMessages = await db.getRecentMessages(phoneNumber, 8);

  const result = await nlu.interpret({
    message: text,
    recentMessages,
    pendingContext,
    userTimezone: refreshedUser.timezone,
    userName: refreshedUser.display_name,
  });

  if (result.type === 'text') {
    await reply(phoneNumber, result.text);
    return;
  }

  switch (result.name) {
    case 'create_meeting':
      await handleCreateMeeting(refreshedUser, result.input, pendingContext);
      break;
    case 'confirm_pending':
      await handleConfirmPending(refreshedUser, result.input, pendingContext);
      break;
    case 'list_meetings':
      await handleListMeetings(refreshedUser, result.input);
      break;
    case 'cancel_meeting':
      await handleCancelMeeting(refreshedUser, result.input);
      break;
    case 'reschedule_meeting':
      await handleRescheduleMeeting(refreshedUser, result.input);
      break;
    case 'create_reminder':
      await handleCreateReminder(refreshedUser, result.input, pendingContext);
      break;
    case 'list_reminders':
      await handleListReminders(refreshedUser);
      break;
    case 'cancel_reminder':
      await handleCancelReminder(refreshedUser, result.input);
      break;
    case 'postpone_reminder':
      await handlePostponeReminder(refreshedUser, result.input);
      break;
    default:
      await reply(phoneNumber, 'Não entendi muito bem, pode reformular?');
  }
}

async function startGoogleConnectionStep(phoneNumber, name) {
  if ((await db.getOrCreateUser(phoneNumber)).google_refresh_token) {
    await db.setConversationState(phoneNumber, null, {});
    await reply(phoneNumber, `Prazer, ${name}! Sua agenda já está conectada. Pode me pedir para marcar uma reunião quando quiser.`);
    return;
  }
  const authUrl = googleCalendar.buildAuthUrl(phoneNumber);
  await db.setConversationState(phoneNumber, 'aguardando_conexao_google', {});
  await reply(
    phoneNumber,
    `Prazer, ${name}! Último passo: conecte seu Google Calendar clicando no link abaixo.\n\n${authUrl}\n\nDepois disso você já pode me pedir coisas como "marcar reunião quinta às 14h com o Dione".`
  );
}

async function handleCreateMeeting(user, input, pendingContext) {
  const draft = {
    title: input.title || pendingContext.draft_meeting?.title || null,
    participants_text: input.participants_text || pendingContext.draft_meeting?.participants_text || null,
    starts_at_iso: input.starts_at_iso || pendingContext.draft_meeting?.starts_at_iso || null,
    duration_minutes: input.duration_minutes || pendingContext.draft_meeting?.duration_minutes || 60,
  };

  const missing = [];
  if (!draft.starts_at_iso) missing.push('data e horário');
  if (!draft.title && !draft.participants_text) missing.push('com quem é / qual o assunto');

  if (missing.length > 0) {
    await db.setConversationState(user.phone_number, 'aguardando_dados_reuniao', { draft_meeting: draft });
    await reply(
      user.phone_number,
      `Só preciso de mais uma informação: ${missing.join(' e ')}.`
    );
    return;
  }

  if (!draft.title) {
    draft.title = `Reunião com ${draft.participants_text}`;
  }

  const startsAt = DateTime.fromISO(draft.starts_at_iso, { zone: user.timezone || DEFAULT_TZ });
  const endsAt = startsAt.plus({ minutes: draft.duration_minutes });
  draft.starts_at_iso = startsAt.toISO();
  draft.ends_at_iso = endsAt.toISO();

  await db.setConversationState(user.phone_number, 'aguardando_confirmacao', { draft_meeting: draft });

  await reply(
    user.phone_number,
    `Confirma marcar "${draft.title}" em ${formatDateTimePt(draft.starts_at_iso, user.timezone)} (${draft.duration_minutes} min)? Responda "sim" ou "não".`
  );
}

async function handleConfirmPending(user, input, pendingContext) {
  if (user.conversation_state === 'aguardando_confirmacao' && pendingContext.draft_meeting) {
    const draft = pendingContext.draft_meeting;

    if (!input.confirmed) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Sem problemas, não marquei nada.');
      return;
    }

    if (!user.google_refresh_token) {
      await startGoogleConnectionStep(user.phone_number, user.display_name);
      return;
    }

    try {
      const googleEventId = await googleCalendar.createEvent(user, {
        title: draft.title,
        description: draft.participants_text ? `Com: ${draft.participants_text}` : undefined,
        startsAt: draft.starts_at_iso,
        endsAt: draft.ends_at_iso,
      });

      await db.query(
        `INSERT INTO meetings (owner_phone_number, title, participants_text, starts_at, ends_at, google_event_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [user.phone_number, draft.title, draft.participants_text, draft.starts_at_iso, draft.ends_at_iso, googleEventId]
      );

      await db.setConversationState(user.phone_number, null, {});
      await reply(
        user.phone_number,
        `Pronto! "${draft.title}" marcada para ${formatDateTimePt(draft.starts_at_iso, user.timezone)}. Vou te avisar por aqui antes do horário.`
      );
    } catch (err) {
      console.error('[conversationManager] Erro ao criar evento no Google Calendar:', err);
      await reply(user.phone_number, 'Tive um problema para criar o evento no Google Calendar. Pode tentar de novo em instantes?');
    }
    return;
  }

  if (user.conversation_state === 'aguardando_confirmacao_cancelamento' && pendingContext.meeting_to_cancel) {
    const meetingId = pendingContext.meeting_to_cancel.id;
    if (!input.confirmed) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Ok, mantive a reunião.');
      return;
    }

    const { rows } = await db.query('SELECT * FROM meetings WHERE id = $1 AND owner_phone_number = $2', [meetingId, user.phone_number]);
    const meeting = rows[0];
    if (meeting) {
      await googleCalendar.deleteEvent(user, meeting.google_event_id);
      await db.query("UPDATE meetings SET status = 'cancelada', updated_at = now() WHERE id = $1", [meetingId]);
    }
    await db.setConversationState(user.phone_number, null, {});
    await reply(user.phone_number, 'Reunião cancelada.');
    return;
  }

  if (user.conversation_state === 'aguardando_confirmacao_remarcacao' && pendingContext.meeting_reschedule) {
    const { id, new_starts_at_iso, new_ends_at_iso } = pendingContext.meeting_reschedule;

    if (!input.confirmed) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Ok, mantive a reunião no horário original.');
      return;
    }

    const { rows } = await db.query('SELECT * FROM meetings WHERE id = $1 AND owner_phone_number = $2', [id, user.phone_number]);
    const meeting = rows[0];
    if (!meeting) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Essa reunião não existe mais.');
      return;
    }

    try {
      await googleCalendar.updateEvent(user, meeting.google_event_id, {
        startsAt: new_starts_at_iso,
        endsAt: new_ends_at_iso,
      });
      await db.query(
        `UPDATE meetings SET starts_at = $2, ends_at = $3, reminder_sent_at = NULL, updated_at = now() WHERE id = $1`,
        [id, new_starts_at_iso, new_ends_at_iso]
      );
      await db.setConversationState(user.phone_number, null, {});
      await reply(
        user.phone_number,
        `Pronto, "${meeting.title}" foi remarcada para ${formatDateTimePt(new_starts_at_iso, user.timezone)}.`
      );
    } catch (err) {
      console.error('[conversationManager] Erro ao remarcar reunião:', err);
      await reply(user.phone_number, 'Tive um problema para remarcar no Google Calendar. Pode tentar de novo em instantes?');
    }
    return;
  }

  if (user.conversation_state === 'aguardando_confirmacao_lembrete' && pendingContext.draft_reminder) {
    const draft = pendingContext.draft_reminder;

    if (!input.confirmed) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Sem problemas, não criei o lembrete.');
      return;
    }

    const { rows } = await db.query(
      `INSERT INTO reminders (owner_phone_number, message, recurrence, time_of_day, day_of_week, day_of_month, next_fire_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        user.phone_number,
        draft.message,
        draft.recurrence,
        draft.time_of_day,
        draft.day_of_week ?? null,
        draft.day_of_month ?? null,
        draft.next_fire_at_iso,
      ]
    );
    await db.setConversationState(user.phone_number, null, {});
    await reply(
      user.phone_number,
      `Pronto! Vou te lembrar "${draft.message}" ${reminders.describeRecurrence(rows[0], user.timezone)}.`
    );
    return;
  }

  if (user.conversation_state === 'aguardando_confirmacao_cancelamento_lembrete' && pendingContext.reminder_to_cancel) {
    const reminderId = pendingContext.reminder_to_cancel.id;
    if (!input.confirmed) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Ok, mantive o lembrete.');
      return;
    }
    await db.query("UPDATE reminders SET status = 'cancelado', updated_at = now() WHERE id = $1 AND owner_phone_number = $2", [
      reminderId,
      user.phone_number,
    ]);
    await db.setConversationState(user.phone_number, null, {});
    await reply(user.phone_number, 'Lembrete cancelado.');
    return;
  }

  if (user.conversation_state === 'aguardando_confirmacao_adiamento_lembrete' && pendingContext.reminder_postpone) {
    const { id, new_next_fire_at_iso } = pendingContext.reminder_postpone;
    if (!input.confirmed) {
      await db.setConversationState(user.phone_number, null, {});
      await reply(user.phone_number, 'Ok, mantive o lembrete no horário original.');
      return;
    }
    await db.query('UPDATE reminders SET next_fire_at = $2, updated_at = now() WHERE id = $1 AND owner_phone_number = $3', [
      id,
      new_next_fire_at_iso,
      user.phone_number,
    ]);
    await db.setConversationState(user.phone_number, null, {});
    await reply(user.phone_number, `Pronto, próximo aviso em ${formatDateTimePt(new_next_fire_at_iso, user.timezone)}.`);
    return;
  }

  await reply(user.phone_number, 'Não havia nada pendente para confirmar.');
}

async function handleListMeetings(user, input) {
  const timezone = user.timezone || DEFAULT_TZ;
  const now = DateTime.now().setZone(timezone);
  let rangeEnd = null;
  if (input.range === 'today') rangeEnd = now.endOf('day');
  else if (input.range === 'tomorrow') rangeEnd = now.plus({ days: 1 }).endOf('day');
  else if (input.range === 'week') rangeEnd = now.endOf('week');

  const params = [user.phone_number, now.toISO()];
  let sql = `SELECT * FROM meetings WHERE owner_phone_number = $1 AND status = 'confirmada' AND starts_at >= $2`;
  if (rangeEnd) {
    params.push(rangeEnd.toISO());
    sql += ' AND starts_at <= $3';
  }
  sql += ' ORDER BY starts_at ASC LIMIT 20';

  const { rows } = await db.query(sql, params);

  if (rows.length === 0) {
    await reply(user.phone_number, 'Você não tem reuniões marcadas nesse período.');
    return;
  }

  const lines = rows.map((m) => `• ${formatDateTimePt(m.starts_at.toISOString(), timezone)} — ${m.title}`);
  await reply(user.phone_number, `Suas próximas reuniões:\n${lines.join('\n')}`);
}

async function handleCancelMeeting(user, input) {
  const { rows } = await db.query(
    `SELECT * FROM meetings
     WHERE owner_phone_number = $1 AND status = 'confirmada' AND starts_at >= now()
       AND (title ILIKE $2 OR participants_text ILIKE $2)
     ORDER BY starts_at ASC LIMIT 5`,
    [user.phone_number, `%${input.meeting_description}%`]
  );

  if (rows.length === 0) {
    await reply(user.phone_number, `Não encontrei nenhuma reunião futura parecida com "${input.meeting_description}".`);
    return;
  }

  if (rows.length > 1) {
    const lines = rows.map((m) => `• ${formatDateTimePt(m.starts_at.toISOString(), user.timezone)} — ${m.title}`);
    await reply(user.phone_number, `Encontrei mais de uma. Qual delas?\n${lines.join('\n')}`);
    return;
  }

  const meeting = rows[0];
  await db.setConversationState(user.phone_number, 'aguardando_confirmacao_cancelamento', {
    meeting_to_cancel: { id: meeting.id },
  });
  await reply(
    user.phone_number,
    `Confirma cancelar "${meeting.title}" de ${formatDateTimePt(meeting.starts_at.toISOString(), user.timezone)}? Responda "sim" ou "não".`
  );
}

async function handleRescheduleMeeting(user, input) {
  const { rows } = await db.query(
    `SELECT * FROM meetings
     WHERE owner_phone_number = $1 AND status = 'confirmada' AND starts_at >= now()
       AND (title ILIKE $2 OR participants_text ILIKE $2)
     ORDER BY starts_at ASC LIMIT 5`,
    [user.phone_number, `%${input.meeting_description}%`]
  );

  if (rows.length === 0) {
    await reply(user.phone_number, `Não encontrei nenhuma reunião futura parecida com "${input.meeting_description}".`);
    return;
  }
  if (rows.length > 1) {
    const lines = rows.map((m) => `• ${formatDateTimePt(m.starts_at.toISOString(), user.timezone)} — ${m.title}`);
    await reply(user.phone_number, `Encontrei mais de uma. Qual delas você quer adiar?\n${lines.join('\n')}`);
    return;
  }

  const meeting = rows[0];

  if (!input.new_starts_at_iso && !input.postpone_minutes) {
    await reply(user.phone_number, `Pra quando você quer remarcar "${meeting.title}"?`);
    return;
  }

  const originalStart = DateTime.fromJSDate(meeting.starts_at).setZone(user.timezone || DEFAULT_TZ);
  const durationMinutes = DateTime.fromJSDate(meeting.ends_at).diff(originalStart, 'minutes').minutes;

  const newStart = input.new_starts_at_iso
    ? DateTime.fromISO(input.new_starts_at_iso, { zone: user.timezone || DEFAULT_TZ })
    : originalStart.plus({ minutes: input.postpone_minutes });
  const newEnd = newStart.plus({ minutes: durationMinutes });

  await db.setConversationState(user.phone_number, 'aguardando_confirmacao_remarcacao', {
    meeting_reschedule: {
      id: meeting.id,
      new_starts_at_iso: newStart.toISO(),
      new_ends_at_iso: newEnd.toISO(),
    },
  });

  await reply(
    user.phone_number,
    `Confirma remarcar "${meeting.title}" para ${formatDateTimePt(newStart.toISO(), user.timezone)}? Responda "sim" ou "não".`
  );
}

async function handleCreateReminder(user, input, pendingContext) {
  const previous = pendingContext.draft_reminder || {};
  const draft = {
    message: input.message || previous.message || null,
    recurrence: input.recurrence || previous.recurrence || null,
    time_of_day: input.time_of_day || previous.time_of_day || null,
    day_of_week: input.day_of_week ?? previous.day_of_week ?? null,
    day_of_month: input.day_of_month ?? previous.day_of_month ?? null,
    starts_at_iso: input.starts_at_iso || previous.starts_at_iso || null,
  };

  const missing = [];
  if (!draft.message) missing.push('o que você quer que eu te lembre');
  if (!draft.recurrence) missing.push('se é único, diário, semanal ou mensal');
  if (draft.recurrence === 'once' && !draft.starts_at_iso) missing.push('a data e hora');
  if (draft.recurrence && draft.recurrence !== 'once' && !draft.time_of_day) missing.push('o horário');
  if (draft.recurrence === 'weekly' && (draft.day_of_week === null || draft.day_of_week === undefined)) missing.push('o dia da semana');
  if (draft.recurrence === 'monthly' && (draft.day_of_month === null || draft.day_of_month === undefined)) missing.push('o dia do mês');

  if (missing.length > 0) {
    await db.setConversationState(user.phone_number, 'aguardando_dados_lembrete', { draft_reminder: draft });
    await reply(user.phone_number, `Só preciso saber: ${missing.join(' e ')}.`);
    return;
  }

  if (draft.recurrence === 'once' && !draft.time_of_day) {
    // coluna time_of_day é obrigatória no banco; para lembretes únicos,
    // derivamos o horário a partir da data/hora completa informada.
    draft.time_of_day = DateTime.fromISO(draft.starts_at_iso, { zone: user.timezone || DEFAULT_TZ }).toFormat('HH:mm');
  }

  let nextFireAt;
  try {
    nextFireAt = reminders.computeInitialNextFireAt(draft, user.timezone || DEFAULT_TZ);
  } catch (err) {
    console.error('[conversationManager] Erro ao calcular próximo disparo do lembrete:', err);
    await reply(user.phone_number, 'Não consegui entender esse horário. Pode repetir de outro jeito?');
    return;
  }

  draft.next_fire_at_iso = nextFireAt.toISO();
  const fakeReminderForDescription = {
    recurrence: draft.recurrence,
    time_of_day: draft.time_of_day || `${nextFireAt.toFormat('HH:mm')}:00`,
    day_of_week: draft.day_of_week,
    day_of_month: draft.day_of_month,
    next_fire_at: nextFireAt.toJSDate(),
  };

  await db.setConversationState(user.phone_number, 'aguardando_confirmacao_lembrete', { draft_reminder: draft });
  await reply(
    user.phone_number,
    `Confirma o lembrete "${draft.message}", ${reminders.describeRecurrence(fakeReminderForDescription, user.timezone)}? Responda "sim" ou "não".`
  );
}

async function handleListReminders(user) {
  const { rows } = await db.query(
    `SELECT * FROM reminders WHERE owner_phone_number = $1 AND status = 'ativo' ORDER BY next_fire_at ASC LIMIT 30`,
    [user.phone_number]
  );

  if (rows.length === 0) {
    await reply(user.phone_number, 'Você não tem lembretes ativos.');
    return;
  }

  const lines = rows.map((r) => `• ${r.message} — ${reminders.describeRecurrence(r, user.timezone)}`);
  await reply(user.phone_number, `Seus lembretes:\n${lines.join('\n')}`);
}

async function handleCancelReminder(user, input) {
  const { rows } = await db.query(
    `SELECT * FROM reminders WHERE owner_phone_number = $1 AND status = 'ativo' AND message ILIKE $2 ORDER BY next_fire_at ASC LIMIT 5`,
    [user.phone_number, `%${input.reminder_description}%`]
  );

  if (rows.length === 0) {
    await reply(user.phone_number, `Não encontrei nenhum lembrete parecido com "${input.reminder_description}".`);
    return;
  }
  if (rows.length > 1) {
    const lines = rows.map((r) => `• ${r.message} — ${reminders.describeRecurrence(r, user.timezone)}`);
    await reply(user.phone_number, `Encontrei mais de um. Qual deles?\n${lines.join('\n')}`);
    return;
  }

  const reminder = rows[0];
  await db.setConversationState(user.phone_number, 'aguardando_confirmacao_cancelamento_lembrete', {
    reminder_to_cancel: { id: reminder.id },
  });
  await reply(
    user.phone_number,
    `Confirma cancelar o lembrete "${reminder.message}" (${reminders.describeRecurrence(reminder, user.timezone)})? Responda "sim" ou "não".`
  );
}

async function handlePostponeReminder(user, input) {
  const { rows } = await db.query(
    `SELECT * FROM reminders WHERE owner_phone_number = $1 AND status = 'ativo' AND message ILIKE $2 ORDER BY next_fire_at ASC LIMIT 5`,
    [user.phone_number, `%${input.reminder_description}%`]
  );

  if (rows.length === 0) {
    await reply(user.phone_number, `Não encontrei nenhum lembrete parecido com "${input.reminder_description}".`);
    return;
  }
  if (rows.length > 1) {
    const lines = rows.map((r) => `• ${r.message} — ${reminders.describeRecurrence(r, user.timezone)}`);
    await reply(user.phone_number, `Encontrei mais de um. Qual deles você quer adiar?\n${lines.join('\n')}`);
    return;
  }

  const reminder = rows[0];

  if (!input.new_datetime_iso && !input.postpone_minutes) {
    await reply(user.phone_number, `Pra quando você quer adiar o lembrete "${reminder.message}"?`);
    return;
  }

  const currentNextFire = DateTime.fromJSDate(reminder.next_fire_at).setZone(user.timezone || DEFAULT_TZ);
  const newNextFire = input.new_datetime_iso
    ? DateTime.fromISO(input.new_datetime_iso, { zone: user.timezone || DEFAULT_TZ })
    : currentNextFire.plus({ minutes: input.postpone_minutes });

  await db.setConversationState(user.phone_number, 'aguardando_confirmacao_adiamento_lembrete', {
    reminder_postpone: { id: reminder.id, new_next_fire_at_iso: newNextFire.toISO() },
  });

  await reply(
    user.phone_number,
    `Confirma adiar o lembrete "${reminder.message}" para ${formatDateTimePt(newNextFire.toISO(), user.timezone)}? Responda "sim" ou "não".`
  );
}

module.exports = { handleIncomingMessage };
