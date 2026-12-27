"""Exercise the publish boundary without changing the game or calling Supabase."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('prepare_pages', Path(__file__).with_name('prepare-pages.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class PublicationBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / 'scripts').mkdir()
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html']}))
        (self.root / 'index.html').write_text('<!doctype html><title>Test</title><script>const x=1;</script>')
        module.ROOT = self.root
        module.OUT = self.root / '_site'
    def tearDown(self):
        self.temp.cleanup()
    def build(self):
        with patch.object(module.subprocess, 'check_output', return_value='a'*40):
            module.validate_and_stage()
    def test_git_trust_is_limited_to_this_checkout_for_container_uid(self):
        with patch.object(module.subprocess, 'check_output', return_value='a'*40) as call:
            module.validate_and_stage()
        self.assertEqual(call.call_args.args[0], ['git','-c',f'safe.directory={self.root}','rev-parse','HEAD'])
    def test_only_explicit_runtime_files_are_published(self):
        (self.root / 'private.env').write_text('never publish')
        self.build()
        self.assertEqual({x.name for x in module.OUT.iterdir()}, {'index.html','.nojekyll','build-info.json'})
    def test_missing_linked_asset_prevents_publication(self):
        (self.root / 'index.html').write_text('<script src="missing.js"></script>')
        with self.assertRaises(ValueError): self.build()
        self.assertFalse(module.OUT.exists())
    def test_syntax_error_prevents_publication(self):
        (self.root / 'index.html').write_text('<script>const x = ;</script>')
        with self.assertRaises(module.subprocess.CalledProcessError): self.build()
        self.assertFalse(module.OUT.exists())
    def test_invalid_importmap_prevents_publication(self):
        (self.root / 'index.html').write_text('<script type="importmap">{oops}</script>')
        with self.assertRaises(json.JSONDecodeError): self.build()
        self.assertFalse(module.OUT.exists())
    def test_private_file_is_not_allowed_in_manifest(self):
        (self.root / 'scripts/pages-files.json').write_text(json.dumps({'required':['index.html','.env']}))
        (self.root / '.env').write_text('secret')
        with self.assertRaises(ValueError): self.build()
    def test_secret_marker_prevents_publication(self):
        (self.root / 'index.html').write_text('<script>const key="sb_secret_test";</script>')
        with self.assertRaises(ValueError): self.build()

    def assert_stage_failure_has_no_receipt(self, action):
        real_copy = module.shutil.copyfile
        def copyfile(src,dest):
            result = real_copy(src,dest)
            if src.name == 'index.html':
                action(src,dest)
            return result
        with patch.object(module.shutil,'copyfile',side_effect=copyfile):
            with self.assertRaises((ValueError,OSError)):
                self.build()
        self.assertFalse((module.OUT/'build-info.json').exists())
        self.assertFalse((module.OUT/'.nojekyll').exists())
    def test_staged_bytes_mismatch_prevents_receipt(self):
        self.assert_stage_failure_has_no_receipt(lambda src,dest: dest.write_bytes(dest.read_bytes().replace(b'Test',b'Fail')))
    def test_source_changes_after_copy_prevent_receipt(self):
        self.assert_stage_failure_has_no_receipt(lambda src,dest: src.write_bytes(src.read_bytes().replace(b'Test',b'Fail')))
    def test_missing_staged_file_prevents_receipt(self):
        self.assert_stage_failure_has_no_receipt(lambda src,dest: dest.rename(dest.with_name('other.html')))
    def test_staged_read_failure_prevents_receipt(self):
        real_read = Path.read_bytes
        def read_bytes(path):
            if path == module.OUT/'index.html':
                raise OSError('anonymous staged read failure')
            return real_read(path)
        with patch.object(Path,'read_bytes',read_bytes):
            with self.assertRaises(OSError):
                self.build()
        self.assertFalse((module.OUT/'build-info.json').exists())
        self.assertFalse((module.OUT/'.nojekyll').exists())
    def test_receipt_hashes_staged_bytes(self):
        import hashlib
        self.build()
        receipt = json.loads((module.OUT/'build-info.json').read_text())
        self.assertEqual(receipt['commit'],'a'*40)
        self.assertEqual(receipt['files'],{'index.html':hashlib.sha256((module.OUT/'index.html').read_bytes()).hexdigest()})

if __name__ == '__main__':
    unittest.main()
