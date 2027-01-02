"""Validate quiz files and assemble the static website."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from shutil import copyfile
import sys
from urllib.parse import urlsplit
from unicodedata import normalize

from check_quiz import check, unique
from PIL import Image
from quiz_library import load_settings

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 20 * 1024 * 1024
MAX_QUESTIONS = 3000
Image.MAX_IMAGE_PIXELS = 16_000_000


def subject_key(title):
    return " ".join(normalize("NFKC", title).casefold().split())


def build(destination, submit_api_url, source=ROOT):
    if not __debug__:
        raise ValueError("Run this script without Python -O.")
    if submit_api_url:
        endpoint = urlsplit(submit_api_url)
        loopback = endpoint.hostname in {"localhost", "127.0.0.1", "::1"}
        if (not endpoint.hostname or endpoint.username or endpoint.password
                or endpoint.query or endpoint.fragment or endpoint.path != "/submit"
                or not (endpoint.scheme == "https" or (endpoint.scheme == "http" and loopback))):
            raise ValueError("SUBMIT_API_URL must be an HTTPS URL ending in /submit (HTTP only on localhost).")
    site = source / "site"
    source_bank = source / "quiz-bank"
    if site.is_symlink() or not site.is_dir():
        raise ValueError(f"{site}: expected a real directory.")
    if source_bank.is_symlink() or (source_bank.exists() and not source_bank.is_dir()):
        raise ValueError(f"{source_bank}: expected a real directory.")

    site_files = [site / name for name in ("index.html", "catalog.js", "quiz-schema.js", "submission.js", "quiz-mau.json", "presence.js", "theme-palettes.js")]
    site_files.extend((source / "tn.md", source / "tools" / "check_quiz.py"))
    for path in site_files:
        if path.is_symlink()or not path.is_file():
            raise ValueError(f"{path}: expected a regular file.")

    settings = load_settings(source)
    subjects = {item["id"]: item for item in settings["subjects"]}
    subject_names = {subject_key(item["title"]): item["id"] for item in reversed(settings["subjects"])}
    entries = []
    for path in sorted(source_bank.glob("*.json")):
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"{path.name}: expected a regular JSON file.")
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}\.json", path.name):
            raise ValueError(f"{path.name}: use letters a-z, digits, - or _.")
        if path.name == "catalog.json":
            raise ValueError("catalog.json is reserved.")
        if path.stat().st_size > MAX_BYTES:
            raise ValueError(f"{path.name}: maximum file size is 20 MiB.")
        raw = path.read_bytes()
        quiz = json.loads(raw, object_pairs_hook=unique)
        if not isinstance(quiz, dict) or not isinstance(quiz.get("questions"), list):
            raise ValueError(f"{path.name}: expected a questions array.")
        count = len(quiz["questions"])
        if not 1 <= count <= MAX_QUESTIONS:
            raise ValueError(f"{path.name}: expected 1–{MAX_QUESTIONS} questions.")
        try:
            check(path, count, "CONVERT", True)
        except Exception as exc:
            raise ValueError(f"{path.name}: quiz validation failed ({exc}).") from exc
        for number, question in enumerate(quiz["questions"], 1):
            for item in question["blocks"]:
                if item["k"] == "img" and not item["v"].startswith(("@asset:", "data:image/")):
                    raise ValueError(f"{path.name}, question {number}: embed the image in the JSON.")
        entry = settings["decks"].get(path.name, {})
        if not entry.get("hidden") and not entry.get("deleted"):
            subject = entry.get("subject", quiz.get("subject"))
            if "subject" not in entry and subject not in subjects and quiz.get("subjectTitle"):
                title = " ".join(quiz["subjectTitle"].split())
                key = subject_key(title)
                subject = subject_names.get(key)
                if subject is None:
                    stem = "user-subject-" + sha256(key.encode("utf-8")).hexdigest()[:32]
                    subject = stem
                    suffix = 0
                    while subject in subjects:
                        suffix += 1
                        subject = f"{stem}-{suffix}"
                    subjects[subject] = {"id": subject, "title": title, "proposed": True}
                    subject_names[key] = subject
            if subjects.get(subject, {}).get("hidden"):
                continue
            entries.append((path, {"file": path.name, "title": entry.get("title", quiz["title"]), "count": count,
                                  "subject": subject if subject in subjects else None, "credit": quiz.get("credit", ""),
                                  "revision": sha256(raw).hexdigest()[:16]}))

    destination.mkdir(parents=True, exist_ok=False)
    bank = destination / "quiz-bank"
    bank.mkdir()
    for path in site_files:
        copyfile(path, destination / path.name)
    (destination / "submit-config.js").write_text(
        "export const SUBMIT_API_URL = " + json.dumps(submit_api_url) + ";\n", encoding="utf-8"
    )
    for path, item in entries:
        copyfile(path, bank / item["file"])
    manifest = {"subjects": [subject for subject in subjects.values() if not subject.get("hidden")], "quizzes": [item for _, item in entries]}
    (bank / "catalog.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Built {destination} with {len(entries)} quiz packs.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "_site")
    parser.add_argument("--source", type=Path, default=ROOT, help="Checkout containing site/ and quiz-bank/.")
    parser.add_argument("--submit-api-url", default=os.getenv("SUBMIT_API_URL", ""))
    args = parser.parse_args()
    try:
        build(args.output, args.submit_api_url, args.source)
    except (OSError, ValueError, AssertionError) as exc:
        sys.exit(str(exc))
