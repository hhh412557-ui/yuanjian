"""Run with python3 scripts/test-cloud-release.py; no Docker or production access."""
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('release', Path(__file__).with_name('cloud-release.py'))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseSafety(unittest.TestCase):
    def test_logs_are_saved_separately_with_checksums_and_private_permissions(self):
        with tempfile.TemporaryDirectory() as d:
            def write_log(args, **kw):
                kw['stdout'].write(('log for '+args[-1]+'\n').encode())
            with patch.object(release, 'run', side_effect=write_log):
                result = release.archive_logs(Path(d), 'before-update')
            self.assertEqual(set(result), {'api-before-update.log', 'web-before-update.log'})
            for name, sha in result.items():
                file = Path(d)/name
                self.assertEqual(sha, release.digest(file))
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)

    def test_rollback_does_not_replace_a_later_release(self):
        manifest = {'previous_ids': {'api': 'old'}, 'previous_tag_ids': {'api': 'old'}, 'image_id': 'candidate'}
        with patch.object(release, 'inspect', return_value={'Image': 'newer'}), patch.object(release, 'run') as run:
            with self.assertRaisesRegex(RuntimeError, 'later releases first'):
                release.restore(Path('/unused'), manifest)
            run.assert_not_called()

    def test_existing_backup_cannot_be_overwritten(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(RuntimeError,'never overwrite'):
                release.prepare(SimpleNamespace(),Path(d))

    def test_previous_roles_stay_separate_and_build_is_disabled(self):
        value=release.override({'api':'image:a','web':'image:b','worker':'image:c'})
        self.assertIn('worker:\n    image: image:c\n    build: !reset null',value)
        self.assertIn('setup:\n    image: image:a',value)
        self.assertNotIn('seed',value)

    def test_failed_migration_rolls_back_and_removes_private_environment(self):
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)
            manifest={'status':'prepared','checksums':{},'image':'new','commit':'a'*40,
                      'previous_ids':{'api':'old-api','web':'old-web','worker':'old-worker'}}
            (folder/'acceptance.json').write_text(json.dumps({'image_id':'new-id','critical_passed':True}))
            def inspect(name):
                if name=='new': return {'Id':'new-id'}
                role=name.split('-')[1]
                return {'Image':'old-'+role,'Config':{'Env':['TEST_SECRET=private']},'NetworkSettings':{'Networks':{'test':{}}}}
            with patch.object(release,'inspect',side_effect=inspect), patch.object(release,'profiles',return_value={'count':3}), \
                 patch.object(release,'capture',return_value=json.dumps({'commit':'a'*40,'dirty':False}).encode()), \
                 patch.object(release,'run',side_effect=RuntimeError('migration failed')), patch.object(release,'restore') as restore:
                with self.assertRaisesRegex(RuntimeError,'migration failed'):
                    release.deploy(SimpleNamespace(id='test'),folder,manifest)
                restore.assert_called_once_with(folder,manifest)
            self.assertFalse((folder/'migration.private.env').exists())

    def test_unaccepted_image_never_migrates(self):
        with tempfile.TemporaryDirectory() as d:
            folder=Path(d)
            (folder/'acceptance.json').write_text(json.dumps({'image_id':'other','critical_passed':True}))
            manifest={'status':'prepared','checksums':{},'image':'new','commit':'a'*40,'previous_ids':{}}
            with patch.object(release,'inspect',return_value={'Id':'new-id'}), \
                 patch.object(release,'capture',return_value=json.dumps({'commit':'a'*40,'dirty':False}).encode()), patch.object(release,'run') as run:
                with self.assertRaisesRegex(RuntimeError,'not passed'):
                    release.deploy(SimpleNamespace(id='test'),folder,manifest)
                run.assert_not_called()

    def test_dirty_or_wrong_commit_never_migrates(self):
        for info in ({'commit':'b'*40,'dirty':False},{'commit':'a'*40,'dirty':True}):
            with tempfile.TemporaryDirectory() as d, patch.object(release,'inspect',return_value={'Id':'new-id'}), \
                 patch.object(release,'capture',return_value=json.dumps(info).encode()), patch.object(release,'run') as run:
                with self.assertRaisesRegex(RuntimeError,'clean Git'):
                    release.deploy(SimpleNamespace(id='test'),Path(d),{'status':'prepared','checksums':{},'image':'new','commit':'a'*40})
                run.assert_not_called()


if __name__=='__main__': unittest.main()
