const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { google } = require('googleapis');
const { DateTime } = require('luxon');
const cors = require('cors');

initializeApp();
const db = getFirestore();

const GOOGLE_CLIENT_ID = defineSecret('GOOGLE_CLIENT_ID');
const GOOGLE_CLIENT_SECRET = defineSecret('GOOGLE_CLIENT_SECRET');
const GOOGLE_REFRESH_TOKEN = defineSecret('GOOGLE_REFRESH_TOKEN');
const WHATSAPP_TOKEN = defineSecret('WHATSAPP_TOKEN');
const WHATSAPP_PHONE_NUMBER_ID = defineSecret('WHATSAPP_PHONE_NUMBER_ID');

const REGION = process.env.FUNCTION_REGION || 'southamerica-east1';
const TIME_ZONE = process.env.TIME_ZONE || 'America/Sao_Paulo';
const CALENDAR_ID = process.env.GOOGLE_CALENDAR_ID || 'primary';
const CLINIC_NAME = process.env.CLINIC_NAME || 'Clínica Dentista';
const DURATION_MINUTES = Number(process.env.APPOINTMENT_DURATION_MINUTES || 60);
const OPEN_HOUR = Number(process.env.OPEN_HOUR || 8);
const WEEKDAY_CLOSE = Number(process.env.WEEKDAY_CLOSE || 18);
const SATURDAY_CLOSE = Number(process.env.SATURDAY_CLOSE || 12);
const META_API_VERSION = process.env.META_API_VERSION || 'v23.0';
const WA_TEMPLATE = process.env.WHATSAPP_TEMPLATE_NAME || 'appointment_confirmation';
const WA_TEMPLATE_LANG = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'pt_BR';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);

const corsHandler = cors({
  origin(origin, callback) {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
    return callback(new Error('Origem não autorizada. Configure ALLOWED_ORIGINS.'));
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
});

function send(res, status, payload) {
  res.status(status).set('Cache-Control', 'no-store').json(payload);
}

function getCalendarClient() {
  const auth = new google.auth.OAuth2(GOOGLE_CLIENT_ID.value(), GOOGLE_CLIENT_SECRET.value());
  auth.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN.value() });
  return google.calendar({ version: 'v3', auth });
}

function dateTime(date, time) {
  const [hour, minute] = time.split(':').map(Number);
  return DateTime.fromISO(date, { zone: TIME_ZONE }).set({ hour, minute, second: 0, millisecond: 0 });
}

function hoursFor(date) {
  const weekday = date.weekday; // 1=segunda ... 7=domingo
  if (weekday === 7) return [];
  const close = weekday === 6 ? SATURDAY_CLOSE : WEEKDAY_CLOSE;
  const slots = [];
  for (let hour = OPEN_HOUR; hour + DURATION_MINUTES / 60 <= close; hour += 1) {
    if (hour === 12) continue; // mantém o intervalo de almoço já previsto no formulário original
    slots.push(`${String(hour).padStart(2, '0')}:00`);
  }
  return slots;
}

function isOverlapping(start, end, busyItems) {
  return busyItems.some(item => {
    const busyStart = DateTime.fromISO(item.start, { setZone: true });
    const busyEnd = DateTime.fromISO(item.end, { setZone: true });
    return start < busyEnd && end > busyStart;
  });
}

async function getBusy(calendar, from, to) {
  const result = await calendar.freebusy.query({
    requestBody: {
      timeMin: from.toISO(),
      timeMax: to.toISO(),
      timeZone: TIME_ZONE,
      items: [{ id: CALENDAR_ID }],
    },
  });
  const calendars = result.data.calendars || {};
  const item = calendars[CALENDAR_ID] || Object.values(calendars)[0] || {};
  return item.busy || [];
}

function normalizePhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (!digits.startsWith('55')) digits = `55${digits}`;
  return digits;
}

function validPhone(value) {
  const digits = normalizePhone(value);
  return digits.length >= 12 && digits.length <= 13;
}

