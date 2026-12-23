import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

import { initializeDatabase } from '../src/schema.mjs';
import { DRIVERS_2025 } from '../../shared/grid-2025.mjs';

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../src/hub.mjs', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
  plugins: [{
    name: 'stub-cf-workers',
    setup(b) {
      b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'cf-stub', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
        loader: 'js'
      }));
    }
  }]
});
const { ChampionshipHub } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
);

function createSqliteHubHarness() {
  const db = new DatabaseSync(':memory:');
  const sqlAdapter = {
    exec(query, ...params) {
      if (params.length === 0) {
        // Multi-statement DDL ou query simples sem parâmetros
        const trimmed = query.trim();
        if (/^SELECT\b/i.test(trimmed)) {
          const stmt = db.prepare(trimmed);
          const rows = stmt.all();
          return { toArray: () => rows };
        }
        db.exec(query);
        return { toArray: () => [] };
      }
      const stmt = db.prepare(query);
      if (/^SELECT\b/i.test(query.trim())) {
        const rows = stmt.all(...params);
        return { toArray: () => rows };
      }
      stmt.run(...params);
      return { toArray: () => [] };
    }
  };

  const broadcasts = [];
  const transactionSync = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  initializeDatabase(sqlAdapter, transactionSync);

  // Instancia hub mockando ctx do Durable Object com SQLite real
  const hub = Object.create(ChampionshipHub.prototype);
  hub.sql = sqlAdapter;
  hub.env = { ADMIN_PIN: '  2025  ' };
  hub.ctx = {
    storage: { sql: sqlAdapter, transactionSync },
    getWebSockets: () => []
  };
  hub.broadcast = (state, event) => {
    broadcasts.push({ version: state?.version, event });
  };

  return { hub, broadcasts };
}

test('ChampionshipHub SQLite: fluxo completo de participantes, calendário reordenável, proteção por PIN, resultado oficial e integridade', () => {
  const { hub, broadcasts } = createSqliteHubHarness();
  const validPin = '2025';

  const initial = hub.buildSnapshot();
  assert.equal(initial.teams.length, 10);
  assert.equal(initial.drivers.length, 20);
  assert.equal(initial.circuits.length, 24);
  assert.equal(initial.rounds.length, 0);
  assert.equal(initial.adminPinConfigured, true);

  // 0. Ações administrativas exigem PIN válido (401 sem PIN, 403 PIN errado)
  assert.throws(
    () => hub.executeCommand({ id: 'req-no-pin', type: 'upsert-participant', data: { name: 'Lucas', driverId: 'gabriel-bortoleto' } }),
    (err) => err.code === 'ADMIN_PIN_REQUIRED' && err.status === 401
  );
  assert.throws(
    () => hub.executeCommand({ id: 'req-bad-pin', type: 'upsert-participant', adminPin: '9999', data: { name: 'Lucas', driverId: 'gabriel-bortoleto' } }),
    (err) => err.code === 'ADMIN_PIN_INVALID' && err.status === 403
  );

  // 1. Vincular dois participantes humanos (com PIN válido)
  hub.executeCommand({
    id: 'req-p1',
    type: 'upsert-participant',
    adminPin: validPin,
    data: { name: 'Lucas', driverId: 'gabriel-bortoleto' }
  });
  hub.executeCommand({
    id: 'req-p2',
    type: 'upsert-participant',
    adminPin: validPin,
    data: { name: 'Matheus', driverId: 'lewis-hamilton' }
  });

  // Impedir dois participantes no mesmo piloto
  assert.throws(() => {
    hub.executeCommand({
      id: 'req-p-dup',
      type: 'upsert-participant',
      adminPin: validPin,
      data: { name: 'Outro', driverId: 'gabriel-bortoleto' }
    });
  }, /vinculado a outro participante/);

  // 2. Adicionar duas etapas e reordenar (protegido por PIN)
  hub.executeCommand({
    id: 'req-r1',
    type: 'add-round',
    adminPin: validPin,
    data: { circuitId: 'australia-melbourne', raceDate: '2025-03-16' }
  });
  hub.executeCommand({
    id: 'req-r2',
    type: 'add-round',
    adminPin: validPin,
    data: { circuitId: 'brazil-interlagos', raceDate: '2025-05-04' }
  });

  let snap = hub.buildSnapshot();
  assert.equal(snap.rounds.length, 2);
  assert.equal(snap.rounds[0].status, 'NEXT');
  assert.equal(snap.rounds[1].status, 'UPCOMING');

  // Reordenar Interlagos para Etapa 1
  hub.executeCommand({
    id: 'req-reorder',
    type: 'reorder-rounds',
    adminPin: validPin,
    data: { orderedRoundIds: [snap.rounds[1].id, snap.rounds[0].id] }
  });

  snap = hub.buildSnapshot();
  assert.equal(snap.rounds[0].circuitId, 'brazil-interlagos');
  assert.equal(snap.rounds[0].roundNumber, 1);
  assert.equal(snap.rounds[0].status, 'NEXT');

  // 3. Registrar resultado completo da Etapa 1 SEM PIN (sessão ainda em aberto)
  const orderedIds = [
    'gabriel-bortoleto',
    'lewis-hamilton',
    ...DRIVERS_2025.map((d) => d.id).filter((id) => id !== 'gabriel-bortoleto' && id !== 'lewis-hamilton')
  ];
  const positions = orderedIds.map((driverId, index) => ({
    driverId,
    qualifyingPosition: index + 1,
    finishPosition: index + 1,
    status: index === 19 ? 'DNF' : 'FINISHED',
    fastestLap: driverId === 'gabriel-bortoleto'
  }));

  hub.executeCommand({
    id: 'req-save-res1',
    type: 'save-round-result',
    actorName: 'Lucas (BOR)',
    data: {
      roundId: snap.rounds[0].id,
      sessionMode: 'FULL',
      positions
    }
  });

  // Sobrescrever sessão já confirmada EXIGE PIN
  assert.throws(
    () => hub.executeCommand({
      id: 'req-overwrite-no-pin',
      type: 'save-round-result',
      data: {
        roundId: snap.rounds[0].id,
        sessionMode: 'FULL',
        positions
      }
    }),
    (err) => err.code === 'ADMIN_PIN_REQUIRED' && err.status === 401
  );

  // Idempotência: repetir mesmo requestId não duplica nem lança erro
  const dupAck = hub.executeCommand({
    id: 'req-save-res1',
    type: 'save-round-result',
    data: {
      roundId: snap.rounds[0].id,
      sessionMode: 'FULL',
      positions
    }
  });
  assert.equal(dupAck.duplicate, true);

  snap = hub.buildSnapshot();
  assert.equal(snap.rounds[0].status, 'COMPLETED');
  assert.equal(snap.rounds[0].result.submittedBy, 'Lucas (BOR)');
  assert.equal(snap.rounds[1].status, 'NEXT');
  assert.equal(snap.standings[0].driverId, 'gabriel-bortoleto');
  assert.equal(snap.standings[0].totalPoints, 26);
  assert.equal(snap.standings[1].driverId, 'lewis-hamilton');
  assert.equal(snap.standings[1].totalPoints, 18);
  assert.equal(snap.participantProfiles.length, 2);

  // 4. Preparação do contrato de visão computacional (sem persistir imagens)
  const visionPrep = hub.executeCommand({
    id: 'req-vision-1',
    type: 'prepare-vision-upload',
    data: {
      roundId: snap.rounds[1].id,
      captureScope: 'RACE',
      images: [
        { name: 'top10.jpg', mimeType: 'image/jpeg', sizeBytes: 420000, width: 1920, height: 1080 },
        { name: 'bot10.jpg', mimeType: 'image/jpeg', sizeBytes: 410000, width: 1920, height: 1080 }
      ]
    }
  });
  assert.equal(visionPrep.extra.imagesDiscardedImmediately, true);
  assert.equal(visionPrep.extra.persistedInDatabase, false);
  assert.ok(broadcasts.length >= 5);
});

