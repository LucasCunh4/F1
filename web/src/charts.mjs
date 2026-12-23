// Renderizadores SVG de telemetria esportiva (sem bibliotecas pesadas externas).
// Projetados para nitidez em telas retina mobile e tablets Android.

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Gráfico de barras da distribuição de posições de chegada (1º ao 20º lugar).
 */
export function renderPositionDistributionSvg(positionCounts = {}, accentColor = '#E10600') {
  const values = [];
  let maxCount = 0;
  for (let pos = 1; pos <= 20; pos += 1) {
    const count = Number(positionCounts[pos] || 0);
    values.push({ pos, count });
    if (count > maxCount) maxCount = count;
  }

  const ceiling = Math.max(maxCount, 3);
  const width = 640;
  const height = 210;
  const padLeft = 26;
  const padRight = 14;
  const padTop = 26;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / 20;
  const barW = Math.max(12, slotW - 8);

  const gridLines = [0, 0.5, 1].map((ratio) => {
    const y = padTop + plotH * (1 - ratio);
    const labelVal = Math.round(ceiling * ratio);
    return `
      <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" stroke-dasharray="3 4"/>
      <text x="${padLeft - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#7D8597" font-size="10" font-family="JetBrains Mono, monospace">${labelVal}</text>
    `;
  }).join('');

  const bars = values.map(({ pos, count }, index) => {
    const x = padLeft + index * slotW + (slotW - barW) / 2;
    const barH = count > 0 ? Math.max(6, (count / ceiling) * plotH) : 2;
    const y = padTop + plotH - barH;
    let fill = 'rgba(255,255,255,0.12)';
    if (count > 0) {
      if (pos === 1) fill = '#F5C451';
      else if (pos === 2) fill = '#C8D0DC';
      else if (pos === 3) fill = '#D98A54';
      else fill = accentColor || '#E10600';
    }

    return `
      <g>
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="3" fill="${fill}" opacity="${count > 0 ? '0.95' : '0.45'}"/>
        ${count > 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" fill="#F4F6FA" font-size="11" font-weight="700" font-family="JetBrains Mono, monospace">${count}</text>` : ''}
        <text x="${(x + barW / 2).toFixed(1)}" y="${height - 12}" text-anchor="middle" fill="${pos <= 3 ? '#F4F6FA' : '#8B93A7'}" font-size="10" font-weight="${pos <= 3 ? '700' : '500'}" font-family="JetBrains Mono, monospace">P${pos}</text>
      </g>
    `;
  }).join('');

  return `
    <svg class="telemetry-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Distribuição de resultados do 1º ao 20º lugar">
      ${gridLines}
      ${bars}
    </svg>
  `;
}

/**
 * Gráfico de evolução de desempenho ao longo das etapas:
 * - mode === 'points': evolução de pontos acumulados
 * - mode === 'position': evolução de posição final por corrida (P1 no topo -> P20 na base)
 */
export function renderPerformanceEvolutionSvg(series = [], mode = 'points', accentColor = '#E10600') {
  if (!Array.isArray(series) || series.length === 0) {
    return `<div class="chart-empty">Nenhuma etapa concluída para traçar curva de evolução.</div>`;
  }

  const width = 640;
  const height = 220;
  const padLeft = 40;
  const padRight = 24;
  const padTop = 26;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const safeColor = escapeHtml(accentColor || '#E10600');

  const xForIndex = (idx) => {
    if (series.length === 1) return padLeft + plotW / 2;
    return padLeft + (idx / (series.length - 1)) * plotW;
  };

  if (mode === 'position') {
    const yForPos = (pos) => padTop + ((pos - 1) / 19) * plotH;
    const refPositions = [1, 5, 10, 15, 20];
    const gridLines = refPositions.map((pos) => {
      const y = yForPos(pos);
      return `
        <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="${pos === 10 ? 'rgba(225,6,0,0.28)' : 'rgba(255,255,255,0.07)'}" stroke-dasharray="${pos === 10 ? '4 3' : '3 4'}"/>
        <text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${pos === 1 ? '#F5C451' : '#8B93A7'}" font-size="10" font-family="JetBrains Mono, monospace">P${pos}</text>
      `;
    }).join('');

    const validPoints = [];
    const nodes = series.map((item, idx) => {
      const x = xForIndex(idx);
      const isFinished = item.status === 'FINISHED' && Number.isInteger(item.finishPosition);
      const y = isFinished ? yForPos(item.finishPosition) : padTop + plotH;
      if (isFinished) {
        validPoints.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      return { x, y, isFinished, item };
    });

    const polyline = validPoints.length >= 2
      ? `<polyline fill="none" stroke="${safeColor}" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" points="${validPoints.join(' ')}"/>`
      : '';

    const markers = nodes.map(({ x, y, isFinished, item }) => `
      <g>
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${isFinished ? safeColor : '#FF4D4F'}" stroke="#0B0D13" stroke-width="2"/>
        <text x="${x.toFixed(1)}" y="${(y - 9).toFixed(1)}" text-anchor="middle" fill="${isFinished ? '#F4F6FA' : '#FF8080'}" font-size="10.5" font-weight="700" font-family="JetBrains Mono, monospace">
          ${isFinished ? `P${item.finishPosition}` : escapeHtml(item.status)}
        </text>
        <text x="${x.toFixed(1)}" y="${height - 12}" text-anchor="middle" fill="#8B93A7" font-size="10" font-family="JetBrains Mono, monospace">${escapeHtml(item.label)}</text>
      </g>
    `).join('');

    return `
      <svg class="telemetry-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Evolução da posição de chegada por etapa">
        ${gridLines}
        ${polyline}
        ${markers}
      </svg>
    `;
  }

  // Modo padrão: Pontos acumulados
  const maxPts = Math.max(25, ...series.map((s) => s.cumulativePoints || 0));
  const yForPts = (pts) => padTop + plotH * (1 - pts / maxPts);

  const gridLines = [0, 0.5, 1].map((ratio) => {
    const y = padTop + plotH * (1 - ratio);
    const val = Math.round(maxPts * ratio);
    return `
      <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,0.07)" stroke-dasharray="3 4"/>
      <text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#8B93A7" font-size="10" font-family="JetBrains Mono, monospace">${val}</text>
    `;
  }).join('');

  const coords = series.map((item, idx) => ({
    x: xForIndex(idx),
    y: yForPts(item.cumulativePoints || 0),
    item
  }));

  const linePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath = coords.length >= 2
    ? `M ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${coords.map((c) => `${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' L ')} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
    : '';

  return `
    <svg class="telemetry-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Evolução de pontos acumulados no campeonato">
      <defs>
        <linearGradient id="ptsAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${safeColor}" stop-opacity="0.32"/>
          <stop offset="100%" stop-color="${safeColor}" stop-opacity="0.0"/>
        </linearGradient>
      </defs>
      ${gridLines}
      ${areaPath ? `<path d="${areaPath}" fill="url(#ptsAreaGrad)"/>` : ''}
      ${coords.length >= 2 ? `<polyline fill="none" stroke="${safeColor}" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" points="${linePoints}"/>` : ''}
      ${coords.map(({ x, y, item }) => `
        <g>
          <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${safeColor}" stroke="#0B0D13" stroke-width="2"/>
          <text x="${x.toFixed(1)}" y="${(y - 9).toFixed(1)}" text-anchor="middle" fill="#F4F6FA" font-size="10.5" font-weight="700" font-family="JetBrains Mono, monospace">${item.cumulativePoints}</text>
          <text x="${x.toFixed(1)}" y="${height - 12}" text-anchor="middle" fill="#8B93A7" font-size="10" font-family="JetBrains Mono, monospace">${escapeHtml(item.label)}</text>
        </g>
      `).join('')}
    </svg>
  `;
}
