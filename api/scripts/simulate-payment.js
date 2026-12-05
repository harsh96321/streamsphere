// Sandbox payment provider stand-in: sends a correctly signed checkout.completed webhook.
// Usage: PAYMENT_WEBHOOK_SECRET=... node scripts/simulate-payment.js <userId> <standard|premium> [days] [eventId]
import { createHmac, randomUUID } from 'node:crypto';

const [userId, planCode, days = '30', eventId = `evt_${randomUUID()}`] = process.argv.slice(2);
const secret = process.env.PAYMENT_WEBHOOK_SECRET;
if (!userId || !planCode || !secret) { console.error('usage: PAYMENT_WEBHOOK_SECRET=... node simulate-payment.js <userId> <plan> [days] [eventId]'); process.exit(1); }
const body = JSON.stringify({ id: eventId, type: 'checkout.completed', data: { userId, planCode, periodDays: Number(days) } });
const ts = String(Math.floor(Date.now() / 1000));
const signature = `sha256=${createHmac('sha256', secret).update(`${ts}.`).update(body).digest('hex')}`;
const res = await fetch(`${process.env.API_URL ?? 'http://localhost:4000'}/api/v1/webhooks/payments`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-timestamp': ts, 'x-signature': signature }, body });
console.log(res.status, await res.text());
