# Clínica Dentista — agendamento Google Agenda + WhatsApp

Este pacote substitui os horários fictícios do HTML por disponibilidade consultada no Google Calendar e cria a consulta no calendário antes de exibir sucesso. A confirmação é enviada pela WhatsApp Business Platform (Cloud API) usando um modelo aprovado pela Meta.

## O que está implementado no código

- `index.html`: formulário atualizado para carregar horários reais, exigir consentimento e enviar a reserva ao backend.
- `functions/index.js`: duas funções HTTP (`availability` e `bookAppointment`).
- Google Calendar: consulta de ocupação com FreeBusy e criação do evento.
- Firestore: trava transacional por horário para impedir duas reservas do site no mesmo slot.
- WhatsApp Cloud API: envia template transacional ao número informado pelo paciente.
- Nenhum painel administrativo foi criado.
- O site não guarda dados pessoais no navegador. Nome e telefone são incluídos no evento do Google Calendar; o Firestore guarda somente a trava do horário e metadados técnicos.

**Importante:** o pacote contém a integração preparada, mas ela não estará ativa até configurar os serviços e credenciais abaixo, publicar as Cloud Functions e substituir `API_BASE` no HTML pela URL real. Não publique credenciais no HTML ou no GitHub.

## Arquitetura

GitHub Pages (HTML) → Firebase Cloud Functions → Google Calendar API + Firestore + WhatsApp Cloud API.

O backend é obrigatório porque tokens do Google e da Meta não podem ficar expostos no JavaScript público do site.

## 1. Configurar Firebase

1. Crie um projeto no Firebase Console e habilite o Firestore em modo Native.
2. Associe uma conta de faturamento ao projeto conforme exigido pelo Firebase para implantar Cloud Functions.
3. Instale Node.js 22 e Firebase CLI (`npm install -g firebase-tools`).
4. Na pasta deste projeto, execute `firebase login` e `firebase use --add` para selecionar o projeto.
5. Entre em `functions/` e execute `npm install`.
6. Copie `functions/.env.example` para `functions/.env.<PROJECT_ID>` e ajuste os valores não secretos:
   - `GOOGLE_CALENDAR_ID=primary` (ou o ID do calendário da clínica)
   - `TIME_ZONE=America/Sao_Paulo`
   - `CLINIC_NAME=Clínica Dentista`
   - `APPOINTMENT_DURATION_MINUTES=60`
   - `OPEN_HOUR=8`, `WEEKDAY_CLOSE=18`, `SATURDAY_CLOSE=12`
   - `ALLOWED_ORIGINS` com o domínio exato do GitHub Pages e/ou domínio próprio, separados por vírgula.

Os horários acima mantêm provisoriamente a grade que já existia no HTML (segunda a sexta, 08h–18h, com intervalo de 12h–13h; sábado, 08h–12h; domingo fechado; consultas de 60 minutos). **Confirme esses horários, a duração e os intervalos com a clínica antes de colocar o site em produção.**

## 2. Configurar Google Agenda

1. No Google Cloud Console, selecione o mesmo projeto Firebase e habilite **Google Calendar API**.
2. Configure a tela de consentimento OAuth e crie um OAuth Client com o URI de redirecionamento `http://localhost:43821/oauth2callback`.
3. Use a conta Google que é proprietária do calendário da clínica.
4. Na pasta `functions/`, instale as dependências (`npm install`). Execute o script de autorização:

   ```bash
   GOOGLE_CLIENT_ID="SEU_CLIENT_ID" GOOGLE_CLIENT_SECRET="SEU_CLIENT_SECRET" node get-google-refresh-token.js
   ```

5. Abra o endereço mostrado no terminal, entre com a conta da clínica e autorize acesso à agenda. O terminal exibirá o `GOOGLE_REFRESH_TOKEN`.
6. Guarde o token. Não o envie por mensagem nem o coloque no repositório.
7. Se o app OAuth externo ficar em modo **Testing**, o Google pode expirar o refresh token após 7 dias. Para operação contínua, publique/configure o consentimento adequadamente e conclua a verificação que o Google exigir, ou faça a implantação com a conta Google/Workspace administradora da clínica.

