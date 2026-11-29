#!/usr/bin/env python3
"""Check repository links, Office packages, and excluded operational file paths.

Uses tracked files in a Git checkout, or files in an exported source directory.
Checks inline/reference Markdown destinations and ordinary heading/custom anchors.
Does not fetch external URLs, recalculate formulas, or certify content/privacy.
"""

import argparse
import html
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import unicodedata
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET
from zipfile import BadZipFile, ZipFile


SKIP_DIRECTORIES = {
    ".git", ".cache", ".venv", "venv", "node_modules", "dist", "build",
    "coverage", "__pycache__", ".pytest_cache", ".mypy_cache", ".wrangler",
}
PRIVATE_DIRECTORIES = {"secrets", "logs", "backups", "exports", ".wrangler", ".terraform"}
PRIVATE_SUFFIXES = {".pem", ".key", ".p12", ".pfx", ".db", ".sqlite", ".sqlite3", ".log"}
OFFICE_PARTS = {".docx": "word/document.xml", ".xlsx": "xl/workbook.xml"}
SHEET_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
DESTINATION = r"(<[^>\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^()\\])*\))*)"
INLINE_LINK = re.compile(r"!?\[[^]\n]*\]\(\s*" + DESTINATION)
REFERENCE = re.compile(r"^ {0,3}\[[^]\n]+\]:\s*" + DESTINATION, re.MULTILINE)


def project_files(root):
    """Validate all tracked files; omit generated runtime state in source exports.

    The Git-index path intentionally ignores SKIP_DIRECTORIES: accidentally
    committed runtime databases or credentials must still fail validation.
    """
    try:
        result = subprocess.run(
            ["git", "-C", str(root), "ls-files", "--cached", "-z"],
            capture_output=True, check=False, timeout=10,
        )
    except FileNotFoundError:
        result = None
    if result is not None and result.returncode == 0:
        return sorted({Path(os.fsdecode(name)) for name in result.stdout.split(b"\0") if name})
    if (root / ".git").exists():
        raise ValueError("cannot read the Git file index")
    files = []
    for directory, folders, names in os.walk(root):
        folders[:] = sorted(set(folders) - SKIP_DIRECTORIES)
        files.extend((Path(directory) / name).relative_to(root) for name in names)
    return sorted(files)


def private_path(path):
    name = path.name.lower()
    if any(part.lower() in PRIVATE_DIRECTORIES for part in path.parts):
        return True
    if name in {".env.example", ".dev.vars.example"}:
        return False
    return (
        name in {".env", ".dev.vars", ".netrc", "id_rsa", "id_ed25519"}
        or (name.startswith(".santa-") and name.endswith(".private.json"))
        or name.startswith((".env.", ".dev.vars."))
        or path.suffix.lower() in PRIVATE_SUFFIXES
        or ".tfstate" in name
        or path.suffix.lower() in {".docm", ".xlsm", ".xlam"}
    )


def prose(text):
    """Remove comments and fenced examples while preserving source line numbers."""
    text = re.sub(r"<!--[\s\S]*?-->", lambda m: "\n" * m[0].count("\n"), text)
    lines, fence = [], None
    for line in text.splitlines():
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
        if fence:
            if re.fullmatch(r" {0,3}" + re.escape(fence[0]) + "{" + str(len(fence)) + r",}\s*", line):
                fence = None
            lines.append("")
        elif marker:
            fence = marker[1]
            lines.append("")
        else:
            lines.append(line)
    return "\n".join(lines)


def anchors(text):
    found = set(re.findall(r"<(?:a|span)\b[^>]*\b(?:id|name)=[\"']([^\"']+)", text, re.I))
    lines = text.splitlines()
    for index, line in enumerate(lines):
        heading = re.match(r"^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$", line)
        title = heading[1] if heading else None
        if title is None and index and re.fullmatch(r" {0,3}(?:=+|-+)\s*", line):
            title = lines[index - 1].strip()
        if not title:
            continue
        title = re.sub(r"!?\[([^]]+)\]\([^)]*\)", r"\1", title)
        title = html.unescape(re.sub(r"<[^>]+>", "", title)).lower()
        title = re.sub(r"(?<!\w)(_+)(.+?)\1(?!\w)", r"\2", title)
        slug = "".join(
            c for c in title
            if c in " -_" or unicodedata.category(c)[0] in "LNM"
        ).replace(" ", "-")
        candidate, count = slug, 0
        while candidate in found:
            count += 1
            candidate = f"{slug}-{count}"
        found.add(candidate)
    return found


