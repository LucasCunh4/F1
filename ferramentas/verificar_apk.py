"""Verifica assinatura v2, identidade isolada e integridade do pacote web no APK do F1 25 Campeonato."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parent.parent
apk = Path(sys.argv[1]).resolve()
identity = json.loads((root / 'android-identity.json').read_text())
sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or '')
tools = sdk / 'build-tools/36.0.0'
if not (tools / 'apksigner').is_file():
    raise SystemExit('Configure ANDROID_HOME e instale build-tools;36.0.0.')

result = subprocess.check_output([str(tools / 'apksigner'), 'verify', '--verbose', '--print-certs', str(apk)], text=True)
match = re.search(r'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)', result)
assert match, 'Digest SHA-256 do certificado não encontrado no APK'
expected_cert = identity.get('certificateSha256', '')
if expected_cert and expected_cert != 'CONFIGURE_WITH_F125_PERSISTENT_KEYSTORE':
    assert match[1].lower() == expected_cert.lower(), 'Certificado diferente da assinatura registrada em android-identity.json'
assert identity['applicationId'] == 'com.lucascunha.f125.campeonato', 'applicationId inválido'
assert 'Verified using v2 scheme (APK Signature Scheme v2): true' in result, 'Assinatura APK v2 ausente'

aapt = tools / 'aapt'
metadata = subprocess.check_output([str(aapt), 'dump', 'badging', str(apk)], text=True)
package = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", metadata)
assert package and package[1] == identity['applicationId'], 'applicationId divergente no APK'
assert int(package[2]) >= identity['firstVersionCode'], 'versionCode abaixo do piso inicial'
assert "application-label:'F1 25 Campeonato'" in metadata, 'Rótulo do aplicativo incorreto'
assert "sdkVersion:'24'" in metadata and "targetSdkVersion:'36'" in metadata
assert 'application-debuggable' not in metadata, 'Somente APK release assinado deve ser distribuído'

with zipfile.ZipFile(apk) as archive:
    prefix = 'assets/public/'
    for name in ['index.html', 'app.bundle.js', 'android-compat.js', 'styles/index.css']:
        assert archive.read(prefix + name) == (root / 'dist' / name).read_bytes(), f'Arquivo divergente no APK: {name}'
    config = json.loads(archive.read('assets/capacitor.config.json'))
    assert config['appId'] == 'com.lucascunha.f125.campeonato'
    assert config['server']['hostname'] == 'localhost' and config['server']['androidScheme'] == 'https'

info = {
    'appName': identity['appName'],
    'file': apk.name,
    'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(),
    'applicationId': package[1],
    'versionCode': int(package[2]),
    'versionName': package[3],
    'certificateSha256': match[1].lower(),
    'origin': identity['origin'],
}
apk.with_suffix('.json').write_text(json.dumps(info, indent=2) + '\n')
print(json.dumps(info, indent=2))
print('OK: APK F1 25 Campeonato verificado com sucesso.')
