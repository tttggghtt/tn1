"""Check the changed paths in a proposed merge before building the quiz bank."""
import argparse
from pathlib import Path
import re
import subprocess
import sys

SUBMISSION_PREFIX = "quiz-submission/"
SUBMISSION_STEM = re.compile(r"[a-z0-9][a-z0-9-]{0,39}-[a-f0-9]{16}")
QUIZ_PATH = re.compile(rb"quiz-bank/[a-z0-9][a-z0-9-]{0,63}\.json")


def validate(source, base, head_ref):
    if not re.fullmatch(r"[0-9a-f]{40,64}", base):
        raise ValueError("Invalid base commit.")
    raw = subprocess.check_output(
        ["git", "diff", "--name-status", "--no-renames", "-z", base, "HEAD", "--"],
        cwd=source,
    )
    fields = iter(raw.split(b"\0")[:-1])
    changes = list(zip(fields, fields))

    if head_ref.startswith(SUBMISSION_PREFIX):
        stem = head_ref[len(SUBMISSION_PREFIX):]
        if not SUBMISSION_STEM.fullmatch(stem):
            raise ValueError("Invalid submission branch.")
        if changes != [(b"A", f"quiz-bank/{stem}.json".encode("ascii"))]:
            raise ValueError("A submission PR must add exactly its matching quiz JSON file.")

    count = 0
    for status, name in changes:
        if status == b"D" or not (name == b"quiz-bank" or name.startswith(b"quiz-bank/")):
            continue
        if not QUIZ_PATH.fullmatch(name):
            raise ValueError(f"Invalid quiz path: {name!r}")
        path = source / name.decode("ascii")
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
            raise ValueError(f"{name!r}: expected a regular JSON file in quiz-bank/.")
        count += 1
    print(f"Validated {count} changed quiz path(s).")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("head_ref")
    parser.add_argument("--source", type=Path, required=True)
    args = parser.parse_args()
    try:
        validate(args.source, args.base, args.head_ref)
    except (OSError, subprocess.CalledProcessError, ValueError) as exc:
        sys.exit(str(exc))
