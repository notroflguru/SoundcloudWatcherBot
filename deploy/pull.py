"""Root-owned VPS updater. Only the image is fetched, never host scripts."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import time

ROOT = Path('/opt/sc-vps')
REPO = 'notroflguru/SoundcloudWatcherBot'
API = f'https://api.github.com/repos/{REPO}'
RELEASE = 'vps-latest'
SCRIPT = ROOT / 'deploy/vps.sh'


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def github(path):
    return json.loads(output('curl', '-fsS', '--max-time', '20', API + path))


def verify(path, digest, image):
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', digest):
        raise ValueError('Missing GitHub digest')
    with path.open('rb') as f:
        h = hashlib.sha256()
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    if digest != 'sha256:' + h.hexdigest():
        raise ValueError('Image checksum mismatch')
    # Do not let docker load import tags for other projects.
    allowed = {image, 'docker.io/library/' + image}
    seen = set()
    with tarfile.open(path, 'r|gz') as archive:
        for entry in archive:
            name = entry.name.removeprefix('./')
            if name not in ('manifest.json', 'index.json', 'repositories'):
                continue
            if name in seen or not entry.isfile() or entry.size > 1048576:
                raise ValueError('Invalid Docker metadata')
            seen.add(name)
            data = json.load(archive.extractfile(entry))
            if name == 'manifest.json':
                if len(data) != 1 or len(data[0]['RepoTags']) != 1 or data[0]['RepoTags'][0] not in allowed:
                    raise ValueError('Unexpected Docker tags')
            elif name == 'repositories':
                if any(f'{repo}:{tag}' not in allowed for repo in data for tag in data[repo]):
                    raise ValueError('Unexpected repository')
            else:
                for descriptor in data['manifests']:
                    annotations = descriptor.get('annotations', {})
                    if annotations.get('io.containerd.image.name', image) not in allowed:
                        raise ValueError('Unexpected containerd name')
                    # Docker 29 stores the repository separately from the short OCI tag.
                    if annotations.get('org.opencontainers.image.ref.name', image) not in allowed | {image.split(':')[1]}:
                        raise ValueError('Unexpected OCI tag')
    if 'manifest.json' not in seen:
        raise ValueError('Missing Docker manifest')


def main():
    os.umask(0o077)
    sha = github('/commits/main')['sha']
    if not re.fullmatch('[a-f0-9]{40}', sha):
        raise ValueError('Invalid revision')
    image = 'sc-vps:' + sha
    current = output('docker', 'inspect', '-f', '{{.Config.Image}}', 'sc-vps')
    if current == image:
        return
    release = github('/releases/tags/' + RELEASE)
    name = f'sc-vps-{sha}.tar.gz'
    asset = next((a for a in release['assets'] if a['name'] == name and a['state'] == 'uploaded'), None)
    if not asset:
        return
    if not release['prerelease'] or not 0 < asset['size'] < 1073741824:
        raise ValueError('Invalid release')
    # Only deploy once the workflow for this revision has finished successfully.
    runs = github('/actions/workflows/test.yml/runs?branch=main&head_sha=' + sha)['workflow_runs']
    if not any(r['event'] in ('push', 'workflow_dispatch') and r['conclusion'] == 'success' for r in runs):
        return
    subprocess.run(['bash', SCRIPT, 'Check', image], check=True)
    attempt = ROOT / 'last-attempt'
    if attempt.exists() and attempt.read_text() == sha and time.time() - attempt.stat().st_mtime < 1800:
        return
    attempt.write_text(sha)
    with tempfile.TemporaryDirectory(dir=ROOT) as folder:
        path = Path(folder) / name
        url = f'https://github.com/{REPO}/releases/download/{RELEASE}/{name}'
        subprocess.run(['curl', '-fsSL', '--proto', '=https', '--max-time', '900',
                        '--max-filesize', '1073741824', '-o', path, url], check=True)
        verify(path, asset['digest'], image)
        if github('/commits/main')['sha'] != sha:
            return
        with path.open('rb') as f:
            subprocess.run(['bash', SCRIPT, 'Stage', image], stdin=f, check=True)
    revision = output('docker', 'image', 'inspect', '-f', '{{index .Config.Labels "org.opencontainers.image.revision"}}', image)
    if revision != sha:
        raise ValueError('Wrong image revision')
    subprocess.run(['bash', SCRIPT, 'Update', image], check=True)


if __name__ == '__main__':
    main()
