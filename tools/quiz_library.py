"""Read the shared quiz catalog's subject and visibility settings."""
import json
import re
import unicodedata

from check_quiz import unique

SETTINGS_FILE = "quiz-library.json"
MAX_SETTINGS_BYTES = 700_000
SUBJECT_ID = re.compile(r"[a-z0-9][a-z0-9-]{0,63}")
QUIZ_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}\.json")


def parse_settings(raw):
    if raw is None:
        return {"subjects": [], "decks": {}}
    if len(raw) > MAX_SETTINGS_BYTES:
        raise ValueError(f"{SETTINGS_FILE}: catalog settings are too large.")
    data = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(data, dict) or not {"subjects", "decks"} <= set(data) <= {"subjects", "decks", "aliases"}:
        raise ValueError(f"{SETTINGS_FILE}: expected subjects and decks.")
    subjects, decks = data["subjects"], data["decks"]
    if not isinstance(subjects, list) or not isinstance(decks, dict):
        raise ValueError(f"{SETTINGS_FILE}: invalid subjects or decks.")
    ids = set()
    for subject in subjects:
        if not isinstance(subject, dict) or not {"id", "title"} <= set(subject) <= {"id", "title", "hidden"} or type(subject.get("hidden", False)) is not bool:
            raise ValueError(f"{SETTINGS_FILE}: invalid subject entry.")
        key, title = subject["id"], subject["title"]
        if not isinstance(key, str) or not SUBJECT_ID.fullmatch(key) or key in ids:
            raise ValueError(f"{SETTINGS_FILE}: invalid or repeated subject ID.")
        if not isinstance(title, str) or not title.strip() or len(title) > 100 or any(
            unicodedata.category(char) in {"Cc", "Cf"} for char in title
        ):
            raise ValueError(f"{SETTINGS_FILE}: invalid subject title.")
        ids.add(key)
    for filename, entry in decks.items():
        if filename == "catalog.json" or not QUIZ_NAME.fullmatch(filename):
            raise ValueError(f"{SETTINGS_FILE}: invalid quiz filename.")
        if (not isinstance(entry, dict) or not {"hidden"} <= set(entry) <= {"subject", "hidden", "deleted", "title"}
                or type(entry["hidden"]) is not bool or type(entry.get("deleted", False)) is not bool):
            raise ValueError(f"{SETTINGS_FILE}: invalid quiz settings.")
        title = entry.get("title")
        if "title" in entry and (not isinstance(title, str) or not title.strip() or len(title) > 160 or any(
            unicodedata.category(char) in {"Cc", "Cf"} for char in title
        )):
            raise ValueError(f"{SETTINGS_FILE}: invalid display title.")
        subject = entry.get("subject")
        if subject is not None and (not isinstance(subject, str) or subject not in ids):
            raise ValueError(f"{SETTINGS_FILE}: unknown quiz subject.")
    aliases = data.get("aliases", {})
    if not isinstance(aliases, dict) or any(
        not isinstance(new, str) or not QUIZ_NAME.fullmatch(new) or not QUIZ_NAME.fullmatch(old)
        or "catalog.json" in {old, new} or new in aliases
        for old, new in aliases.items()
    ):
        raise ValueError(f"{SETTINGS_FILE}: invalid file aliases.")
    return data


def load_settings(source):
    path = source / SETTINGS_FILE
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError(f"{SETTINGS_FILE}: expected a regular file.")
    if not path.exists():
        return parse_settings(None)
    with path.open("rb") as file:
        return parse_settings(file.read(MAX_SETTINGS_BYTES + 1))
