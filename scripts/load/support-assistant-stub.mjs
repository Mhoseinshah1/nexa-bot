import { createHash } from 'node:crypto';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

const medianMs = Number(process.env.LOAD_SUPPORT_PROVIDER_LATENCY_MS);
if (!Number.isSafeInteger(medianMs) || medianMs < 10 || medianMs > 10_000) {
  throw new Error('Expected a bounded synthetic provider latency');
}

// Every app process in the assistant run uses only local services. This also covers
// clients that use a plain TCP socket instead of global fetch, such as pg and ioredis.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const host = typeof first === 'object' && first !== null ? first.host : second;
  const pilotPanel = process.env.LOAD_PILOT_COMMERCE === '1' && host === '127.0.0.2';
  if (host !== '127.0.0.1' && !pilotPanel) throw new Error('Load harness TCP must use loopback');
  return connect.apply(this, args);
};

const realFetch = globalThis.fetch;
const callsPerTenant = new Map();
const providerUrl = 'https://api.openai.com/v1/chat/completions';

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1') {
    return realFetch(input, { ...init, redirect: 'error' });
  }
  if (url.href !== providerUrl || init?.method !== 'POST') {
    throw new Error('Unexpected nonlocal request in the load harness');
  }
  const credential = /^Bearer nexa-synthetic-capacity-(\d+)$/u.exec(
    new Headers(init.headers).get('authorization') ?? '',
  );
  if (!credential) throw new Error('Expected a synthetic provider credential');

  const request = JSON.parse(init.body);
  if (
    !Array.isArray(request.messages) ||
    request.messages.some(({ content }) => Array.isArray(content))
  ) {
    throw new Error('The assistant capacity scenario accepts text only');
  }
  const tenant = Number(credential[1]);
  const call = (callsPerTenant.get(tenant) ?? 0) + 1;
  callsPerTenant.set(tenant, call);
  const hash = createHash('sha256').update(`${tenant}:${call}`).digest();
  const bucket = hash.readUInt32BE(0) % 100;
  const first = (hash.readUInt32BE(4) + 1) / 0x1_0000_0001;
  const second = hash.readUInt32BE(8) / 0x1_0000_0000;
  const normal = Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
  const delay = Math.round(medianMs * Math.exp((Math.log(3) / 1.645) * normal));
  const stall = process.env.LOAD_SUPPORT_STALL === '1' && tenant === 1 && call === 1;
  await sleep(stall || bucket === 0 ? 120_000 : delay, undefined, { signal: init.signal });

  if (bucket === 1 || bucket === 2) {
    return Response.json({ error: { code: 'rate_limit_exceeded' } }, { status: 429 });
  }
  return Response.json({
    choices: [
      {
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({
            decision: 'REPLY',
            topic: 'GREETING',
            confidence: 'HIGH',
            factRefs: [],
            knowledgeRefs: [],
            ticketAction: 'NONE',
            replyText: 'سلام، چطور می‌توانم کمکتان کنم؟',
            summary: 'درخواست راهنمایی',
            intent: 'راهنمایی',
            action: { kind: 'NONE', target: '' },
          }),
        },
      },
    ],
    model: request.model,
    usage: { prompt_tokens: 100, completion_tokens: 50 },
  });
};

Object.defineProperty(globalThis, Symbol.for('nexa.load.support.loopback'), { value: true });