test('Gemini Vision: thinkingBudget 0 na família 2.5, sem thinkingConfig no 2.0, fallback ordenado, timeout por tentativa e diagnóstico por modelo', async () => {
  const {
    processResultImagesWithGemini,
    sanitizePureBase64,
    buildGenerationConfigForModel
  } = await import('../src/gemini-vision.mjs');
  const { formatError } = await import('../src/protocol.mjs');

  assert.equal(
    sanitizePureBase64('  data:image/jpeg;base64, QUJD\r\nREVG  '),
    'QUJDREVG'
  );

  // thinkingConfig presente apenas na família 2.5
  assert.deepEqual(buildGenerationConfigForModel('gemini-2.5-flash').thinkingConfig, { thinkingBudget: 0 });
  assert.deepEqual(buildGenerationConfigForModel('gemini-2.5-flash-lite').thinkingConfig, { thinkingBudget: 0 });
  assert.equal('thinkingConfig' in buildGenerationConfigForModel('gemini-2.0-flash'), false);

  await assert.rejects(
    () => processResultImagesWithGemini({ env: { GEMINI_API_KEY: '   ' }, captureScope: 'RACE', images: [] }),
    (err) => err.code === 'GEMINI_KEY_MISSING'
  );

  const originalFetch = globalThis.fetch;
  try {
    const calledModels = [];
    globalThis.fetch = async (url, init) => {
      assert.equal(init.headers['x-goog-api-key'], 'test-secret-key');
      const urlStr = String(url);

      if (urlStr.includes('/v1beta/models?')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 });
      }

      const parsedReq = JSON.parse(init.body);
      const sentInline = parsedReq.contents[0].parts[2].inlineData.data;
      assert.equal(sentInline.includes('data:'), false);
      assert.equal(/\s/.test(sentInline), false);

      // 1ª tentativa: gemini-2.5-flash (deve enviar thinkingBudget: 0) -> simula timeout rápido
      if (urlStr.includes('gemini-2.5-flash:generateContent')) {
        calledModels.push('gemini-2.5-flash');
        assert.deepEqual(parsedReq.generationConfig.thinkingConfig, { thinkingBudget: 0 });
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }

      // 2ª tentativa: gemini-2.5-flash-lite (deve enviar thinkingBudget: 0) -> simula 404
      if (urlStr.includes('gemini-2.5-flash-lite:generateContent')) {
        calledModels.push('gemini-2.5-flash-lite');
        assert.deepEqual(parsedReq.generationConfig.thinkingConfig, { thinkingBudget: 0 });
        return new Response(
          JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'model not found' } }),
          { status: 404 }
        );
      }

      // 3ª tentativa: gemini-2.0-flash (NÃO deve enviar thinkingConfig) -> sucesso
      if (urlStr.includes('gemini-2.0-flash:generateContent')) {
        calledModels.push('gemini-2.0-flash');
        assert.equal('thinkingConfig' in parsedReq.generationConfig, false);
        const fakeResponse = {
          candidates: [{
            finishReason: 'STOP',
            content: {
              parts: [{
                text: JSON.stringify({
                  detected_session_type: 'RACE',
                  general_notes: 'Reflexo leve',
                  images: [
                    {
                      image_index: 1,
                      is_readable: true,
                      entries: [
                        { position: 1, driver_id: 'gabriel-bortoleto', raw_driver_text: 'Lucas', status: 'FINISHED', fastest_lap: true, confidence: 0.96 },
                        { position: 2, driver_id: 'lewis-hamilton', raw_driver_text: 'L. HAMILTON', status: 'FINISHED', fastest_lap: false, confidence: 0.95 }
                      ]
                    },
                    {
                      image_index: 2,
                      is_readable: true,
                      entries: [
                        { position: 2, driver_id: 'lewis-hamilton', raw_driver_text: 'L. HAMILTON', status: 'FINISHED', fastest_lap: false, confidence: 0.93 },
                        { position: 4, driver_id: '', raw_driver_text: 'BORRADO_TV', status: 'DNF', fastest_lap: false, confidence: 0.4, notes: 'Nome borrado' }
                      ]
                    }
                  ]
                })
              }]
            }
          }]
        };
        return new Response(JSON.stringify(fakeResponse), { status: 200 });
      }

      throw new Error(`Modelo inesperado na cadeia de fallback: ${urlStr}`);
    };

    const images = [
      { name: 'img1.jpg', mimeType: 'image/jpeg', sizeBytes: 120, width: 1280, height: 720, base64Data: 'data:image/jpeg;base64,\n' + 'QUJD'.repeat(40) },
      { name: 'img2.jpg', mimeType: 'image/jpeg', sizeBytes: 120, width: 1280, height: 720, base64Data: 'QUJD'.repeat(40) + '\r\n' }
    ];

    const out = await processResultImagesWithGemini({
      env: { GEMINI_API_KEY: '  test-secret-key\n' },
      captureScope: 'RACE',
      roundInfo: { id: 'rnd-1', roundNumber: 1, grandPrix: 'GP de São Paulo' },
      participants: [{ name: 'Lucas', driverId: 'gabriel-bortoleto' }],
      images,
      perAttemptTimeoutMs: 60,
      totalBudgetMs: 10000
    });

    assert.deepEqual(calledModels, ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']);
    assert.equal(out.model, 'gemini-2.0-flash');
    assert.equal(images[0].base64Data, '');
    assert.equal(images[1].base64Data, '');
    assert.equal(out.conferenceGrid.length, 20);
    assert.equal(out.conferenceGrid[0].driverId, 'gabriel-bortoleto');
    assert.equal(out.conferenceGrid[1].driverId, 'lewis-hamilton');
    assert.equal(out.conferenceGrid[1].deduplicated, true);

    // Testa diagnóstico consolidado por modelo quando todos falham
    globalThis.fetch = async (url) => {
      if (String(url).includes('gemini-2.5-flash:generateContent')) {
        return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'quota 2.5' } }), { status: 429 });
      }
      if (String(url).includes('gemini-2.5-flash-lite:generateContent')) {
        return new Response(JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'overloaded' } }), { status: 503 });
      }
      return new Response(JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'bad image' } }), { status: 400 });
    };

    await assert.rejects(
      () => processResultImagesWithGemini({
        env: { GEMINI_API_KEY: 'test-secret-key' },
        captureScope: 'RACE',
        images: [{ name: 'img1.jpg', mimeType: 'image/jpeg', sizeBytes: 120, base64Data: 'QUJD'.repeat(40) }]
      }),
      (err) => {
        const formatted = formatError(err);
        assert.ok(formatted.upstreamMessage.includes('gemini-2.5-flash: HTTP 429'));
        assert.ok(formatted.upstreamMessage.includes('gemini-2.5-flash-lite: HTTP 503'));
        assert.ok(formatted.upstreamMessage.includes('gemini-2.0-flash: HTTP 400'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
