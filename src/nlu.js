const Anthropic = require('@anthropic-ai/sdk');
const { DateTime } = require('luxon');

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5';

// Cada "tool" abaixo é uma ação que a assistente sabe executar.
// O Claude escolhe uma delas (ou nenhuma, se só for conversa) a partir
// da mensagem do usuário e do contexto da conversa.
const TOOLS = [
  {
    name: 'create_meeting',
    description:
      'Agendar uma nova reunião/compromisso na agenda do usuário. Use quando o usuário pedir para marcar, agendar ou criar uma reunião, mesmo que falte algum dado (nesse caso deixe o campo vazio/null).',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Título curto da reunião, ex.: "Reunião com Dione"' },
        participants_text: { type: 'string', description: 'Com quem é a reunião, em texto livre, se mencionado' },
        starts_at_iso: {
          type: 'string',
          description: 'Data/hora de início em ISO 8601 com timezone, ex.: 2026-12-31T14:00:00-03:00. Null se não foi possível determinar.',
        },
        duration_minutes: {
          type: 'integer',
          description: 'Duração em minutos. Se não informado, assuma 60.',
        },
        missing_info: {
          type: 'array',
          items: { type: 'string' },
          description: 'Lista do que ainda falta para confirmar (ex.: ["data", "horário"]). Vazio se já tem tudo.',
        },
      },
      required: ['missing_info'],
    },
  },
  {
    name: 'confirm_pending',
    description:
      'Use quando o usuário está confirmando (ex.: "sim", "confirma", "pode marcar") ou cancelando (ex.: "não", "cancela isso", "deixa pra lá") uma ação que a assistente propôs anteriormente e está aguardando resposta.',
    input_schema: {
      type: 'object',
      properties: {
        confirmed: { type: 'boolean' },
      },
      required: ['confirmed'],
    },
  },
  {
    name: 'list_meetings',
    description: 'Use quando o usuário pedir para ver, listar ou consultar as próximas reuniões/compromissos marcados.',
    input_schema: {
      type: 'object',
      properties: {
        range: {
          type: 'string',
          enum: ['today', 'tomorrow', 'week', 'all_upcoming'],
          description: 'Período desejado. Padrão: all_upcoming.',
        },
      },
      required: [],
    },
  },
  {
    name: 'cancel_meeting',
    description: 'Use quando o usuário pedir para cancelar/desmarcar uma reunião específica já existente, identificando-a por descrição (ex.: "cancela a reunião de quinta com o Dione").',
    input_schema: {
      type: 'object',
      properties: {
        meeting_description: { type: 'string' },
      },
      required: ['meeting_description'],
    },
  },
  {
    name: 'reschedule_meeting',
    description:
      'Adiar/remarcar uma reunião já existente para outro horário. Use para pedidos como "adia a reunião de amanhã", "remarca a reunião com o Dione pra sexta 15h", "joga pra mais tarde".',
    input_schema: {
      type: 'object',
      properties: {
        meeting_description: { type: 'string', description: 'Descrição que identifica a reunião existente' },
        new_starts_at_iso: {
          type: 'string',
          description: 'Novo horário completo em ISO 8601 com timezone, se o usuário disse uma data/hora nova (ex.: "remarca pra sexta 15h"). Null se o pedido for relativo (ex.: "adia 1 hora").',
        },
        postpone_minutes: {
          type: 'integer',
          description: 'Quantos minutos adiar a partir do horário atual da reunião, quando o pedido for relativo (ex.: "adia 30 minutos" = 30, "adia 1 hora" = 60, "adia 1 dia" = 1440). Null se new_starts_at_iso já foi preenchido.',
        },
        missing_info: {
          type: 'array',
          items: { type: 'string' },
          description: 'O que falta saber para adiar (ex.: ["para quando"]). Vazio se já tem o suficiente.',
        },
      },
      required: ['meeting_description', 'missing_info'],
    },
  },
  {
    name: 'create_reminder',
    description:
      'Criar um lembrete avulso que a assistente manda automaticamente no horário certo, sem ser uma reunião com outra pessoa nem evento de calendário. Use para pedidos como "me lembra de pagar o boleto toda segunda às 9h", "todo dia às 18h me avisa de fechar o caixa", "lembrete no dia 5 de cada mês às 10h", "me lembra amanhã às 8h de ligar pro fornecedor".',
    input_schema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'O texto que a assistente deve mandar quando o lembrete disparar' },
        recurrence: {
          type: 'string',
          enum: ['once', 'daily', 'weekly', 'monthly'],
          description: '"once" para um lembrete único numa data específica; "daily" todo dia; "weekly" toda semana no mesmo dia da semana; "monthly" todo mês no mesmo dia do mês.',
        },
        time_of_day: { type: 'string', description: 'Horário do disparo no formato HH:mm (24h), ex.: "09:00"' },
        day_of_week: {
          type: 'integer',
          description: 'Obrigatório se recurrence="weekly". 0=domingo, 1=segunda, 2=terça, 3=quarta, 4=quinta, 5=sexta, 6=sábado.',
        },
        day_of_month: {
          type: 'integer',
          description: 'Obrigatório se recurrence="monthly". Dia do mês, de 1 a 31.',
        },
        starts_at_iso: {
          type: 'string',
          description: 'Obrigatório se recurrence="once": data/hora completa em ISO 8601 com timezone.',
        },
        missing_info: {
          type: 'array',
          items: { type: 'string' },
          description: 'O que ainda falta para criar o lembrete (ex.: ["horário"]). Vazio se já tem tudo.',
        },
      },
      required: ['missing_info'],
    },
  },
  {
    name: 'list_reminders',
    description: 'Use quando o usuário pedir para ver, listar ou consultar os lembretes ativos (diferente de reuniões).',
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'cancel_reminder',
    description: 'Use quando o usuário pedir para cancelar/apagar um lembrete recorrente ou único já criado, identificando-o por descrição (ex.: "cancela o lembrete do boleto").',
    input_schema: {
      type: 'object',
      properties: {
        reminder_description: { type: 'string' },
      },
      required: ['reminder_description'],
    },
  },
  {
    name: 'postpone_reminder',
    description:
      'Adiar o próximo disparo de um lembrete já existente, sem cancelar a recorrência dele. Use para pedidos como "adia esse lembrete", "me lembra de novo daqui 1 hora", "adia o lembrete do boleto pra amanhã às 10h".',
    input_schema: {
      type: 'object',
      properties: {
        reminder_description: { type: 'string', description: 'Descrição que identifica o lembrete existente' },
        new_datetime_iso: {
          type: 'string',
          description: 'Novo horário completo em ISO 8601 com timezone, se o usuário disse uma data/hora nova. Null se o pedido for relativo.',
        },
        postpone_minutes: {
          type: 'integer',
          description: 'Quantos minutos adiar a partir do próximo disparo atual, quando o pedido for relativo (ex.: "daqui 1 hora" = 60).',
        },
        missing_info: {
          type: 'array',
          items: { type: 'string' },
          description: 'O que falta saber para adiar (ex.: ["para quando"]). Vazio se já tem o suficiente.',
        },
      },
      required: ['reminder_description', 'missing_info'],
    },
  },
];

