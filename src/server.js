require('dotenv').config();
const express = require('express');

const webhookRouter = require('./routes/webhook');
const oauthRouter = require('./routes/oauth');
const scheduler = require('./scheduler');

const app = express();
app.use(express.json());

app.get('/', (req, res) => res.send('Assistente de agenda WhatsApp no ar.'));
app.use('/webhook', webhookRouter);
app.use('/oauth', oauthRouter);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor rodando na porta ${PORT}`);
  scheduler.start();
});
