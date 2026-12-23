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
  hub.ctx = {
    storage: { sql: sqlAdapter, transactionSync },
    getWebSockets: () => []
  };
  hub.broadcast = (state, event) => {
    broadcasts.push({ version: state?.version, event });
  };

  return { hub, broadcasts };
}

test('ChampionshipHub SQLite: fluxo completo de participantes, calendário reordenável, resultado oficial e integridade', () => {
  const { hub, broadcasts } = createSqliteHubHarness();

  const initial = hub.buildSnapshot();
  assert.equal(initial.teams.length, 10);
  assert.equal(initial.drivers.length, 20);
  assert.equal(initial.circuits.length, 24);
  assert.equal(initial.rounds.length, 0);

  // 1. Vincular dois participantes humanos
  hub.executeCommand({
    id: 'req-p1',
    type: 'upsert-participant',
    data: { name: 'Lucas', driverId: 'gabriel-bortoleto' }
  });
  hub.executeCommand({
    id: 'req-p2',
    type: 'upsert-participant',
    data: { name: 'Matheus', driverId: 'lewis-hamilton' }
  });

  // Impedir dois participantes no mesmo piloto
  assert.throws(() => {
    hub.executeCommand({
      id: 'req-p-dup',
      type: 'upsert-participant',
      data: { name: 'Outro', driverId: 'gabriel-bortoleto' }
    });
  }, /vinculado a outro participante/);

  // 2. Adicionar duas etapas e reordenar
  hub.executeCommand({
    id: 'req-r1',
    type: 'add-round',
    data: { circuitId: 'australia-melbourne', raceDate: '2025-03-16' }
  });
  hub.executeCommand({
    id: 'req-r2',
    type: 'add-round',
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
    data: { orderedRoundIds: [snap.rounds[1].id, snap.rounds[0].id] }
  });

  snap = hub.buildSnapshot();
  assert.equal(snap.rounds[0].circuitId, 'brazil-interlagos');
  assert.equal(snap.rounds[0].roundNumber, 1);
  assert.equal(snap.rounds[0].status, 'NEXT');

  // 3. Registrar resultado completo da Etapa 1 (Bortoleto P1 + Volta Mais Rápida = 26 pts; Hamilton P2 = 18 pts)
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
    data: {
      roundId: snap.rounds[0].id,
      sessionMode: 'FULL',
      positions
    }
  });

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

test('Gemini Vision: sanitização Base64, fallback automático em 404, filtro de thought, diagnóstico e descarte em memória', async () => {
  const { processResultImagesWithGemini, sanitizePureBase64 } = await import('../src/gemini-vision.mjs');
  const { formatError } = await import('../src/protocol.mjs');

  assert.equal(
    sanitizePureBase64('  data:image/jpeg;base64, QUJD\r\nREVG  '),
    'QUJDREVG'
  );

  await assert.rejects(
    () => processResultImagesWithGemini({ env: { GEMINI_API_KEY: '   ' }, captureScope: 'RACE', images: [] }),
    (err) => err.code === 'GEMINI_KEY_MISSING'
  );

  const originalFetch = globalThis.fetch;
  try {
    let callCount = 0;
    globalThis.fetch = async (url, init) => {
      callCount += 1;
      assert.equal(init.headers['x-goog-api-key'], 'test-secret-key');

      // 1ª chamada: simula 404 no gemini-2.5-flash
      if (String(url).includes('gemini-2.5-flash:generateContent')) {
        return new Response(
          JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'models/gemini-2.5-flash is not found' } }),
          { status: 404 }
        );
      }

      // 2ª chamada: descoberta dinâmica GET /v1beta/models
      if (String(url).includes('/v1beta/models?')) {
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-3-flash-preview', supportedGenerationMethods: ['generateContent'] }
            ]
          }),
          { status: 200 }
        );
      }

      // 3ª chamada: fallback automático bem-sucedido (com bloco thought antes do JSON)
      const parsedReq = JSON.parse(init.body);
      const sentInline = parsedReq.contents[0].parts[2].inlineData.data;
      assert.equal(sentInline.includes('data:'), false);
      assert.equal(/\s/.test(sentInline), false);

      const fakeResponse = {
        candidates: [{
          finishReason: 'STOP',
          content: {
            parts: [
              { thought: true, text: 'Analisando tabela do F1 25...' },
              {
                text: JSON.stringify({
                  detected_session_type: 'RACE',
                  general_notes: 'Reflexo leve no canto inferior',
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
              }
            ]
          }
        }]
      };
      return new Response(JSON.stringify(fakeResponse), { status: 200 });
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
      images
    });

    assert.ok(callCount >= 3);
    assert.equal(out.model, 'gemini-flash-latest');
    assert.equal(images[0].base64Data, '');
    assert.equal(images[1].base64Data, '');
    assert.equal(out.conferenceGrid.length, 20);
    assert.equal(out.conferenceGrid[0].driverId, 'gabriel-bortoleto');
    assert.equal(out.conferenceGrid[1].driverId, 'lewis-hamilton');
    assert.equal(out.conferenceGrid[1].deduplicated, true);
    assert.equal(out.conferenceGrid[3].needsReview, true);

    // Testa retorno diagnóstico explícito em erro HTTP 400
    globalThis.fetch = async () => new Response(
      JSON.stringify({ error: { status: 'INVALID_ARGUMENT', message: 'Invalid value at generation_config' } }),
      { status: 400 }
    );
    await assert.rejects(
      () => processResultImagesWithGemini({
        env: { GEMINI_API_KEY: 'test-secret-key', GEMINI_MODEL: 'gemini-custom-test' },
        captureScope: 'RACE',
        images: [{ name: 'img1.jpg', mimeType: 'image/jpeg', sizeBytes: 120, base64Data: 'QUJD'.repeat(40) }]
      }),
      (err) => {
        const formatted = formatError(err);
        assert.equal(formatted.upstreamStatus, 400);
        assert.equal(formatted.model, 'gemini-custom-test');
        assert.ok(formatted.upstreamMessage.includes('INVALID_ARGUMENT'));
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
