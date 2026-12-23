"""Compila e verifica o APK Android do F1 25 Campeonato.

Modos suportados:
  - release (padrão): exige keystore persistente e gera artifacts/f1-25-campeonato.apk assinado.
  - debug: fallback para testes iniciais quando os Secrets da keystore ainda não foram cadastrados,
           gerando artifacts/f1-25-campeonato-debug.apk.

Uso:
  python3 ferramentas/compilar_android.py --secrets-dir /caminho/privado --code 110 --name 0.1.1
  python3 ferramentas/compilar_android.py --mode debug --code 110 --name 0.1.1-debug
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--mode', choices=['release', 'debug'], default='release')
parser.add_argument('--secrets-dir', type=Path)
parser.add_argument('--code', required=True, type=int)
parser.add_argument('--name', required=True)
args = parser.parse_args()

root = Path(__file__).resolve().parent.parent
env = os.environ.copy()

if args.mode == 'release':
    if args.secrets_dir:
        folder = args.secrets_dir.resolve()
        for fname in ['f125-keystore.p12', 'store.password', 'key.password', 'alias.txt']:
            if not (folder / fname).is_file():
                raise SystemExit(f'Arquivo de assinatura ausente: {fname}. Consulte ANDROID.md.')
        env.update({
            'F125_KEYSTORE_PATH': str(folder / 'f125-keystore.p12'),
            'F125_STORE_PASSWORD': (folder / 'store.password').read_text().strip(),
            'F125_KEY_PASSWORD': (folder / 'key.password').read_text().strip(),
            'F125_KEY_ALIAS': (folder / 'alias.txt').read_text().strip(),
        })

    for key in ['F125_KEYSTORE_PATH', 'F125_STORE_PASSWORD', 'F125_KEY_PASSWORD', 'F125_KEY_ALIAS']:
        if not env.get(key):
            raise SystemExit(f'Assinatura persistente ausente: {key}. Consulte ANDROID.md.')

env['F125_VERSION_CODE'] = str(args.code)
env['F125_VERSION_NAME'] = args.name

subprocess.run(['npm', 'run', 'sync:android'], cwd=root, env=env, check=True)

gradle_task = ':app:assembleRelease' if args.mode == 'release' else ':app:assembleDebug'
subprocess.run(
    ['./gradlew', '--no-daemon', '--max-workers=2', gradle_task],
    cwd=root / 'android',
    env=env,
    check=True,
)

output = root / 'artifacts'
output.mkdir(exist_ok=True)

if args.mode == 'release':
    src_apk = root / 'android/app/build/outputs/apk/release/app-release.apk'
    dest_apk = output / 'f1-25-campeonato.apk'
    verify_cmd = ['python3', str(root / 'ferramentas/verificar_apk.py'), str(dest_apk)]
else:
    src_apk = root / 'android/app/build/outputs/apk/debug/app-debug.apk'
    dest_apk = output / 'f1-25-campeonato-debug.apk'
    verify_cmd = ['python3', str(root / 'ferramentas/verificar_apk.py'), '--allow-debug', str(dest_apk)]

shutil.copyfile(src_apk, dest_apk)
subprocess.run(verify_cmd, cwd=root, env=env, check=True)
print(f'APK F1 25 ({args.mode}) gerado e verificado: {dest_apk}')
