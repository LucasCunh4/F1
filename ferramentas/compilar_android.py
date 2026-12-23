"""Compila e assina o APK oficial de testes do F1 25 Campeonato com chave persistente externa.

Uso:
  python3 ferramentas/compilar_android.py --secrets-dir /caminho/privado --code 110 --name 0.1.1
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--secrets-dir', type=Path)
parser.add_argument('--code', required=True, type=int)
parser.add_argument('--name', required=True)
args = parser.parse_args()

root = Path(__file__).resolve().parent.parent
env = os.environ.copy()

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
subprocess.run(['./gradlew', '--no-daemon', '--max-workers=2', ':app:assembleRelease'], cwd=root / 'android', env=env, check=True)

output = root / 'artifacts'
output.mkdir(exist_ok=True)
apk = output / 'f1-25-campeonato.apk'
shutil.copyfile(root / 'android/app/build/outputs/apk/release/app-release.apk', apk)
subprocess.run(['python3', str(root / 'ferramentas/verificar_apk.py'), str(apk)], cwd=root, env=env, check=True)
print(f'APK F1 25 assinado e verificado: {apk}')