Configure os segredos no Firebase:

```bash
firebase functions:secrets:set GOOGLE_CLIENT_ID
firebase functions:secrets:set GOOGLE_CLIENT_SECRET
firebase functions:secrets:set GOOGLE_REFRESH_TOKEN
```

O CLI solicitará cada valor sem precisar gravá-lo no HTML.

## 3. Configurar WhatsApp Business Platform

A confirmação automática requer a **WhatsApp Cloud API** da Meta. O link `wa.me` sozinho não consegue enviar uma mensagem automática em nome da clínica.

1. No Meta for Developers, crie/seleciona um app Business e adicione o produto WhatsApp.
2. Configure o número de telefone da clínica e obtenha o **Phone Number ID**.
3. Gere um token de acesso adequado para produção (token de System User com as permissões necessárias, incluindo `whatsapp_business_messaging`).
4. No WhatsApp Manager, crie e envie para aprovação um modelo de mensagem da categoria Utility com nome `appointment_confirmation`, idioma `pt_BR` e cinco variáveis no corpo, nesta ordem:

   ```text
   Olá, {{1}}! Sua consulta na {{5}} foi confirmada.
   Tratamento: {{2}}
   Data: {{3}}
   Horário: {{4}}
   Se precisar alterar sua consulta, entre em contato com a clínica.
   ```

5. Depois que o modelo estiver aprovado, configure os segredos:

   ```bash
   firebase functions:secrets:set WHATSAPP_TOKEN
   firebase functions:secrets:set WHATSAPP_PHONE_NUMBER_ID
   ```

A pessoa deve autorizar o uso do telefone para receber a confirmação. O formulário já inclui uma caixa de consentimento. O envio depende da aprovação do modelo e da configuração válida da conta Meta. A função informa quando o evento foi criado mas a mensagem falhou, sem fingir que o WhatsApp foi enviado.

## 4. Publicar backend

Na raiz do pacote:

```bash
firebase deploy --only functions,firestore:rules
```

As funções serão publicadas em URLs parecidas com:

```text
https://southamerica-east1-PROJECT_ID.cloudfunctions.net/availability
https://southamerica-east1-PROJECT_ID.cloudfunctions.net/bookAppointment
```

Copie apenas a base (sem o nome da função) e substitua no `index.html`:

```js
const API_BASE = 'https://southamerica-east1-PROJECT_ID.cloudfunctions.net';
```

Inclua o domínio final do site em `ALLOWED_ORIGINS` e faça novo deploy após qualquer alteração de configuração.

## 5. Publicar o site

Publique `index.html` no GitHub Pages (ou no domínio da clínica). O HTML não contém tokens secretos. O endereço do backend precisa estar configurado antes de anunciar o agendamento online.

## 6. Testes obrigatórios antes de produção

- Um horário ocupado manualmente no Google Agenda não deve aparecer no site.
- Reservar um horário pelo site deve criar um evento no Google Agenda.
- Tentar reservar o mesmo horário em duas sessões deve permitir somente uma reserva.
- A mensagem de confirmação deve chegar ao WhatsApp de teste e conter tratamento, data e horário corretos.
- Se o WhatsApp falhar, o site deve informar que a reserva está no calendário, mas que a mensagem não foi enviada.
- Testar horários de sábado, domingo, feriados e horário de verão (o fuso IANA é `America/Sao_Paulo`).
- Confirmar com a clínica duração, expediente, feriados, intervalos e política de cancelamento/remarcação.

## Segurança e privacidade

- Nunca coloque `GOOGLE_REFRESH_TOKEN`, `WHATSAPP_TOKEN`, client secret ou chaves privadas no HTML, no GitHub ou em mensagens.
- Restrinja `ALLOWED_ORIGINS` aos domínios reais do site.
- Habilite App Check/limites contra abuso antes de divulgar publicamente.
- Configure TTL no Firestore para o campo `expireAt` da coleção `slotLocks`, para remover travas antigas após o prazo de retenção.
- A clínica deve revisar sua política de privacidade, base legal, retenção e acesso aos dados pessoais antes de receber pacientes reais.
