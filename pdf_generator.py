#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PDF Generator - Standalone module for generating PDFs from image folders
"""

import io
import os
import re
from pathlib import Path
from typing import List, Tuple
from PIL import Image
from loguru import logger

from cancellation import TaskCancelled

class PDFGenerator:
    """Standalone PDF generator for image folders"""
    
    def generate_pdf_from_folder(self, folder_path: str, output_path: str = None, 
                                file_extensions: List[str] = None, 
                                sort_by_name: bool = True, progress_callback=None,
                                author: str = None) -> bool:
        """
        Generate PDF from images in a folder
        
        Args:
            folder_path: Path to folder containing images
            output_path: Output PDF path (optional, defaults to folder_name.pdf)
            file_extensions: List of file extensions to include
            sort_by_name: Whether to sort files by name
            author: Author information to add to PDF metadata
            
        Returns:
            True if successful, False otherwise
        """
        if file_extensions is None:
            file_extensions = ['jpg', 'jpeg', 'png', 'webp']
        
        folder = Path(folder_path)
        if not folder.exists():
            logger.error(f"Folder {folder_path} does not exist")
            return False
        
        # Get all image files
        image_files = []
        for ext in file_extensions:
            # Get both lowercase and uppercase extensions
            image_files.extend(folder.glob(f"*.{ext}"))
            image_files.extend(folder.glob(f"*.{ext.upper()}"))
        
        # Remove duplicates (same file with different case extensions)
        unique_files = []
        seen_names = set()
        for file_path in image_files:
            if file_path.name not in seen_names:
                unique_files.append(file_path)
                seen_names.add(file_path.name)
        
        image_files = unique_files
        
        if not image_files:
            logger.error(f"No image files found in {folder_path}")
            return False
        
        # Sort files
        if sort_by_name:
            image_files.sort(key=lambda x: self._natural_sort_key(x.name))
        else:
            image_files.sort()
        
        # Set output path
        if output_path is None:
            output_path = folder / f"{folder.name}.pdf"
        else:
            # Ensure output_path is a Path object
            output_path = Path(output_path)
        
        logger.info(f"Generating PDF from {len(image_files)} images")
        logger.info(f"Output: {output_path}")
        if author:
            logger.info(f"Author: {author}")
        
        if progress_callback:
            progress_callback(50, f"Preparing {len(image_files)} images...")

        try:
            success = self._create_pdf_streaming(image_files, output_path, progress_callback, author)
            if success:
                logger.info(f"✅ PDF generated successfully: {output_path}")
                if progress_callback:
                    progress_callback(100, "PDF generation completed!")
            else:
                logger.error(f"❌ Failed to generate PDF: {output_path}")
                if progress_callback:
                    progress_callback(0, "PDF generation failed!")
            return success
        except TaskCancelled:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to generate PDF: {e}")
            if progress_callback:
                progress_callback(0, f"Error: {str(e)}")
            return False
    
    @staticmethod
    def _pdf_text_string(value: str) -> bytes:
        """Encode a PDF text string as literal UTF-16BE bytes (with BOM)."""
        raw = b"\xfe\xff" + str(value).encode("utf-16-be", errors="replace")
        out = bytearray(b"(")
        for byte in raw:
            if byte in (0x28, 0x29, 0x5C):  # (, ), backslash
                out.extend(b"\\" + bytes([byte]))
            elif byte in (0x0A, 0x0D):
                out.extend(f"\\{byte:03o}".encode("ascii"))
            else:
                out.append(byte)
        out.extend(b")")
        return bytes(out)

    @staticmethod
    def _jpeg_sof_info(data: bytes) -> Tuple[int, int] | None:
        """Return (width, height) for a baseline/progressive 8-bit RGB JPEG.

        Returns None for CMYK, grayscale or 16-bit JPEGs so the caller can
        transcode them safely via Pillow. Streams are never decoded here.
        """
        if len(data) < 4 or data[:2] != b"\xff\xd8":
            return None
        pos = 2
        size = len(data)
        while pos + 4 <= size:
            if data[pos] != 0xFF:
                pos += 1
                continue
            while pos < size and data[pos] == 0xFF:
                pos += 1
            if pos >= size:
                break
            marker = data[pos]
            pos += 1
            if marker in (0x01, 0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
                continue
            if pos + 2 > size:
                break
            seg_len = int.from_bytes(data[pos:pos + 2], "big")
            if seg_len < 2 or pos + seg_len > size:
                break
            if marker in (0xC0, 0xC1, 0xC2) and seg_len >= 9:
                precision = data[pos + 2]
                height = int.from_bytes(data[pos + 3:pos + 5], "big")
                width = int.from_bytes(data[pos + 5:pos + 7], "big")
                components = data[pos + 7]
                if precision == 8 and components == 3 and width > 0 and height > 0:
                    return width, height
                return None
            if marker == 0xDA:  # Start of scan: no more header segments
                break
            pos += seg_len
        return None

    def _page_jpeg_bytes(self, image_file: Path) -> Tuple[bytes, int, int]:
        """Return (jpeg_bytes, width, height), reading raw JPEGs without decoding."""
        raw = image_file.read_bytes()
        info = self._jpeg_sof_info(raw)
        if info is not None:
            return raw, info[0], info[1]
        # Non-JPEG / CMYK / unusual JPEG: convert one page at a time and release.
        with Image.open(io.BytesIO(raw)) as opened:
            rgb = opened if opened.mode == "RGB" else opened.convert("RGB")
            try:
                buffer = io.BytesIO()
                rgb.save(buffer, "JPEG", quality=92)
                width, height = rgb.size
            finally:
                if rgb is not opened:
                    rgb.close()
        return buffer.getvalue(), width, height

    def _create_pdf_streaming(self, image_files: List[Path], output_path: Path,
                             progress_callback=None, author: str = None) -> bool:
        """Stream pages into a PDF one at a time with O(single page) peak memory.

        JPEG pages are embedded byte-for-byte with DCTDecode (no lossy Pillow
        re-compression); other formats are encoded one page at a time. Output is
        written to a sibling .part file and atomically renamed on completion.
        """
        tmp_path = output_path.with_name(f".{output_path.name}.{os.getpid()}.part")
        offsets: dict[int, int] = {}
        pos = 0
        total = len(image_files)
        # Objects: 1=Catalog, 2=Pages, 3=Info; each page i uses 4+3i, 5+3i, 6+3i.
        obj_size = 4 + 3 * total
        kids = " ".join(f"{4 + 3 * i} 0 R" for i in range(total))

        try:
            with open(tmp_path, "wb") as out:
                def write(data: bytes) -> None:
                    nonlocal pos
                    out.write(data)
                    pos += len(data)

                def begin_obj(num: int) -> None:
                    offsets[num] = pos
                    write(f"{num} 0 obj\n".encode("ascii"))

                write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
                begin_obj(1)
                write(b"<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
                begin_obj(2)
                write(f"<< /Type /Pages /Kids [{kids}] /Count {total} >>\nendobj\n".encode("ascii"))
                begin_obj(3)
                info = (
                    b"<< /Producer " + self._pdf_text_string("Manga Desk Streaming PDF")
                    + b" /Creator " + self._pdf_text_string("Manga Desk")
                )
                if author:
                    info += b" /Author " + self._pdf_text_string(author)
                write(info + b" >>\nendobj\n")

                for i, image_file in enumerate(image_files):
                    if progress_callback:
                        progress = 50 + ((i + 1) / total) * 48
                        progress_callback(progress, f"Processing image {i + 1}/{total}...")
                    jpeg_bytes, width, height = self._page_jpeg_bytes(image_file)
                    page_id = 4 + 3 * i
                    img_id = page_id + 1
                    content_id = page_id + 2

                    begin_obj(page_id)
                    write(
                        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] "
                        f"/Resources << /XObject << /X1 {img_id} 0 R >> >> "
                        f"/Contents {content_id} 0 R >>\nendobj\n".encode("ascii")
                    )
                    begin_obj(img_id)
                    write(
                        f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} "
                        f"/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode "
                        f"/Length {len(jpeg_bytes)} >>\nstream\n".encode("ascii")
                    )
                    write(jpeg_bytes)
                    del jpeg_bytes
                    write(b"\nendstream\nendobj\n")

                    stream_body = f"q\n{width} 0 0 {height} 0 0 cm\n/X1 Do\nQ\n".encode("ascii")
                    begin_obj(content_id)
                    write(f"<< /Length {len(stream_body)} >>\nstream\n".encode("ascii"))
                    write(stream_body)
                    write(b"endstream\nendobj\n")

                if progress_callback:
                    progress_callback(99, "Finalizing PDF index...")
                xref_pos = pos
                write(f"xref\n0 {obj_size}\n0000000000 65535 f \n".encode("ascii"))
                for num in range(1, obj_size):
                    write(f"{offsets[num]:010d} 00000 n \n".encode("ascii"))
                write(
                    f"trailer\n<< /Size {obj_size} /Root 1 0 R /Info 3 0 R >>\n"
                    f"startxref\n{xref_pos}\n%%EOF\n".encode("ascii")
                )

            os.replace(tmp_path, output_path)
            logger.info(f"✅ PDF generated via streaming writer: {output_path}")
            return True

        except TaskCancelled:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to create PDF: {e}")
            return False
        finally:
            try:
                if tmp_path.exists():
                    tmp_path.unlink()
            except OSError:
                pass
    
    def _natural_sort_key(self, text: str) -> List[Tuple[int, str]]:
        """Natural sort key for file names"""
        def convert(text):
            return int(text) if text.isdigit() else text.lower()
        
        alphanum_key = lambda key: [convert(c) for c in re.split('([0-9]+)', key)]
        return alphanum_key(text)
    
    def get_image_info(self, folder_path: str, file_extensions: List[str] = None) -> dict:
        """
        Get information about images in a folder
        
        Args:
            folder_path: Path to folder
            file_extensions: List of file extensions to check
            
        Returns:
            Dictionary with image information
        """
        if file_extensions is None:
            file_extensions = ['jpg', 'jpeg', 'png', 'webp']
        
        folder = Path(folder_path)
        if not folder.exists():
            return {"error": "Folder does not exist"}
        
        image_files = []
        total_size = 0
        
        for ext in file_extensions:
            for file_path in folder.glob(f"*.{ext}"):
                image_files.append(file_path)
                total_size += file_path.stat().st_size
            for file_path in folder.glob(f"*.{ext.upper()}"):
                image_files.append(file_path)
                total_size += file_path.stat().st_size
        
        # Remove duplicates
        image_files = list(set(image_files))
        image_files.sort(key=lambda x: self._natural_sort_key(x.name))
        
        return {
            "folder_path": str(folder),
            "total_images": len(image_files),
            "total_size_mb": round(total_size / (1024 * 1024), 2),
            "file_extensions": list(set([f.suffix.lower() for f in image_files])),
            "image_files": [f.name for f in image_files]
        }
    

