// Prepara o pacote web estático em dist/ para Cloudflare Workers Assets e Capacitor Android.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const webDir = path.join(root, 'web');
const outDir = path.join(root, 'dist');

async function main() {
  // Validação de integridade do grid 2025 antes de gerar o pacote
  const gridModule = await import(path.join(root, 'shared/grid-2025.mjs'));
  if (gridModule.TEAMS_2025.length !== 10) {
    throw new Error(`Esperadas 10 equipes de 2025, encontradas ${gridModule.TEAMS_2025.length}.`);
  }
  if (gridModule.DRIVERS_2025.length !== 20) {
    throw new Error(`Esperados 20 pilotos de 2025, encontrados ${gridModule.DRIVERS_2025.length}.`);
  }
  if (!gridModule.DRIVERS_2025.some((d) => d.id === 'franco-colapinto' && d.teamId === 'alpine')) {
    throw new Error('Franco Colapinto deve ocupar a vaga titular da Alpine na temporada 2025.');
  }
  if (gridModule.DRIVERS_2025.some((d) => d.id.includes('doohan') || d.name.toLowerCase().includes('doohan'))) {
    throw new Error('Jack Doohan não deve constar na formação inicial de 2025.');
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'styles'), { recursive: true });

  // Compila bundle principal da aplicação web + módulos compartilhados
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src/app.mjs')],
    outfile: path.join(outDir, 'app.bundle.js'),
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome80',
    charset: 'utf8'
  });

  // Compila bundle de compatibilidade Android WebView
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'android-compat.js')],
    outfile: path.join(outDir, 'android-compat.js'),
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'chrome80',
    legalComments: 'inline'
  });

  fs.copyFileSync(
    path.join(webDir, 'styles/index.css'),
    path.join(outDir, 'styles/index.css')
  );

  const originalHtml = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  const marker = '<!-- COMPAT_INJECTION_POINT -->';
  if (originalHtml.split(marker).length !== 2) {
    throw new Error('Marcador de injeção de compatibilidade Android ausente em web/index.html');
  }

  const finalHtml = originalHtml.replace(marker, '<script src="android-compat.js"></script>');
  fs.writeFileSync(path.join(outDir, 'index.html'), finalHtml, 'utf8');
  fs.copyFileSync(require.resolve('core-js/LICENSE'), path.join(outDir, 'android-compat.LICENSE.txt'));

  console.log('Build web F1 25 concluído em dist/ (10 equipes, 20 pilotos 2025 e compatibilidade Android).');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
