"""Publish verified Worker PRs using trusted code and allowlisted JSON files."""
import base64
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from build import MAX_QUESTIONS
from check_quiz import check, unique
from quiz_library import MAX_SETTINGS_BYTES, SETTINGS_FILE, parse_settings
from validate_pr import SUBMISSION_PREFIX, SUBMISSION_STEM

MAX_UPLOAD = 20_000_000
SHA = re.compile(r"[a-f0-9]{40}")
UUID = r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"
ADMIN_BRANCH = re.compile(r"quiz-admin-auto/" + UUID)
ADMIN_UPLOAD = re.compile(r"quiz-bank/de-" + UUID + r"\.json")
QUIZ_RENAME_SOURCE = re.compile(r"quiz-bank/[a-z0-9][a-z0-9_-]{0,63}\.json")
QUIZ_RENAME_DESTINATION = re.compile(r"quiz-bank/[a-z0-9][a-z0-9-]{0,63}\.json")


def is_quiz_rename(item):
    old, new = item.get("previous_filename", ""), item.get("filename", "")
    return (item.get("status") == "renamed" and item.get("changes") == 0
            and old != new and "quiz-bank/catalog.json" not in {old, new}
            and QUIZ_RENAME_SOURCE.fullmatch(old) and QUIZ_RENAME_DESTINATION.fullmatch(new))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        return None


def client(repository, token):
    opener = build_opener(NoRedirect())

    def github(path, method="GET", body=None, max_bytes=1_000_000):
        request = Request("https://api.github.com/repos/" + repository + path,
                          data=json.dumps(body).encode("utf-8") if body is not None else None,
                          method=method, headers={"Accept": "application/vnd.github+json",
                              "Authorization": "Bearer " + token, "Content-Type": "application/json",
                              "User-Agent": "tn-quiz-publisher", "X-GitHub-Api-Version": "2022-11-28"})
        with opener.open(request, timeout=30) as response:
            raw = response.read(max_bytes + 1)
            if len(raw) > max_bytes:
                raise ValueError("GitHub response exceeded the size limit.")
            return json.loads(raw)

    return github


def candidate(event, repository, bot_id, github, auto_admin=False):
    run = event.get("workflow_run", {})
    if (run.get("name") != "Validate quiz PR" or run.get("event") != "pull_request"
            or run.get("conclusion") != "success"
            or (run.get("head_repository") or {}).get("full_name") != repository):
        return None
    branch, head = run.get("head_branch"), run.get("head_sha")
    if not isinstance(branch, str) or not isinstance(head, str) or not SHA.fullmatch(head):
        return None
    admin = auto_admin and ADMIN_BRANCH.fullmatch(branch)
    stem = branch[len(SUBMISSION_PREFIX):] if branch.startswith(SUBMISSION_PREFIX) else ""
    if not admin and not SUBMISSION_STEM.fullmatch(stem):
        return None
    query = urlencode({"state":"open", "base":"main", "head":repository.split("/")[0] + ":" + branch, "per_page":2})
    pulls = github("/pulls?" + query)
    if len(pulls) != 1:
        return None
    pull = pulls[0]
    number = pull.get("number")
    if (type(number) is not int or number <= 0 or pull.get("state") != "open" or pull.get("draft") is not False
            or (pull.get("user") or {}).get("id") != bot_id or pull["head"].get("ref") != branch
            or pull["head"].get("sha") != head or (pull["head"].get("repo") or {}).get("full_name") != repository
            or pull["base"].get("ref") != "main" or (pull["base"].get("repo") or {}).get("full_name") != repository):
        return None
    files = github(f"/pulls/{number}/files?per_page=3")
    if admin:
        paths = {item["filename"]: item["status"] for item in files}
        if len(paths) != len(files) or not files or len(files) > 2:
            return None
        allowed = ((item["filename"] == SETTINGS_FILE and item["status"] in {"added", "modified"}) or
                   (ADMIN_UPLOAD.fullmatch(item["filename"]) and item["status"] == "added") or
                   (len(files) == 2 and is_quiz_rename(item)) for item in files)
        if not all(allowed) or len(files) == 2 and SETTINGS_FILE not in paths:
            return None
    elif (len(files) != 1 or files[0].get("status") != "added" or files[0].get("filename") != f"quiz-bank/{stem}.json"):
        return None
    return number, head, files


def find_tree_entry(github, tree, path):
    if not SHA.fullmatch(tree or ""):
        raise ValueError("Invalid tree reference.")
    data = github(f"/git/trees/{tree}", max_bytes=8_000_000)
    if data.get("truncated"):
        raise ValueError("GitHub returned an incomplete tree.")
    return next((entry for entry in data["tree"] if entry["path"] == path), {})


