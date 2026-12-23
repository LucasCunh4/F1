"""Aloca versionCode monotônico acima de todas as Releases publicadas no GitHub.

Segue a metodologia do Panelinha, totalmente isolado para o repositório F1.
"""
import json
import os
import re
import subprocess


def allocate(releases, run, attempt):
    if run < 1 or not 1 <= attempt < 50:
        raise ValueError('Sequência/attempt inválidos')
    highest_code, highest_patch = 100, 0
    for release in releases:
        tag = re.fullmatch(r'v0\.1\.(\d+)(?:-r\d+)?', release.get('tag_name', ''))
        if tag:
            highest_patch = max(highest_patch, int(tag[1]))
        for value in re.findall(r'\bversionCode[:=\s`]*(\d+)', (release.get('body') or '')):
            highest_code = max(highest_code, int(value))
        for asset in release.get('assets', []):
            match = re.fullmatch(r'f1-25-campeonato-v[0-9A-Za-z.-]+-c(\d+)\.apk', asset.get('name', ''))
            if match:
                highest_code = max(highest_code, int(match[1]))
    code = max(100 + run * 10 + attempt * 2, highest_code + 2)
    if code + 1 > 2100000000:
        raise ValueError('Limite Android de versionCode atingido')
    name = f'0.1.{max(run, highest_patch + 1)}' + (f'-r{attempt}' if attempt > 1 else '')
    return code, name


if __name__ == '__main__':
    repository = os.environ['GITHUB_REPOSITORY']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise SystemExit('Repositório inválido')
    pages = json.loads(subprocess.check_output([
        'gh', 'api', '--paginate', '--slurp', f'repos/{repository}/releases?per_page=100'
    ], text=True))
    releases = [release for page in pages for release in page]
    code, name = allocate(releases, int(os.environ['GITHUB_RUN_NUMBER']), int(os.environ['GITHUB_RUN_ATTEMPT']))
    print(f'code={code}\nnextcode={code + 1}\nname={name}')
