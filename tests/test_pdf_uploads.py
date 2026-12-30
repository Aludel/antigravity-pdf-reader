"""Import publication on volumes which cannot hard-link a completed PDF."""
import base64
import errno
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pymupdf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
import pdf_store


NOT_SUPPORTED = getattr(errno, "EOPNOTSUPP", getattr(errno, "ENOTSUP", errno.EINVAL))

class TestUploadPublication(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory(prefix="reader-import-")
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        environ = patch.dict(os.environ, {"PDF_READER_NOTES_DIR": str(self.root / "notes"),
                                          "PDF_READER_RUN_DIR": str(self.root / "run")})
        environ.start()
        self.addCleanup(pdf_store.refresh_paths)
        self.addCleanup(environ.stop)
        pdf_store.refresh_paths()
        pdf_store.RUN_DIR.mkdir()
        self.source = pdf_store.RUN_DIR / "finished-upload.pdf"
        self.incoming = self.pdf_bytes("Incoming PDF fixture")
        self.existing = self.pdf_bytes("Competing PDF fixture")
        self.source.write_bytes(self.incoming)

    @staticmethod
    def pdf_bytes(text):
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((72, 90), text)
            return pdf.tobytes()

    def upload(self, name="Book.pdf", *, chunks=True):
        if chunks:
            return pdf_store._dispatch_rpc("save_upload", {"name": name, "temp_path": str(self.source)})
        return pdf_store._dispatch_rpc("save_upload", {"name": name, "data_base64": base64.b64encode(self.incoming).decode()})

    def assert_pdf(self, result):
        path = Path(result["savedAs"])
        self.assertEqual(path, Path(result["doc"]["path"]))
        self.assertEqual(path, path.resolve())
        self.assertEqual(path.read_bytes(), self.incoming)
        with pymupdf.open(path) as pdf:
            self.assertIn("Incoming PDF fixture", pdf[0].get_text())
        self.assertEqual(pdf_store.get_doc(result["doc"]["id"])["path"], str(path.resolve()))
        return path

    def stages(self):
        return list(pdf_store.IMPORT_DIR.glob(".pdf-reader-import-*"))

    @staticmethod
    def mock_publish_links(effect):
        original = os.link

        def link(src, target, *args, **kwargs):
            dest = Path(target)
            if dest.parent == pdf_store.IMPORT_DIR and dest.suffix == ".pdf":
                return effect(Path(src), dest)
            return original(src, target, *args, **kwargs)

        return patch.object(pdf_store.os, "link", side_effect=link)

    def test_symlinked_library_returns_registered_path_without_changing_configured_root(self):
        library = self.root.resolve() / "library"
        library.mkdir()
        alias = self.root.resolve() / "library link"
        try:
            alias.symlink_to(library, target_is_directory=True)
        except (OSError, NotImplementedError) as exc:
            self.skipTest(f"directory symlinks unavailable: {exc}")
        os.environ["PDF_READER_NOTES_DIR"] = str(alias)
        pdf_store.refresh_paths()
        configured = alias / "Imported PDFs"
        configured.mkdir()
        original = configured / "Book.pdf"
        original.write_bytes(self.existing)

        result = self.upload()
        expected = library / "Imported PDFs" / "Book (2).pdf"
        self.assertEqual(self.assert_pdf(result), expected)
        retry = self.upload(chunks=False)
        self.assertEqual(self.assert_pdf(retry), expected)
        self.assertEqual(retry["doc"]["id"], result["doc"]["id"])
        self.assertEqual(pdf_store._dispatch_rpc("list_docs", {})["notesRoot"], str(alias))
        self.assertEqual(pdf_store.IMPORT_DIR, configured)
        self.assertEqual(original.read_bytes(), self.existing)
        self.assertFalse(self.source.exists())
        self.assertEqual(self.stages(), [])

    def test_cross_volume_retries_link_only_with_local_completed_copy(self):
        actual_link = os.link
        copies = []

        def link(source, target):
            if source == self.source.resolve():
                raise OSError(errno.EXDEV, "test cross-device link")
            copies.append(Path(source))
            self.assertEqual(source.read_bytes(), self.incoming)
            return actual_link(source, target)

        with self.mock_publish_links(link):
            result = self.upload()
        self.assertEqual(len(copies), 1)
        self.assertEqual(self.assert_pdf(result), pdf_store.IMPORT_DIR.resolve() / "Book.pdf")
        self.assertFalse(self.source.exists())
        self.assertEqual(self.stages(), [])

    def test_native_no_replace_preserves_file_created_at_publication(self):
        real_rename = pdf_store._rename_upload_exclusive
        probe = self.root / "native-probe"
        probe.write_bytes(b"fixture")
        try:
            real_rename(probe, probe.with_suffix(".mv"))
        except OSError as exc:
            if exc.errno in pdf_store._UPLOAD_FALLBACK_ERRORS:
                self.skipTest("no native no-replace support on this test volume")
            raise
        for index, code in enumerate((NOT_SUPPORTED, errno.EPERM)):
            with self.subTest(link_errno=code):
                name = f"Book {index}.pdf"
                chosen = pdf_store.IMPORT_DIR / name
                self.source.write_bytes(self.incoming)
                attempts = []

                def rename(staged, target):
                    attempts.append(target)
                    self.assertEqual(staged.read_bytes(), self.incoming)
                    if target == chosen:
                        with chosen.open("xb") as other:
                            other.write(self.existing)
                    return real_rename(staged, target)

                def no_link(src, target):
                    raise OSError(code, "test link unavailable")

                with (self.mock_publish_links(no_link),
                      patch.object(pdf_store, "_rename_upload_exclusive", side_effect=rename)):
                    result = self.upload(name, chunks=index == 0)
                self.assertEqual(chosen.read_bytes(), self.existing)
                expected = chosen.with_name(f"Book {index} (2).pdf")
                self.assertEqual(attempts, [chosen, expected])
                self.assertEqual(self.assert_pdf(result), expected.parent.resolve() / expected.name)
                self.assertEqual(self.stages(), [])
                self.assertEqual(list(pdf_store.IMPORT_DIR.glob(".upload-*.tmp")), [])

    def test_portable_fallback_keeps_complete_private_copy_and_reuses_it(self):
        public = pdf_store.IMPORT_DIR / "Book.pdf"
        actual_copy = pdf_store._copy_upload

        def copy(src, out, size, fp):
            self.assertEqual(list(pdf_store.IMPORT_DIR.glob("*.pdf")), [])
            actual_copy(src, out, size, fp)

        def unavailable_rename(staged, target):
            self.assertEqual(target, public)
            self.assertEqual(staged.read_bytes(), self.incoming)
            raise OSError(NOT_SUPPORTED, "test no exclusive move")

        def link(source, target):
            code = errno.EXDEV if source == self.source.resolve() else errno.EPERM
            raise OSError(code, "test no hardlinks")

        with (self.mock_publish_links(link),
              patch.object(pdf_store, "_copy_upload", side_effect=copy) as copied,
              patch.object(pdf_store, "_rename_upload_exclusive", side_effect=unavailable_rename)):
            result = self.upload()
            path = self.assert_pdf(result)
            self.assertEqual(path.parent.parent, pdf_store.IMPORT_DIR.resolve())
            self.assertEqual(path.name, public.name)
            self.assertFalse(public.exists())
            self.assertFalse(self.source.exists())
            retried = self.upload(chunks=False)
            self.assertEqual(retried["savedAs"], result["savedAs"])
            self.assertEqual(retried["doc"]["id"], result["doc"]["id"])
            self.assertEqual(copied.call_count, 1)
        self.assertEqual(self.stages(), [pdf_store.IMPORT_DIR / path.parent.name])
        self.assertEqual(list(pdf_store.IMPORT_DIR.glob(".upload-*.tmp")), [])

    def test_portable_fallback_never_touches_a_new_public_destination(self):
        public = pdf_store.IMPORT_DIR / "Book.pdf"

        def no_link(src, target):
            raise OSError(errno.EPERM, "test link unavailable")

        def competing_writer(staged, target):
            self.assertEqual(target, public)
            self.assertEqual(staged.read_bytes(), self.incoming)
            with target.open("xb") as other:
                other.write(self.existing)
            raise OSError(NOT_SUPPORTED, "test native move unavailable")

        with (self.mock_publish_links(no_link),
              patch.object(pdf_store, "_rename_upload_exclusive", side_effect=competing_writer)):
            result = self.upload()
        self.assertEqual(public.read_bytes(), self.existing)
        self.assertNotEqual(self.assert_pdf(result), public.parent.resolve() / public.name)
        self.assertFalse(self.source.exists())

    def test_failed_copy_and_failed_registration_remove_private_stages(self):
        public = pdf_store.IMPORT_DIR / "Book.pdf"
        failure = pdf_store.PdfError("test library rejected the import")

        def short_copy(src, out, size, fp):
            out.write(self.incoming[:16])
            self.assertFalse(public.exists())
            raise OSError(errno.ENOSPC, "test disk filled")

        def no_link(src, target):
            raise OSError(errno.EPERM, "test link unavailable")

        with self.mock_publish_links(no_link):
            with patch.object(pdf_store, "_copy_upload", side_effect=short_copy):
                with self.assertRaises(pdf_store.PdfError):
                    self.upload()
            self.assertEqual(self.stages(), [])
            self.assertEqual(self.source.read_bytes(), self.incoming)
            self.assertFalse(public.exists())
            with (patch.object(pdf_store, "_rename_upload_exclusive", side_effect=OSError(NOT_SUPPORTED, "test native move unavailable")),
                  patch.object(pdf_store, "register_doc", side_effect=failure)):
                with self.assertRaisesRegex(pdf_store.PdfError, "library rejected"):
                    self.upload()
        self.assertEqual(self.stages(), [])
        self.assertFalse(public.exists())
        self.assertEqual(self.source.read_bytes(), self.incoming)


    def test_unconfirmed_return_keeps_a_committed_private_copy(self):
        actual_register = pdf_store.register_doc

        def no_link(src, target):
            raise OSError(errno.EPERM, "test link unavailable")

        def disappear_after_commit(path, **fields):
            actual_register(path, **fields)
            raise RuntimeError("test interruption after commit")

        with (self.mock_publish_links(no_link),
              patch.object(pdf_store, "_rename_upload_exclusive", side_effect=OSError(NOT_SUPPORTED, "test native move unavailable"))):
            with patch.object(pdf_store, "register_doc", side_effect=disappear_after_commit):
                with self.assertRaisesRegex(RuntimeError, "interruption after commit"):
                    self.upload()
            stage, = self.stages()
            result = self.upload()
        self.assertEqual(self.assert_pdf(result), stage.resolve() / "Book.pdf")
        self.assertEqual(self.stages(), [stage])