/**
 * Interpreta a mensagem do usuário no contexto da conversa.
 * Retorna { type: 'tool', name, input } quando a IA identificou uma ação,
 * ou { type: 'text', text } quando é melhor responder em texto livre
 * (saudação, dúvida, algo fora do escopo de agenda).
 */
async function interpret({ message, recentMessages, pendingContext, userTimezone, userName }) {
  const now = DateTime.now().setZone(userTimezone || 'America/Sao_Paulo');

  const historyText = (recentMessages || [])
    .map((m) => `${m.direction === 'in' ? 'Usuário' : 'Assistente'}: ${m.body}`)
    .join('\n');

  const systemPrompt = [
    'Você é uma assistente de agendamento de reuniões e lembretes que conversa por WhatsApp em português do Brasil.',
    `Data e hora atuais: ${now.toFormat("cccc, dd/MM/yyyy HH:mm")} (fuso ${userTimezone || 'America/Sao_Paulo'}).`,
    userName ? `O nome do usuário é ${userName}.` : null,
    'Distinga dois tipos de coisa: "reunião" (compromisso com outra pessoa, vira evento no Google Calendar) e "lembrete" (um aviso avulso que a assistente manda sozinha, podendo repetir todo dia/semana/mês, sem ser compromisso com alguém).',
    'Use as ferramentas disponíveis sempre que a mensagem corresponder a uma ação de agenda ou lembrete (marcar, confirmar, cancelar, listar, adiar).',
    'Se a mensagem for só uma saudação, dúvida ou não tiver relação com agenda, responda normalmente em texto, sem usar ferramentas.',
    'Ao interpretar datas relativas ("quinta", "amanhã", "semana que vem"), calcule a data real com base na data atual informada acima.',
    pendingContext && Object.keys(pendingContext).length > 0
      ? `Contexto pendente da conversa (uma ação proposta anteriormente aguardando confirmação ou mais dados): ${JSON.stringify(pendingContext)}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  const userContent = historyText
    ? `Histórico recente da conversa:\n${historyText}\n\nMensagem atual do usuário: ${message}`
    : `Mensagem atual do usuário: ${message}`;

  const response = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 1024,
    system: systemPrompt,
    tools: TOOLS,
    messages: [{ role: 'user', content: userContent }],
  });

  const toolUse = response.content.find((block) => block.type === 'tool_use');
  if (toolUse) {
    return { type: 'tool', name: toolUse.name, input: toolUse.input };
  }

  const textBlock = response.content.find((block) => block.type === 'text');
  return { type: 'text', text: textBlock ? textBlock.text : 'Não entendi, pode repetir?' };
}

module.exports = { interpret };
