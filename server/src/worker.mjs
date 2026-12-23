import {
  PROTOCOL_VERSION,
  MAX_HTTP_BYTES,
  AppError,
  requireValue,
  isPlainObject,
  formatError,
  getConfiguredAdminPin,
  verifyAdminPin
} from './protocol.mjs';
import {
  DEFAULT_GEMINI_MODEL,
  sanitizePureBase64,
  processResultImagesWithGemini
} from './gemini-vision.mjs';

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
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Pin');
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
            geminiVisionPhase: 'active',
            geminiConfigured: Boolean(String(env.GEMINI_API_KEY || '').trim()),
            geminiModel: String(env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL,
            adminPinConfigured: Boolean(getConfiguredAdminPin(env))
          }),
          origin
        );
      }

      if (url.pathname === '/v1/admin/verify' && request.method === 'POST') {
        let pin = request.headers.get('X-Admin-Pin') || '';
        if (!pin && request.headers.get('Content-Type')?.toLowerCase().includes('application/json')) {
          const body = await readJsonBody(request);
          if (typeof body.pin === 'string') {
            pin = body.pin;
          }
        }
        verifyAdminPin(env, pin);
        return applyCors(
          Response.json({
            v: PROTOCOL_VERSION,
            ok: true,
            admin: true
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
        const adminPin = request.headers.get('X-Admin-Pin') || '';
        const result = await hub.handleHttpAction({
          id: body.id || crypto.randomUUID(),
          type: body.type,
          expectedVersion: Number.isSafeInteger(body.expectedVersion) ? body.expectedVersion : null,
          actorName: typeof body.actorName === 'string' ? body.actorName.slice(0, 60) : null,
          adminPin,
          data: body.data || {}
        });
        return applyCors(Response.json({ v: PROTOCOL_VERSION, ...result }), origin);
      }

      if (url.pathname === '/v1/vision/prepare' && request.method === 'POST') {
        if (!String(env.GEMINI_API_KEY || '').trim()) {
          throw new AppError(
            'GEMINI_KEY_MISSING',
            'A variável secreta GEMINI_API_KEY não está configurada no Cloudflare Workers. Configure o secret para habilitar a leitura por IA.',
            503
          );
        }

        const body = await readJsonBody(request);
        const lockId = String(body.id || crypto.randomUUID()).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 64) || crypto.randomUUID();
        const transientImages = Array.isArray(body.images)
          ? body.images.map((img, idx) => {
              const base64Data = sanitizePureBase64(img?.base64Data || img?.data || '');
              const approxBytes = Math.ceil((base64Data.length * 3) / 4);
              return {
                name: String(img?.name || `captura-${idx + 1}.jpg`).slice(0, 80),
                mimeType: String(img?.mimeType || 'image/jpeg'),
                sizeBytes: approxBytes,
                width: Number(img?.width || 0),
                height: Number(img?.height || 0),
                base64Data
              };
            })
          : [];
        body.images = null;

        // Consulta apenas metadados/lock no Durable Object (nenhum byte de imagem entra no SQLite ou RPC)
        const context = await hub.acquireVisionContext({
          lockId,
          championshipId: body.championshipId || null,
          roundId: body.roundId
        });

        try {
          const visionResult = await processResultImagesWithGemini({
            env,
            captureScope: body.captureScope,
            roundInfo: context.round,
            participants: context.participants,
            priorQualifying: context.priorQualifying,
            images: transientImages
          });

          return applyCors(
            Response.json({
              v: PROTOCOL_VERSION,
              roundId: context.round.id,
              championshipId: context.championshipId,
              vision: visionResult
            }),
            origin
          );
        } finally {
          for (const img of transientImages) {
            img.base64Data = '';
          }
          transientImages.length = 0;
          await hub.releaseVisionLock({
            lockId,
            roundId: context.round.id
          }).catch(() => {});
        }
      }

      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }

      throw new AppError('NOT_FOUND', 'Endpoint não encontrado.', 404);
    } catch (error) {
      const status = error instanceof AppError ? error.status : 500;
      const payload = formatError(error);
      console.error('[Worker] Falha na requisição', {
        path: url.pathname,
        method: request.method,
        status,
        code: payload.code,
        model: payload.model || null,
        upstreamStatus: payload.upstreamStatus ?? null,
        upstreamMessage: payload.upstreamMessage || error?.message || null
      });
      if (error instanceof AppError && error.code === 'STALE_STATE') {
        const hub = env.CHAMPIONSHIP_HUB.getByName(GLOBAL_HUB_NAME);
        payload.state = await hub.getStateHttp();
      }
      return applyCors(Response.json(payload, { status }), origin);
    }
  }
};
