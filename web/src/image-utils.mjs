// Redimensionamento e compressão de imagens no cliente via <canvas>.
// Mantém nitidez de nomes, números e ícones de volta mais rápida (máx. 1280px, JPEG 0.78)
// acelerando o upload e a inferência visual no Cloudflare Worker / Gemini Vision.

import { MAX_RAW_IMAGE_BYTES, MAX_IMAGE_BYTES } from '../../shared/vision-contract.mjs';

const DEFAULT_MAX_DIMENSION = 1280;
const DEFAULT_JPEG_QUALITY = 0.78;

function loadImageElement(objectUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível decodificar a imagem selecionada.'));
    img.src = objectUrl;
  });
}

export async function compressImageForVision(
  file,
  { maxDimension = DEFAULT_MAX_DIMENSION, quality = DEFAULT_JPEG_QUALITY } = {}
) {
  if (!file) {
    throw new Error('Nenhum arquivo de imagem selecionado.');
  }
  if (typeof file.size === 'number' && file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error('A fotografia original excede 25 MB. Escolha uma imagem menor.');
  }

  const rawObjectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(rawObjectUrl);
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      throw new Error('Dimensões da imagem inválidas ou formato não suportado pelo navegador.');
    }

    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Não foi possível inicializar o compressor gráfico deste dispositivo.');
    }

    ctx.fillStyle = '#08090D';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    let commaIndex = dataUrl.indexOf(',');
    let base64Data = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
    let sizeBytes = Math.ceil((base64Data.length * 3) / 4);

    // Fallback extra de compressão caso ainda fique acima do teto
    if (sizeBytes > MAX_IMAGE_BYTES) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.68);
      commaIndex = dataUrl.indexOf(',');
      base64Data = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
      sizeBytes = Math.ceil((base64Data.length * 3) / 4);
    }

    // Libera memória imediata do canvas
    canvas.width = 1;
    canvas.height = 1;

    // Gera Blob leve apenas para pré-visualização local na tela antes do envio
    const byteChars = atob(base64Data);
    const byteArray = new Uint8Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i += 1) {
      byteArray[i] = byteChars.charCodeAt(i);
    }
    const previewBlob = new Blob([byteArray], { type: 'image/jpeg' });
    const previewUrl = URL.createObjectURL(previewBlob);

    return {
      name: (file.name || 'captura-f125.jpg').replace(/\.[^.]+$/, '') + '.jpg',
      mimeType: 'image/jpeg',
      originalBytes: file.size || sizeBytes,
      sizeBytes,
      width: targetW,
      height: targetH,
      base64Data,
      url: previewUrl
    };
  } finally {
    URL.revokeObjectURL(rawObjectUrl);
  }
}