async function sendWhatsAppConfirmation({ name, phone, service, date, time }) {
  const token = WHATSAPP_TOKEN.value();
  const phoneNumberId = WHATSAPP_PHONE_NUMBER_ID.value();
  if (!token || !phoneNumberId) return { sent: false, reason: 'WhatsApp Cloud API não configurada.' };

  const dateLabel = dateTime(date, time).setLocale('pt-BR').toFormat("dd/LL/yyyy");
  const response = await fetch(`https://graph.facebook.com/${META_API_VERSION}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: normalizePhone(phone),
      type: 'template',
      template: {
        name: WA_TEMPLATE,
        language: { code: WA_TEMPLATE_LANG },
        components: [{
          type: 'body',
          parameters: [
            { type: 'text', text: name },
            { type: 'text', text: service },
            { type: 'text', text: dateLabel },
            { type: 'text', text: time },
            { type: 'text', text: CLINIC_NAME },
          ],
        }],
      },
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || 'Falha ao enviar confirmação pelo WhatsApp.');
  return { sent: true, messageId: body.messages?.[0]?.id || null };
}

exports.availability = onRequest({ region: REGION, secrets: [GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN] }, (req, res) => {
  corsHandler(req, res, async () => {
    if (req.method !== 'GET') return send(res, 405, { error: 'Método não permitido.' });
    try {
      const days = Math.min(Math.max(Number(req.query.days || 12), 1), 21);
      const from = DateTime.now().setZone(TIME_ZONE).startOf('day');
      const to = from.plus({ days });
      const calendar = getCalendarClient();
      const busy = await getBusy(calendar, from, to);
      const output = [];
      for (let offset = 1; offset <= days; offset++) {
        const day = from.plus({ days: offset });
        const slots = hoursFor(day);
        if (!slots.length) continue;
        const refs = slots.map(time => db.collection('slotLocks').doc(`${day.toISODate()}_${time.replace(':', '')}`));
        const lockDocs = await db.getAll(...refs);
        const available = slots.filter((time, index) => {
          const start = dateTime(day.toISODate(), time);
          const end = start.plus({ minutes: DURATION_MINUTES });
          return start > DateTime.now().setZone(TIME_ZONE) && !lockDocs[index].exists && !isOverlapping(start, end, busy);
        });
        if (available.length) output.push({ date: day.toISODate(), label: day.setLocale('pt-BR').toFormat('ccc, dd/LL'), slots: available });
      }
      return send(res, 200, { timeZone: TIME_ZONE, durationMinutes: DURATION_MINUTES, days: output });
    } catch (error) {
      console.error('availability error', error);
      return send(res, 503, { error: 'Não foi possível consultar a agenda agora. Tente novamente em instantes.' });
    }
  });
});

exports.bookAppointment = onRequest({ region: REGION, secrets: [GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID] }, (req, res) => {
  corsHandler(req, res, async () => {
    if (req.method !== 'POST') return send(res, 405, { error: 'Método não permitido.' });
    let lockRef;
    let eventCreated = false;
    try {
      const { name, phone, service, date, time, consent } = req.body || {};
      if (consent !== true) return send(res, 400, { error: 'É necessário autorizar o uso dos dados para realizar o agendamento.' });
      if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 90) return send(res, 400, { error: 'Informe seu nome corretamente.' });
      if (!validPhone(phone)) return send(res, 400, { error: 'Informe um WhatsApp válido com DDD.' });
      if (typeof service !== 'string' || service.trim().length < 2 || service.length > 100) return send(res, 400, { error: 'Selecione um tratamento válido.' });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:00$/.test(time || '')) return send(res, 400, { error: 'Selecione uma data e um horário válidos.' });

      const start = dateTime(date, time);
      const end = start.plus({ minutes: DURATION_MINUTES });
      const today = DateTime.now().setZone(TIME_ZONE);
      if (!start.isValid || start <= today || !hoursFor(start).includes(time)) return send(res, 400, { error: 'Esse horário não está disponível para agendamento.' });

      const lockId = `${date}_${time.replace(':', '')}`;
      lockRef = db.collection('slotLocks').doc(lockId);
      await db.runTransaction(async tx => {
        const current = await tx.get(lockRef);
        if (current.exists) throw new Error('SLOT_ALREADY_RESERVED');
        tx.create(lockRef, { date, time, status: 'pending', createdAt: new Date().toISOString(), expireAt: end.plus({ days: 7 }).toJSDate() });
      });

      const calendar = getCalendarClient();
      const busy = await getBusy(calendar, start.minus({ minutes: 1 }), end.plus({ minutes: 1 }));
      if (isOverlapping(start, end, busy)) {
        await lockRef.delete();
        return send(res, 409, { error: 'Esse horário acabou de ser ocupado. Escolha outro horário.' });
      }

      const event = await calendar.events.insert({
        calendarId: CALENDAR_ID,
        sendUpdates: 'none',
        requestBody: {
          summary: `Consulta - ${name.trim()} | ${service.trim()}`,
          description: `Agendamento pelo site ${CLINIC_NAME}.\nPaciente: ${name.trim()}\nWhatsApp: ${phone}\nTratamento: ${service.trim()}\nID interno: ${lockId}`,
          start: { dateTime: start.toISO(), timeZone: TIME_ZONE },
          end: { dateTime: end.toISO(), timeZone: TIME_ZONE },
          reminders: { useDefault: true },
        },
      });
      eventCreated = true;
      await lockRef.set({ date, time, status: 'confirmed', eventId: event.data.id, createdAt: new Date().toISOString() }, { merge: true });

      let whatsapp;
      try {
        whatsapp = await sendWhatsAppConfirmation({ name: name.trim(), phone, service: service.trim(), date, time });
      } catch (waError) {
        console.error('WhatsApp confirmation error', waError);
        whatsapp = { sent: false, reason: 'A consulta foi registrada, mas a mensagem do WhatsApp não foi enviada.' };
      }
      await lockRef.set({ whatsappSent: whatsapp.sent, whatsappMessageId: whatsapp.messageId || null }, { merge: true });
      return send(res, 201, {
        success: true,
        appointment: { date, time, service: service.trim(), eventId: event.data.id },
        whatsappSent: whatsapp.sent,
        message: whatsapp.sent
          ? 'Consulta registrada no Google Agenda e confirmação enviada pelo WhatsApp.'
          : 'Consulta registrada no Google Agenda, mas a confirmação pelo WhatsApp precisa ser verificada pela clínica.',
      });
    } catch (error) {
      if (lockRef && !eventCreated && error.message !== 'SLOT_ALREADY_RESERVED') {
        try { await lockRef.delete(); } catch (_) {}
      }
      if (error.message === 'SLOT_ALREADY_RESERVED') return send(res, 409, { error: 'Esse horário acabou de ser reservado. Escolha outro.' });
      console.error('bookAppointment error', error);
      return send(res, 503, { error: 'Não foi possível concluir o agendamento. Nenhuma confirmação foi apresentada como concluída.' });
    }
  });
});
