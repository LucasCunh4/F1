import {
  PROTOCOL_VERSION,
  MAX_HTTP_BYTES,
  AppError,
  requireValue,
  isPlainObject,
  formatError
} from './protocol.mjs';

export { ChampionshipHub } from './hub.mjs';

const GLOBAL_HUB_NAME = 'f125-championship-hub-v1';

async function readJsonBody(request) {
  requireValue(
    request.headers.get('Content-Type')?.toLowerCase().includes('application/json'),
    'BAD_PAYLOAD',
    400,
    'Content-Type application/json obrigatório.'
  );
  const reader = request.body?.getReader();
  requireValue(reader, 'BAD_PAYLOAD');
  const chunks = [];
  let total = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_HTTP_BYTES) {
      await reader.cancel();
      throw new AppError('MESSAGE_TOO_LARGE', null, 413);
    }
    chunks.push(value);
  }

  const buffer = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    buffer.set(part, offset);
    offset += part.length;
  }

  try {
    const decoded = new TextDecoder().decode(buffer);
    const parsed = JSON.parse(decoded);
    requireValue(isPlainObject(parsed), 'BAD_PAYLOAD');
    return parsed;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('BAD_PAYLOAD');
  }
}

function applyCors(response, origin) {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Vary', 'Origin');
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  return new Response(response.body, {
    status: response.status,
    headers
  });
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  const requestOrigin = new URL(request.url).origin;
  if (origin === requestOrigin) return true;
  const allowedList = String(env.ALLOWED_ORIGINS || 'https://localhost')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return allowedList.includes(origin);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!isOriginAllowed(request, env)) {
      return Response.json(
        { v: PROTOCOL_VERSION, code: 'ORIGIN_DENIED', message: 'Origem não autorizada.' },
        { status: 403 }
      );
    }

    if (request.method === 'OPTIONS') {
      return applyCors(new Response(null, { status: 204 }), origin);
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === '/health' && request.method === 'GET') {
        return applyCors(
          Response.json({
            v: PROTOCOL_VERSION,
            app: 'f125-championship',
            status: 'ok',
            realtime: 'websocket',
            storage: 'durable-object-sqlite',
            geminiVisionPhase: 'prepared-contract'
          }),
          origin
        );
      }

      const hub = env.CHAMPIONSHIP_HUB.getByName(GLOBAL_HUB_NAME);

      if (url.pathname === '/v1/ws' && request.method === 'GET') {
        return await hub.fetch(request);
      }

      if (url.pathname === '/v1/state' && request.method === 'GET') {
        const championshipId = url.searchParams.get('championshipId') || null;
        const snapshot = await hub.getStateHttp(championshipId);
        return applyCors(Response.json(snapshot), origin);
      }

      if (url.pathname === '/v1/command' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const result = await hub.handleHttpAction({
          id: body.id || crypto.randomUUID(),
          type: body.type,
          expectedVersion: Number.isSafeInteger(body.expectedVersion) ? body.expectedVersion : null,
          actorName: typeof body.actorName === 'string' ? body.actorName.slice(0, 40) : null,
          data: body.data || {}
        });
        return applyCors(Response.json({ v: PROTOCOL_VERSION, ...result }), origin);
      }

      if (url.pathname === '/v1/vision/prepare' && request.method === 'POST') {
        const body = await readJsonBody(request);
        // Caso o cliente envie buffers base64 temporários no futuro, nunca repassamos para persistência.
        const descriptorsOnly = Array.isArray(body.images)
          ? body.images.map((img) => ({
              name: String(img?.name || 'captura.jpg').slice(0, 80),
              mimeType: String(img?.mimeType || 'image/jpeg'),
              sizeBytes: Number(img?.sizeBytes || 0),
              width: Number(img?.width || 0),
              height: Number(img?.height || 0)
            }))
          : [];

        const result = await hub.handleHttpAction({
          id: body.id || crypto.randomUUID(),
          type: 'prepare-vision-upload',
          actorName: typeof body.actorName === 'string' ? body.actorName.slice(0, 40) : null,
          data: {
            championshipId: body.championshipId,
            roundId: body.roundId,
            captureScope: body.captureScope,
            images: descriptorsOnly
          }
        });
        return applyCors(Response.json({ v: PROTOCOL_VERSION, ...result }), origin);
      }

      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      throw new AppError('NOT_FOUND', 'Endpoint não encontrado.', 404);
    } catch (error) {
      const status = error instanceof AppError ? error.status : 500;
      const payload = formatError(error);
      if (error instanceof AppError && error.code === 'STALE_STATE') {
        const hub = env.CHAMPIONSHIP_HUB.getByName(GLOBAL_HUB_NAME);
        payload.state = await hub.getStateHttp();
      }
      return applyCors(Response.json(payload, { status }), origin);
    }
  }
};
