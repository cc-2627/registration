#!/usr/bin/env python3
"""Ask each group what they did, item by item, through an issue form in their
repository for the assignment - the way they registered.

    GH_TOKEN=$(gh auth token) python scripts/eval_form.py project1_part1
    GH_TOKEN=$(gh auth token) python scripts/eval_form.py project1_part1 --only g07_1_2-project1_part1 --yes
    python scripts/eval_form.py project1_part1 --print       # just the form

Without --yes it only says what it would do.

The questions are the `implemented` and `evaluated` items of the assignment's
checklist, read from the staff's evaluation repository
(<assignment>/checklist.json): for each, did you do it, plus one optional comment. The form is
committed to .github/ISSUE_TEMPLATE/ in each group's repository, and an issue
mentioning the group asks them to fill it in. Locked repositories still take
issues: a read-only team can open them.

The answers are not collected anywhere: the Evaluate page reads the latest issue
labelled LABEL in the group's repository, and finds each answer by its field's
label (label() here, formLabel() in evaldata.js).

The form is committed after the hard deadline, by the bot. The graded commit is
the last one before the hard deadline, so this commit never changes what is
graded.
"""
import argparse
import json
import os
import sys

from ghlib import (GitHub, GitHubError, commit_files, default_org, get_file,
                   load_groups, repo_name)

LABEL = "what-we-did"
KINDS = ("implemented", "evaluated")   # what students can answer for; `report` items are the staff's
ANSWERS = ["Done", "Partly", "Not done"]


def template_path(assignment):
    return f".github/ISSUE_TEMPLATE/{LABEL}-{assignment}.yml"


def marker(assignment):
    return f"<!-- bedel:what-we-did:{assignment} -->"


def q(s):
    """A YAML scalar: JSON strings are valid YAML, and need no thought about quoting."""
    return json.dumps(s, ensure_ascii=False)


def asked(checklist):
    """The items students answer for: not the staff's report items, nor what the
    statement only describes (`optional`), nor what the page works out itself
    (`evidence: check`)."""
    return [i for i in checklist["items"]
            if i["kind"] in KINDS and not i.get("optional") and i.get("evidence") != "check"]


def label(item):
    """A field's label. The Evaluate page finds each answer by it, so evaldata.js's
    formLabel() must build the same text."""
    what = "Implemented" if item["kind"] == "implemented" else "Evaluated"
    return f"{what}: {item['text']}" + (f" (only for the {item['variant']} version)" if item.get("variant") else "")


NOTES = "Anything else we should know?"


def build_form(checklist):
    """The issue form, as YAML text."""
    name = checklist["assignment"]
    lines = [
        f"name: {q('What we did - ' + name)}",
        f"description: {q('Tell the teachers what you implemented and evaluated in ' + name + '.')}",
        f"title: {q('What we did - ' + name)}",
        f"labels: [{q(LABEL)}]",
        "body:",
        "  - type: markdown",
        "    attributes:",
        "      value: " + q(
            f"For each item of the {name} statement: did you do it?"),
    ]
    for item in asked(checklist):
        lines += [
            "  - type: dropdown",
            f"    id: {item['id']}",
            "    attributes:",
            f"      label: {q(label(item))}",
            f"      options: [{', '.join(q(a) for a in ANSWERS)}]",
            "    validations:",
            "      required: true",
        ]
    lines += [
        "  - type: textarea",
        "    id: notes",
        "    attributes:",
        f"      label: {q(NOTES)}",
        "      description: " + q("Optional."),
    ]
    return "\n".join(lines) + "\n"


def announce_body(org, repo, assignment, users):
    link = f"https://github.com/{org}/{repo}/issues/new?template={LABEL}-{assignment}.yml"
    mentions = " ".join(f"@{u}" for u in sorted(users))
    return (f"{marker(assignment)}\n{mentions}\n\n"
            f"Please tell us what you did in **{assignment}**, item by item: "
            f"**[fill in the form]({link})**. One answer per group is enough; if you send more than one, "
            f"we read the latest.")


def announced(gh, org, repo, assignment):
    for i in gh.paginate(f"/repos/{org}/{repo}/issues?state=all"):
        if marker(assignment) in (i.get("body") or ""):
            return True
    return False


def ensure_label(gh, org, repo):
    try:
        gh.post(f"/repos/{org}/{repo}/labels",
                {"name": LABEL, "color": "3f5bd9", "description": "A group's own account of what they did"})
    except GitHubError as e:
        if e.status != 422:   # already there
            raise


def load_checklist(gh, org, eval_repo, assignment, path=None):
    if path:
        with open(path) as f:
            return json.load(f)
    data = get_file(gh, org, eval_repo, f"{assignment}/checklist.json")
    if data is None:
        sys.exit(f"No {assignment}/checklist.json in {org}/{eval_repo}.")
    return json.loads(data)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("assignment")
    ap.add_argument("--yes", action="store_true", help="do it; without this, only say what would happen")
    ap.add_argument("--only", action="append", default=[], metavar="REPO",
                    help="only this repository (repeatable); any repository in the org, e.g. a test copy")
    ap.add_argument("--eval-repo", default="evaluation", help="the staff's evaluation repo (default: %(default)s)")
    ap.add_argument("--checklist", help="read the checklist from this file instead of the evaluation repo")
    ap.add_argument("--print", action="store_true", help="print the form and stop")
    args = ap.parse_args()

    if args.print and args.checklist:
        print(build_form(json.load(open(args.checklist))), end="")
        return
    org = default_org()
    if not org:
        sys.exit("Set ORG (the organization name).")
    gh = GitHub(os.environ.get("ADMIN_TOKEN") or os.environ.get("GH_TOKEN"))
    checklist = load_checklist(gh, org, args.eval_repo, args.assignment, args.checklist)
    form = build_form(checklist).encode()
    if args.print:
        print(form.decode(), end="")
        return

    me = gh.get("/user")["login"]
    if args.only:
        # A test copy has no team: the issue mentions nobody.
        targets = [(r, ()) for r in args.only]
    else:
        targets = [(repo_name(g["name"], args.assignment), g["users"])
                   for g in load_groups(gh, org, ignore_users=[me])]
    print(f"{'Asking' if args.yes else 'Would ask'} {len(targets)} repo(s) in {org} what they did in {args.assignment}.")

    counts = {}
    for repo, users in targets:
        steps = []
        if get_file(gh, org, repo, template_path(args.assignment)) != form:
            steps.append("form")
            if args.yes:
                commit_files(gh, org, repo, {template_path(args.assignment): form},
                             f"[bedel] Ask what was done in {args.assignment}")
        if not announced(gh, org, repo, args.assignment):
            steps.append("issue")
            if args.yes:
                ensure_label(gh, org, repo)
                gh.post(f"/repos/{org}/{repo}/issues",
                        {"title": f"Tell us what you did in {args.assignment}",
                         "body": announce_body(org, repo, args.assignment, users)})
        state = ("done: " if args.yes else "would add: ") + "+".join(steps) if steps else "already asked"
        counts[state] = counts.get(state, 0) + 1
        print(f"  {repo}: {state}")
    print("  " + ", ".join(f"{n} {s}" for s, n in sorted(counts.items())))
    if not args.yes:
        print("\nNothing changed. Run again with --yes to do it.")


if __name__ == "__main__":
    main()
