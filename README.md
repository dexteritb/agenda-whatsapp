# Assistente de Agendamento de Reuniões via WhatsApp

Assistente interna para você e sua equipe marcarem reuniões e receberem
lembretes pelo WhatsApp. Cada pessoa é identificada pelo próprio número
de WhatsApp (nunca se misturam reuniões, agenda ou estado de conversa
entre números diferentes) e cada um conecta seu **próprio** Google
Calendar.

## Como funciona

1. A pessoa manda uma mensagem pro número de WhatsApp conectado na Z-API.
2. Na primeira vez, a assistente pergunta o nome e manda um link para
   conectar o Google Calendar da pessoa (OAuth).
3. Depois disso, ela entende pedidos em linguagem natural. Existem dois
   tipos de coisa que ela administra:

   **Reuniões** (viram evento no Google Calendar da pessoa):
   - "marcar reunião quinta às 14h com o Dione"
   - "quais minhas reuniões essa semana"
   - "cancela a reunião de amanhã com o fornecedor"
   - "remarca a reunião com o Dione pra sexta 15h" / "adia 1 hora"

   **Lembretes avulsos** (avisos que a própria assistente manda, sem
   precisar virar evento de calendário; podem ser únicos ou repetir
   todo dia/semana/mês):
   - "me lembra de pagar o boleto toda segunda às 9h" (semanal)
   - "todo dia às 18h me avisa de fechar o caixa" (diário)
   - "lembrete todo dia 5 do mês às 10h de fazer o fechamento" (mensal)
   - "me lembra amanhã às 8h de ligar pro fornecedor" (único)
   - "quais meus lembretes" / "cancela o lembrete do boleto"
   - "adia o lembrete do boleto pra amanhã às 10h" / "adia 1 hora"

4. Antes de criar, cancelar ou adiar qualquer coisa, a assistente sempre
   pede confirmação ("sim"/"não").
5. Um agendador roda a cada minuto e:
   - manda um lembrete de reunião `REMINDER_MINUTES_BEFORE` minutos
     antes de cada reunião (padrão: 30);
   - dispara os lembretes avulsos no horário configurado e, se forem
     recorrentes, já recalcula e agenda a próxima ocorrência
     automaticamente (diária, semanal ou mensal — inclusive lidando
     com meses sem o dia escolhido, ex.: dia 31 em fevereiro cai no
     dia 28/29).

> Observação sobre "adiar" um lembrete recorrente: o adiamento muda
> apenas o próximo disparo. Como a recorrência seguinte é calculada a
> partir desse novo horário, adiar um lembrete semanal para outro dia
> da semana também desloca as repetições futuras para esse novo dia —
> é um ajuste simples, sem um conceito separado de "pular uma vez e
> voltar ao padrão".

## Pré-requisitos

- Node.js 18+
- PostgreSQL (pode ser local ou um serviço gerenciado)
- Uma instância Z-API já conectada ao número de WhatsApp (o mesmo tipo
  de configuração que você já usa — instance ID e token do painel
  https://app.z-api.io)
- Um projeto no Google Cloud Console com a **Google Calendar API**
  ativada e uma credencial OAuth 2.0 do tipo "Aplicativo Web"
- Uma chave de API da Anthropic (console.anthropic.com) — usada para
  interpretar as mensagens em linguagem natural

## Passo a passo

### 1. Instalar dependências

```bash
npm install
```

### 2. Configurar variáveis de ambiente

```bash
cp .env.example .env
```

Preencha o `.env`:

- `DATABASE_URL`: string de conexão do PostgreSQL
- `ZAPI_INSTANCE_ID`, `ZAPI_TOKEN`, `ZAPI_CLIENT_TOKEN`: do painel da
  sua instância Z-API
- `ZAPI_WEBHOOK_SECRET`: invente uma string aleatória; ela protege o
  endpoint do webhook contra chamadas de terceiros
- `ANTHROPIC_API_KEY`: sua chave da API da Anthropic
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: da credencial OAuth do
  Google Cloud Console
- `GOOGLE_REDIRECT_URI`: precisa ser **exatamente igual** à configurada
  no Google Cloud Console, ex.:
  `https://seu-dominio.com/oauth/google/callback`
- `PUBLIC_BASE_URL`: a URL pública onde este servidor vai ficar

### 3. Criar as tabelas no banco

```bash
npm run migrate
```

Esse comando é seguro de rodar de novo (usa `CREATE TABLE IF NOT EXISTS`),
então se você já tinha essa assistente rodando antes e só atualizou o
código (para ganhar a funcionalidade de lembretes avulsos, por exemplo),
basta rodar `npm run migrate` de novo para criar só a tabela nova.

### 4. Configurar o Google Cloud Console

1. Crie um projeto (ou use um existente) em
   https://console.cloud.google.com
2. Ative a **Google Calendar API** em "APIs e Serviços" > "Biblioteca"
3. Em "APIs e Serviços" > "Tela de consentimento OAuth", configure como
   "Interno" (se usar Google Workspace) ou "Externo" + adicione os
   e-mails da sua equipe como usuários de teste (enquanto o app não for
   verificado pelo Google, só esses e-mails conseguem autorizar)
4. Em "Credenciais", crie uma credencial OAuth 2.0 do tipo
   "Aplicativo da Web", com URI de redirecionamento autorizado igual à
   `GOOGLE_REDIRECT_URI` do seu `.env`

### 5. Configurar o webhook na Z-API

No painel da Z-API, em "Webhooks" > "Ao receber", configure a URL:

```
https://seu-dominio.com/webhook/zapi?secret=SEU_ZAPI_WEBHOOK_SECRET
```

### 6. Subir o servidor

```bash
npm start
```

Esse servidor precisa ficar acessível publicamente (com HTTPS) para a
Z-API conseguir chamar o webhook e para o Google conseguir redirecionar
o OAuth — por exemplo atrás de um domínio com Nginx + certificado, ou
num serviço como Render/Railway/uma VPS sua.

## Estrutura do projeto

```
src/
  server.js            -> sobe o Express e o agendador de lembretes
  conversationManager.js -> a lógica de conversa, por número de WhatsApp
  nlu.js               -> interpretação das mensagens via Claude (tool use)
  zapi.js              -> envio/recebimento de mensagens na Z-API
  googleCalendar.js    -> OAuth individual + criação/remoção/remarcação de eventos
  reminders.js         -> cálculo de próxima ocorrência (diário/semanal/mensal) e textos de recorrência
  scheduler.js         -> cron que dispara lembretes de reunião e lembretes avulsos
  db/
    schema.sql         -> tabelas (users, meetings, reminders, message_log)
    index.js           -> helpers de acesso ao banco
    migrate.js         -> aplica o schema.sql
  routes/
    webhook.js          -> POST /webhook/zapi
    oauth.js            -> GET  /oauth/google/callback
```

## Próximos passos possíveis

- Permitir marcar reunião "com" outro usuário já cadastrado e criar o
  evento também na agenda dele (hoje o campo "participantes" é só
  texto livre).
- Editar reunião já marcada (hoje só dá para cancelar e marcar de novo).
- Confirmar cadastro de administradores (`ADMIN_PHONE_NUMBERS` no
  `.env`) com um comando tipo "listar todos os usuários".
