const http = require('http');
const { google } = require('googleapis');
const readline = require('readline');

const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error('Defina GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no terminal antes de executar.');
  process.exit(1);
}
const redirectUri = 'http://localhost:43821/oauth2callback';
const oauth2 = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
const scopes = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy'];
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, redirectUri);
    if (url.pathname !== '/oauth2callback') { res.end('Aguardando autorização do Google.'); return; }
    const code = url.searchParams.get('code');
    if (!code) { res.end('Código de autorização não recebido.'); server.close(); return; }
    const { tokens } = await oauth2.getToken(code);
    res.end('Autorização concluída. Volte ao terminal.');
    console.log('\nGOOGLE_REFRESH_TOKEN=');
    console.log(tokens.refresh_token || 'O Google não retornou refresh_token. Revogue o acesso do app e tente novamente com consentimento.');
    console.log('\nGuarde esse token como Secret do Firebase. Não o coloque no HTML nem no GitHub.');
    server.close();
  } catch (e) { console.error(e); res.end('Falha na autorização.'); server.close(); }
});
server.listen(43821, '127.0.0.1', () => {
  const url = oauth2.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: scopes });
  console.log('Abra este endereço no navegador e autorize a conta Google da clínica:\n\n' + url + '\n');
  console.log('Aguardando retorno em http://localhost:43821/oauth2callback ...');
});
