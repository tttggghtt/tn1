"""Publish a verified Worker PR using only trusted code and a single JSON blob."""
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
from validate_pr import SUBMISSION_PREFIX, SUBMISSION_STEM

MAX_UPLOAD = 20_000_000
SHA = re.compile(r"[a-f0-9]{40}")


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


def candidate(event, repository, bot_id, github):
    run = event.get("workflow_run", {})
    if (run.get("name") != "Validate quiz PR" or run.get("event") != "pull_request"
            or run.get("conclusion") != "success"
            or (run.get("head_repository") or {}).get("full_name") != repository):
        return None
    branch, head = run.get("head_branch"), run.get("head_sha")
    if not isinstance(branch, str) or not branch.startswith(SUBMISSION_PREFIX) or not isinstance(head, str) or not SHA.fullmatch(head):
        return None
    stem = branch[len(SUBMISSION_PREFIX):]
    if not SUBMISSION_STEM.fullmatch(stem):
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
    name = stem + ".json"
    files = github(f"/pulls/{number}/files?per_page=2")
    if (len(files) != 1 or files[0].get("status") != "added" or files[0].get("filename") != "quiz-bank/" + name):
        return None
    return number, head, name, files[0].get("sha")


def find_tree_entry(github, tree, path):
    if not SHA.fullmatch(tree or ""):
        raise ValueError("Invalid tree reference.")
    data = github(f"/git/trees/{tree}", max_bytes=8_000_000)
    if data.get("truncated"):
        raise ValueError("GitHub returned an incomplete tree.")
    return next((entry for entry in data["tree"] if entry["path"] == path), {})


def validate_blob(github, head, name, expected):
    tree = github(f"/git/commits/{head}")["tree"]["sha"]
    bank = find_tree_entry(github, tree, "quiz-bank")
    entry = find_tree_entry(github, bank.get("sha"), name)
    size, blob_sha = entry.get("size"), entry.get("sha")
    if (entry.get("type") != "blob" or entry.get("mode") != "100644" or blob_sha != expected
            or not isinstance(blob_sha, str) or not SHA.fullmatch(blob_sha) or type(size) is not int or not 1 <= size <= MAX_UPLOAD):
        raise ValueError("Expected a regular quiz JSON blob within the upload limit.")
    blob = github(f"/git/blobs/{blob_sha}", max_bytes=MAX_UPLOAD * 2 + 4096)
    if blob.get("encoding") != "base64" or blob.get("sha") != blob_sha:
        raise ValueError("Unexpected quiz blob encoding.")
    raw = base64.b64decode("".join(blob["content"].split()), validate=True)
    if len(raw) != size:
        raise ValueError("Unexpected quiz blob length.")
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


def publish(event, repository, bot_id, github):
    pr = candidate(event, repository, bot_id, github)
    if pr is None:
        print("No eligible Worker submission to publish.")
        return
    number, head, filename, blob_sha = pr
    validate_blob(github, head, filename, blob_sha)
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
        publish(event, repository, int(bot), client(repository, token))
    except HTTPError as error:
        sys.exit(f"GitHub returned HTTP {error.code}. The submission was not published.")
    except (AssertionError, KeyError, OSError, ValueError) as error:
        sys.exit(f"The submission was not published ({type(error).__name__}).")


if __name__ == "__main__":
    main()
