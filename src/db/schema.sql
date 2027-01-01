-- Cada usuário é identificado pelo próprio número de WhatsApp.
-- Isso é o que garante que a assistente separa os dados de cada pessoa:
-- toda consulta a reuniões, estado de conversa e credenciais do Google
-- é sempre filtrada por phone_number.

CREATE TABLE IF NOT EXISTS users (
    phone_number        TEXT PRIMARY KEY,        -- formato Z-API: 5593991446311 (DDI+DDD+numero, sem + nem espaços)
    display_name         TEXT,
    is_admin             BOOLEAN NOT NULL DEFAULT FALSE,
    timezone             TEXT NOT NULL DEFAULT 'America/Sao_Paulo',

    -- credenciais OAuth do Google Calendar, uma por usuário
    google_refresh_token TEXT,
    google_access_token  TEXT,
    google_token_expiry  TIMESTAMPTZ,
    google_calendar_id   TEXT DEFAULT 'primary',
    google_email         TEXT,

    -- estado da conversa atual (máquina de estados simples)
    -- ex.: null (ocioso), 'aguardando_confirmacao', 'aguardando_nome_onboarding'
    conversation_state    TEXT,
    conversation_context  JSONB NOT NULL DEFAULT '{}'::jsonb,

    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meetings (
    id                   BIGSERIAL PRIMARY KEY,
    owner_phone_number   TEXT NOT NULL REFERENCES users(phone_number) ON DELETE CASCADE,

    title                TEXT NOT NULL,
    description          TEXT,
    starts_at            TIMESTAMPTZ NOT NULL,
    ends_at              TIMESTAMPTZ NOT NULL,

    -- texto livre com quem é a reunião (nome informado no WhatsApp; não é necessariamente outro usuário cadastrado)
    participants_text    TEXT,

    google_event_id      TEXT,
    status               TEXT NOT NULL DEFAULT 'confirmada', -- confirmada | cancelada
    reminder_sent_at     TIMESTAMPTZ,

    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_meetings_owner ON meetings(owner_phone_number);
CREATE INDEX IF NOT EXISTS idx_meetings_starts_at ON meetings(starts_at);
CREATE INDEX IF NOT EXISTS idx_meetings_reminder_pending
    ON meetings(starts_at)
    WHERE status = 'confirmada' AND reminder_sent_at IS NULL;

-- Lembretes avulsos (não ligados a uma reunião/evento de calendário).
-- Podem ser únicos ou recorrentes (diário, semanal, mensal).
CREATE TABLE IF NOT EXISTS reminders (
    id                   BIGSERIAL PRIMARY KEY,
    owner_phone_number   TEXT NOT NULL REFERENCES users(phone_number) ON DELETE CASCADE,

    message              TEXT NOT NULL,
    recurrence           TEXT NOT NULL CHECK (recurrence IN ('once', 'daily', 'weekly', 'monthly')),
    time_of_day          TIME NOT NULL,       -- horário do disparo, no fuso do usuário

    day_of_week          SMALLINT,            -- 0=domingo .. 6=sábado; só para recurrence = 'weekly'
    day_of_month         SMALLINT,            -- 1..31; só para recurrence = 'monthly' (estoura pro último dia do mês quando o mês não tem esse dia)

    next_fire_at         TIMESTAMPTZ NOT NULL, -- próximo disparo já calculado, em UTC
    status               TEXT NOT NULL DEFAULT 'ativo', -- ativo | cancelado

    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reminders_due
    ON reminders(next_fire_at)
    WHERE status = 'ativo';

-- histórico bruto das mensagens, útil para depuração e para dar contexto à IA
-- em conversas de múltiplas mensagens (ex.: "marcar reunião quinta 14h" -> "com o Dione" -> "confirma")
CREATE TABLE IF NOT EXISTS message_log (
    id            BIGSERIAL PRIMARY KEY,
    phone_number  TEXT NOT NULL,
    direction     TEXT NOT NULL, -- 'in' | 'out'
    body          TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_message_log_phone ON message_log(phone_number, created_at DESC);
