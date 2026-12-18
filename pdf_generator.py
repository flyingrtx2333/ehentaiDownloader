#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
PDF Generator - Standalone module for generating PDFs from image folders
"""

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
            progress_callback(50, f"Processing {len(image_files)} images...")
        
        try:
            success = self._create_pdf_with_pillow(image_files, output_path, progress_callback, author)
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
    
    def _create_pdf_with_pillow(self, image_files: List[Path], output_path: Path, progress_callback=None, author: str = None) -> bool:
        """Create PDF using Pillow with author metadata"""
        try:
            # Check if output file exists and remove it to avoid appending
            if output_path.exists():
                logger.info(f"Removing existing PDF file: {output_path}")
                output_path.unlink()
            
            # Open first image
            output_image = Image.open(image_files[0])
            if output_image.mode != "RGB":
                output_image = output_image.convert("RGB")
            sources = []
            
            # Process remaining images
            for i, image_file in enumerate(image_files[1:], 1):
                if progress_callback:
                    progress = 50 + (i / len(image_files)) * 50  # 50-100%
                    progress_callback(progress, f"Processing image {i}/{len(image_files)}...")
                
                img = Image.open(image_file)
                if img.mode != "RGB":
                    img = img.convert("RGB")
                sources.append(img)
            
            # Save PDF
            if progress_callback:
                progress_callback(90, "Saving PDF...")
            
            # Prepare PDF info with author metadata. Pillow reads lowercase keys.
            pdf_info = {}
            if author:
                pdf_info['author'] = author
                pdf_info['creator'] = 'Manga Downloader'
                pdf_info['producer'] = 'Pillow PDF Generator'
            
            output_image.save(str(output_path), "PDF", save_all=True, append_images=sources, **pdf_info)
            logger.info(f"✅ PDF generated successfully with Pillow: {output_path}")
            return True
            
        except TaskCancelled:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to create PDF with Pillow: {e}")
            return False
    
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
    

