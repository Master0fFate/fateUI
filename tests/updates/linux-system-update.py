"""Filesystem tests for the replacement routine. No polkit or root required."""
import hashlib
import io
import os
from pathlib import Path
import runpy
import stat
import tempfile
import unittest
from unittest.mock import patch


helper = runpy.run_path(str(Path(__file__).resolve().parents[2] / 'src/main/updates/linuxSystemUpdate.py'))
header = b'\x7fELF\x02\x01\x01\x00AI\x02' + bytes(7) + b'\x3e\x00'
before, after = header + b'original', header + b'updated'


class Replacement(unittest.TestCase):
    def setUp(self):
        # The protected helper rejects world-writable ancestors such as /tmp.
        folder = tempfile.TemporaryDirectory(dir=Path.home().resolve())
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.target = self.folder / "Fate UI's copy.AppImage"
        self.target.write_bytes(before)
        self.target.chmod(0o555)
        info = self.target.lstat()
        self.request = dict(target=str(self.target), inode=str(info.st_ino), device=str(info.st_dev),
                            ctime=str(info.st_ctime_ns), owner=info.st_uid, size=len(after),
                            sha256=hashlib.sha256(after).hexdigest())

    def install(self, data=after, action=b'INSTALL\n'):
        with patch.dict(os.environ, PKEXEC_UID=str(os.getuid())), \
                patch('sys.stdin', io.TextIOWrapper(io.BytesIO(data + action))), \
                patch('sys.stdout', io.StringIO()):
            helper['appimage'](self.request)

    def test_backup_and_permissions(self):
        self.install()
        self.assertEqual(self.target.read_bytes(), after)
        self.assertEqual(stat.S_IMODE(self.target.stat().st_mode), 0o555)
        self.assertEqual(self.target.stat().st_uid, os.getuid())
        self.assertEqual([p.read_bytes() for p in self.folder.glob('*.backup-*')], [before])
        self.assertEqual(len(list(self.folder.iterdir())), 2)

    def test_changed_bytes_and_cancel(self):
        with self.assertRaises(ValueError):
            self.install(data=after[:-1] + b'!')
        with self.assertRaises(ValueError):
            self.install(action=b'')
        self.assertEqual(self.target.read_bytes(), before)
        self.assertEqual(list(self.folder.iterdir()), [self.target])

    def test_wrong_target_or_recovery_in_progress(self):
        journal = Path(str(self.target) + '.fate-update.json')
        journal.touch()
        with self.assertRaises(ValueError):
            self.install()
        journal.unlink()
        self.request['inode'] = '0'
        with self.assertRaises(ValueError):
            self.install()
        self.assertEqual(self.target.read_bytes(), before)
        self.assertEqual(list(self.folder.iterdir()), [self.target])

    def test_hash_alone_cannot_authorize_another_executable_format(self):
        wrong_machine = after[:18] + b'\xb7\x00' + after[20:]
        self.request['sha256'] = hashlib.sha256(wrong_machine).hexdigest()
        with self.assertRaises(ValueError):
            self.install(data=wrong_machine)
        self.assertEqual(self.target.read_bytes(), before)
        self.assertEqual(list(self.folder.iterdir()), [self.target])

    def test_rereads_identity_after_consent(self):
        def change_target():
            saved = self.folder / 'existing'
            self.target.rename(saved)
            self.target.write_bytes(b'changed while waiting')

        with patch.dict(helper['appimage'].__globals__, confirm=change_target):
            with self.assertRaises(ValueError):
                self.install()
        self.assertEqual(self.target.read_bytes(), b'changed while waiting')
        self.assertEqual((self.folder / 'existing').read_bytes(), before)
        self.assertEqual(len(list(self.folder.iterdir())), 2)

    def test_no_links_or_shared_directories(self):
        self.folder.chmod(0o777)
        with self.assertRaises(ValueError):
            self.install()
        self.folder.chmod(0o700)
        other = self.folder / 'other'
        os.link(self.target, other)
        with self.assertRaises(ValueError):
            self.install()
        self.target.unlink()
        self.target.symlink_to(other)
        with self.assertRaises(ValueError):
            self.install()
        self.assertEqual(other.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