def read_blob(github, entry, expected, limit):
    size, blob_sha = entry.get("size"), entry.get("sha")
    if (entry.get("type") != "blob" or entry.get("mode") != "100644" or blob_sha != expected
            or not isinstance(blob_sha, str) or not SHA.fullmatch(blob_sha) or type(size) is not int or not 1 <= size <= limit):
        raise ValueError("Expected a regular quiz JSON blob within the upload limit.")
    blob = github(f"/git/blobs/{blob_sha}", max_bytes=limit * 2 + 4096)
    if blob.get("encoding") != "base64" or blob.get("sha") != blob_sha:
        raise ValueError("Unexpected quiz blob encoding.")
    raw = base64.b64decode("".join(blob["content"].split()), validate=True)
    if len(raw) != size:
        raise ValueError("Unexpected quiz blob length.")
    return raw


def validate_quiz(raw, name):
    quiz = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(quiz, dict) or not isinstance(quiz.get("questions"), list) or not 1 <= len(quiz["questions"]) <= MAX_QUESTIONS:
        raise ValueError("Expected a quiz with a valid question count.")
    with TemporaryDirectory() as temp:
        file = Path(temp) / name
        file.write_bytes(raw)
        check(file, len(quiz["questions"]), "CONVERT", True)
    for question in quiz["questions"]:
        if any(block["k"] == "img" and not block["v"].startswith(("@asset:", "data:image/")) for block in question["blocks"]):
            raise ValueError("Quiz images must be embedded.")


def publish(event, repository, bot_id, github, auto_admin=False):
    pr = candidate(event, repository, bot_id, github, auto_admin)
    if pr is None:
        print("No eligible Worker submission to publish.")
        return
    number, head, files = pr
    commit = github(f"/git/commits/{head}")
    tree = commit["tree"]["sha"]
    settings = {}
    for item in files:
        if item["filename"] == SETTINGS_FILE:
            entry = find_tree_entry(github, tree, SETTINGS_FILE)
            settings = parse_settings(read_blob(github, entry, item.get("sha"), MAX_SETTINGS_BYTES))
    for item in files:
        filename = item["filename"]
        if filename == SETTINGS_FILE:
            continue
        bank = find_tree_entry(github, tree, "quiz-bank")
        name = filename.split("/", 1)[1]
        entry = find_tree_entry(github, bank.get("sha"), name)
        limit = MAX_UPLOAD
        if is_quiz_rename(item):
            old = item["previous_filename"].split("/", 1)[1]
            parents = commit.get("parents", [])
            if len(parents) != 1 or settings.get("aliases", {}).get(old) != name:
                raise ValueError("Expected a single parent and a matching quiz alias.")
            parent = github(f"/git/commits/{parents[0]['sha']}")
            parent_bank = find_tree_entry(github, parent["tree"]["sha"], "quiz-bank")
            previous = find_tree_entry(github, parent_bank.get("sha"), old)
            if (previous.get("sha") != entry.get("sha") or previous.get("mode") != entry.get("mode")
                    or find_tree_entry(github, bank.get("sha"), old)):
                raise ValueError("A quiz rename must preserve its original blob and remove its old path.")
            limit = 20 * 1024 * 1024
        validate_quiz(read_blob(github, entry, item.get("sha"), limit), name)
    result = github(f"/pulls/{number}/merge", "PUT", {"sha":head, "merge_method":"squash"})
    if result.get("merged") is not True:
        raise ValueError("GitHub did not merge the PR. Check main branch rules and enabled merge methods.")
    print(f"Published quiz PR #{number}.")


def main():
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
    repository, token = os.environ["GITHUB_REPOSITORY"], os.environ.get("QUIZ_PUBLISH_TOKEN", "")
    bot = os.environ.get("SUBMISSION_BOT_ID", "").strip()
    if not __debug__ or not re.fullmatch(r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+", repository) or not token or not re.fullmatch(r"[1-9][0-9]{0,18}", bot):
        sys.exit("Set QUIZ_PUBLISH_TOKEN and the numeric SUBMISSION_BOT_ID, and run Python without -O.")
    try:
        publish(event, repository, int(bot), client(repository, token), os.environ.get("AUTO_PUBLISH_ADMIN") == "true")
    except HTTPError as error:
        sys.exit(f"GitHub returned HTTP {error.code}. The submission was not published.")
    except (AssertionError, KeyError, OSError, ValueError) as error:
        sys.exit(f"The submission was not published ({type(error).__name__}).")


if __name__ == "__main__":
    main()