def check_markdown(root, path, content, documents, available):
    errors = []
    without_code = re.sub(r"(`+).*?\1", lambda m: " " * len(m[0]), content, flags=re.S)
    for pattern in (INLINE_LINK, REFERENCE):
        for match in pattern.finditer(without_code):
            destination = html.unescape(match[1].strip("<>"))
            destination = re.sub(r"\\([!\"#$%&'()*+,\-./:;<=>?@\[\]\\^_`{|}~])", r"\1", destination)
            link = urlsplit(destination)
            if link.scheme or link.netloc:
                continue
            target = (root if link.path.startswith("/") else (root / path).parent) / unquote(link.path).lstrip("/")
            if not link.path:
                target = root / path
            line = content.count("\n", 0, match.start()) + 1
            location = f"{path}:{line}"
            try:
                relative = target.resolve().relative_to(root)
            except ValueError:
                errors.append(f"{location}: link escapes repository: {destination}")
                continue
            if relative not in available:
                errors.append(f"{location}: missing link target: {destination}")
            elif link.fragment and relative.suffix.lower() == ".md":
                if unquote(link.fragment) not in anchors(documents.get(relative, "")):
                    errors.append(f"{location}: missing heading or anchor: {destination}")
    return errors


def check_office(root, path):
    errors = []
    try:
        with ZipFile(root / path) as archive:
            members = archive.infolist()
            names = set(archive.namelist())
            if len(members) > 2000 or sum(m.file_size for m in members) > 50 * 1024 * 1024:
                return [f"{path}: Office package exceeds validation size limits"]
            if len(names) != len(members):
                errors.append(f"{path}: duplicate ZIP member names")
            required = {"[Content_Types].xml", "_rels/.rels", OFFICE_PARTS[path.suffix.lower()]}
            if not required <= names:
                errors.append(f"{path}: missing required Office package parts")
            for member in members:
                name = member.filename
                if PurePosixPath(name).is_absolute() or ".." in PurePosixPath(name).parts:
                    errors.append(f"{path}: unsafe ZIP member path")
                if name.lower().endswith("vbaproject.bin"):
                    errors.append(f"{path}: macro content is not allowed")
                data = archive.read(member)  # Reading every member verifies its CRC.
                if name.endswith((".xml", ".rels")):
                    if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
                        errors.append(f"{path}: XML declarations are not allowed: {name}")
                        continue
                    try:
                        tree = ET.fromstring(data)
                    except ET.ParseError:
                        errors.append(f"{path}: invalid XML: {name}")
                        continue
                    if path.suffix.lower() == ".xlsx" and name.startswith("xl/worksheets/"):
                        for cell in tree.iter(SHEET_NS + "c"):
                            if cell.get("t") == "e":
                                errors.append(f"{path}: cached spreadsheet error: {name}:{cell.get('r', '?')}")
    except (BadZipFile, OSError, RuntimeError, NotImplementedError) as error:
        errors.append(f"{path}: unreadable Office package ({type(error).__name__})")
    return errors


def validate(root):
    files = project_files(root)
    errors, documents, available = [], {}, set()
    for path in files:
        absolute = root / path
        if private_path(path):
            errors.append(f"{path}: operational or credential file is excluded from the repository")
        if absolute.is_symlink() or not absolute.is_file():
            errors.append(f"{path}: expected a regular repository file")
            continue
        available.add(path)
        available.update(path.parents)
        if path.suffix.lower() == ".md":
            try:
                documents[path] = prose(absolute.read_text(encoding="utf-8"))
            except UnicodeError:
                errors.append(f"{path}: Markdown must be UTF-8")
        elif path.suffix.lower() in OFFICE_PARTS:
            errors.extend(check_office(root, path))
    for path, content in documents.items():
        errors.extend(check_markdown(root, path, content, documents, available))
    return errors, len(files), len(documents)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    root = args.root.resolve()
    if not root.is_dir():
        parser.error("root must be an existing directory")
    try:
        errors, file_count, markdown_count = validate(root)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(f"Validation could not complete: {error}", file=sys.stderr)
        return 1
    for error in errors:
        print(f"ERROR: {error}", file=sys.stderr)
    if errors:
        print(f"Validation failed with {len(errors)} error(s).", file=sys.stderr)
        return 1
    print(f"Validated {file_count} files, including {markdown_count} Markdown documents and Office packages.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
