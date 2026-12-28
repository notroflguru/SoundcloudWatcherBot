import hashlib
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from deploy.pull import verify


class ReleaseTest(unittest.TestCase):
    def test_digest_and_tags(self):
        image = 'sc-vps:' + 'a' * 40
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'image.tar.gz'
            for tag in [image, 'other:latest']:
                with tarfile.open(path, 'w:gz') as archive:
                    body = json.dumps([{'RepoTags': [tag]}]).encode()
                    entry = tarfile.TarInfo('manifest.json')
                    entry.size = len(body)
                    archive.addfile(entry, io.BytesIO(body))
                digest = 'sha256:' + hashlib.sha256(path.read_bytes()).hexdigest()
                if tag == image:
                    verify(path, digest, image)
                    with self.assertRaises(ValueError):
                        verify(path, 'sha256:' + '0' * 64, image)
                else:
                    with self.assertRaises(ValueError):
                        verify(path, digest, image)
