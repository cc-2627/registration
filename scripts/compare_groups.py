#!/usr/bin/env python3
"""Compare every group's code with every other group's, part by part, with JPlag.

    python scripts/compare_groups.py PEERS EVALROOT PART ... [--handout DIR ...] [--course-pdf REGEX ...] [--reports]
    python scripts/compare_groups.py PEERS EVALROOT PART ... --write [--handout DIR ...] [--only GROUP ...]

PARTS are assignment names in order (project1_part1 project1_part2 ...): the
parts of one project share the name before the last _.

PEERS holds tools/jplag.jar and repos/ (a clone of every group's repository for
these parts); the comparison is written to PEERS/work and PEERS/out. EVALROOT is
the evaluation repository: its base/ is the code handed out, subtracted from
every match (the assignment's and every part's so far, with all of --handout but
its solutions), and its groups' recorded commits are used where they exist.
--handout adds other folders of course material (all the labs' code, say): a
group's file identical to any file there, or to another of its own, is dropped
before comparing, since JPlag subtracts the base code once per file. So is a file identical in
COMMON groups or more: handed out somewhere we don't hold. A folder there whose
name ends in -solved is a solution, never handed out.

EVALROOT's reference/ holds solutions an AI wrote (one folder each, named as
the page shows them). Each joins every part's comparison like a group, but
outside the class: it neither counts towards COMMON nor ranks among the groups.

A group's submission for a part is only what it wrote in that part: files whose
contents are not already in its graded commit of the part before (a part's
repository carries the earlier parts on). So two groups that matched in part 1
are not counted again in every later part.

Before comparing, each part's report sentences go to PEERS/out/<part>/reports.json,
its markdown's to PEERS/out/<part>/markdown.json and the course's to
PEERS/out/course.json; --reports does only that.

--write reads the comparison back and gives each group in the evaluation
repository the closeness of its code to the others' (`ai.usage.peers`): the
groups it is unusually close to against the whole class, the matching lines
on both sides, and for each group named (`alike`) what is alike, where and
how word for word (token by token, names matched up, comments and javadoc
above a stretch included), with every matching stretch so the page can show
them side by side. Closeness is a hint for the discussion, never a verdict:
code the statement dictates is alike in everyone's. The exception is comments:
when most of a group's comments in the alike code sit at the same places as
the other side's (in other words or the same), that is a red flag whatever the
rank. Text another submission has too is copying (`copied`): comments anywhere
in what they wrote, and the report's sentences, several pieces shared with one
group or one long one word for word, however many groups have them (see RUN).
Fewer, or a shorter phrase in common, is how an AI tool words things: a hint. Text from the
course material (base/, --handout, EVALROOT/statements/, and the PDFs groups keep
in their repositories that --course-pdf names or COMMON groups hold the same)
doesn't count.
`ai.usage.reference` is the same against the AI solutions. Markdown the groups
wrote (READMEs, notes) is compared the same way, sentence by sentence (see
TEXTS), and `ai.usage.markdown` says how it is written: the marks AI tools
leave in markdown, file by file, each with its lines (see MD_TELLS).
Each part's undelivered.json lists the groups whose repository has no commit,
which the page shows as not delivered. --only writes just the groups whose
names start with GROUP.

Hard deadlines make repositories read-only, so a repository's default branch is
its graded commit unless the evaluation repository says otherwise.
"""
import csv
import difflib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import zipfile
from collections import Counter

# Each language JPlag compares: its name there and the files that are its own.
LANGS = [
    {"id": "java", "suffixes": (".java",)},
    {"id": "javascript", "suffixes": (".js", ".mjs")},
]
# A file identical in this many groups is taken as handed out.
COMMON = 3
# A group's closeness is how alike it is, on average, with its NEAREST groups.
# The top CLOSE of the class by closeness is unusually close, the next up to SOME
# somewhat close. A pair under FLOOR alike is never shown as close.
NEAREST, CLOSE, SOME, FLOOR = 3, 0.10, 0.25, 0.15
# Comments in the alike code at the same places as the other side's: at least
# PLACED of them, and at least PLACED_SHARE of the fewer side's, is a red flag
# (code from the same generator comments the same spots, in other words).
PLACED, PLACED_SHARE = 5, 0.6
# A comment or a report sentence of at least RUN words that another submission
# has too, in no course material, may be copied: word for word (runs of RUN words
# the same over COVERED of either one, or LONG words the same in a row; runs
# scattered over a longer piece don't add up), or reworded (ALIKE of their weight
# in the words they share, a rarer word weighing more, KEYWORDS of them at least).
# A group copied from another (both ways: the copy may be either's) when they share
# SEVERAL such pieces, or LONG words in a row over them (the longest run of each).
# Fewer is how the same AI tool words things, a hint told as worded alike, as is a
# shorter run in common ("partly word for word"), or a piece COMMON groups have
# (the statement put through an AI tool, as a rule: handed out, as a file would be).
# Titles, references, links and figures (NOISE) are the same in every report and
# never compared.
RUN = 8
ALIKE, KEYWORDS = 0.8, 5
COVERED = 0.8
SEVERAL, LONG = 3, 25
# Words that say nothing on their own, never compared.
STOP = frozenset("a an the of to in on for and or is are be it its this that with by as at from if not no "
                 "we our you your can will was were has have do does so but then than into only one all any "
                 "each also when which who use used using just get set".split())
# The course's PDFs groups keep in their repositories (statements, lab guides):
# never a report. --course-pdf adds patterns for their names; a PDF the same in
# COMMON groups' repositories is one whatever its name.
COURSE_PDFS = []
# Matching stretches shown as evidence, and kept for each group named (side by side).
SHOWN, KEPT = 4, 40
# A folder of course material with this ending is a solution, not handed out.
SOLVED = "-solved"
# Never anyone's own code.
SKIP = ("node_modules/", "/target/", "/dist/", ".min.js", "/vendor/")
# A group's own markdown (`ai.usage.markdown`): not what the course handed out, what
# COMMON groups' repositories have as is, nor what a tool generates (MADE); only what is
# new in the part, and with MD_MIN words of prose or more. Having one is normal (GitHub
# makes a README); how it is written is what may point at an AI tool (MD_TELLS).
MARKDOWN, MADE, MD_MIN = (".md", ".markdown"), ("HELP.md",), 40
# Files only an AI agent's user keeps: instructions for the agent.
AGENT_FILES = ("claude.md", "agents.md", "gemini.md", "copilot-instructions.md")
# How AI tools write markdown: a new mark is one entry. `re` is matched line by line,
# outside code blocks unless `fenced`; the mark counts from `min` lines on (`name`: the file's name).
MD_TELLS = [
    {"label": "named like the notes AI agents keep", "name": r"plan|summary|roadmap|implementation|progress|todo"},
    {"label": "a diagram drawn with box characters", "re": r"[├└┌┐┘┬┴┼]──|──+\s*[>▶►]|[─]{2,}>", "fenced": True, "min": 1},
    {"label": "emoji in headings or lists", "re": "^\\s*(#+|[-*+]|\\d+[.)])\\s.*[\U0001F300-\U0001FAFF\u2600-\u27BF]", "min": 1},
    {"label": "list items that open with a bold label", "re": r"^\s*([-*+]|\d+[.)])\s+\*\*[^*]+(\*\*\s*[:—–-]|:\*\*)", "min": 3},
    {"label": "stock section headings", "min": 3, "re": r"(?i)^#{1,4}\s+\W*\s*(\d+[.)]\s*)?(overview|key features|features|prerequisites|requirements|getting started|quick ?start|"
     r"project structure|repository structure|tech(nology)? stack|architecture( overview)?|troubleshooting|next steps|conclusion|summary|"
     r"table of contents|key (design )?decisions|implementation details|how it works|future (work|improvements)|"
     r"visão geral|estrutura do projeto|pré-requisitos|requisitos|funcionalidades|arquitetura|conclusão|resumo|próximos passos)\s*:?\s*$"},
    {"label": "rules (---) between sections", "re": r"^\s*(-{3,}|\*{3,}|_{3,})\s*$", "min": 2},
    {"label": "bold all through", "re": r"\*\*[^*\s][^*]*\*\*", "min": 8},
    {"label": "em dashes", "re": r"\S\s?—\s?\S", "min": 3},
    {"label": "words AI tools favour", "min": 3, "re": r"(?i)\b(seamless(ly)?|leverag(e|es|ed|ing)|robust|comprehensive|ensur(e|es|ing)|intentionally|delve|"
     r"streamlin(e|ed|es)|utiliz(e|es|ed|ing)|ecosystem|focusing on|facilitat\w+|showcas\w+|crucial|essential|effectively|enhanc\w+|"
     r"key takeaways|in summary|under the hood|out of the box|this (document|repository|project|readme) (provides|contains|describes|explains))\b"},
    {"label": "check marks and checklists", "re": r"[✅✔✓❌]|^\s*[-*]\s+\[[ xX]\]", "min": 2},
]


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, check=True).stdout


def graded(evalroot, part, group, repo):
    """The commit graded for this group's part, or None when there's none."""
    f = os.path.join(evalroot, part, "groups", group + ".json")
    if os.path.exists(f):
        return json.load(open(f))["commit"]
    try:
        return git(repo, "rev-parse", "origin/HEAD").strip()
    except subprocess.CalledProcessError:
        return None


def blobs(repo, commit):
    """{path: blob} of a commit's files."""
    out = {}
    for line in git(repo, "ls-tree", "-r", commit).splitlines():
        meta, path = line.split("\t", 1)
        out[path] = meta.split()[2]
    return out


def same(data):
    """A file's contents with the whitespace and line endings that differ between copies gone."""
    return b" ".join(data.split())


def handed_out(dirs):
    """The contents of every file in the course material."""
    out = set()
    for d in dirs:
        for root, sub, files in os.walk(d):
            sub[:] = [s for s in sub if not s.endswith(SOLVED)]
            if "node_modules" not in root:
                for f in files:
                    if f.endswith(tuple(s for l in LANGS for s in l["suffixes"])):
                        out.add(same(open(os.path.join(root, f), "rb").read()))
    return out


def own_markdown(repo, commit, before, given):
    """{path: blob} of the markdown a group wrote in a part: not in its commit of the
    part before (`before`, blob ids), not handed out (`given`), not made by a tool."""
    return {p: b for p, b in blobs(repo, commit).items() if p.lower().endswith(MARKDOWN) and not any(s in "/" + p for s in SKIP)
            and p.rsplit("/", 1)[-1] not in MADE and b not in given and b not in before}


def unmark(line):
    """A markdown line's words: its markers, emphasis, code ticks, links and tables' bars gone."""
    t = re.sub(r"^\s*(#+|[-*+]|\d+[.)]|>)\s+", "", line)
    t = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", t)
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>|[*_`|]", " ", t)).strip()


def md_lines(text):
    """(line number, line, fenced) of a markdown file: fenced inside a code block."""
    fence = False
    for i, line in enumerate(text.splitlines(), 1):
        if line.strip().startswith(("```", "~~~")):
            fence = not fence
            continue
        yield i, line, fence


def md_sentences(text):
    """(line, sentence) of a markdown file's prose, RUN words or more: a
    paragraph's lines joined (a list item, heading, quote or table row is one of
    its own), code blocks left out."""
    paras, cur = [], None
    for i, line, fenced in md_lines(text):
        t = line.strip()
        if fenced or not t or re.fullmatch(r"[|:\-\s]+", t):
            cur = None
            continue
        if cur is None or re.match(r"(#+|[-*+]|\d+[.)]|>|\|)\s", t + " "):
            paras.append(cur := [])
        cur.append((i, unmark(t)))
    for para in paras:
        text, at = "", []
        for i, x in para:
            at.append((len(text), i))
            text += x + " "
        start = 0
        for piece in re.split(r"(?<=[.!?:;])\s+(?=[A-Z0-9(])", text):
            o = text.index(piece, start)
            start = o + len(piece)
            s = piece.strip()
            if len(s.split()) >= RUN and len(re.findall(r"[A-Za-z]{2,}", s)) >= RUN:
                yield max(i for k, i in at if k <= o), s


def tells(path, text):
    """[(MD_TELLS entry, [line, ...])] of the marks of an AI tool a markdown file has."""
    out = []
    lines = list(md_lines(text))
    for t in MD_TELLS:
        if "name" in t:
            if re.search(t["name"], path.rsplit("/", 1)[-1], re.I):
                out.append((t, [1]))
            continue
        at = [i for i, line, fenced in lines if (t.get("fenced") or not fenced) and re.search(t["re"], line)]
        if len(at) >= t["min"]:
            out.append((t, at))
    return out


def markdown(repo, commit, mine, common):
    """`ai.usage.markdown` for one group's part: how the markdown it wrote in it
    (`mine`, {path: blob}) is written, file by file, or None when it wrote none
    worth judging. Copied or worded like another's is told with the comments and reports."""
    files = []
    for p, b in sorted(mine.items()):
        text = subprocess.run(["git", "-C", repo, "cat-file", "blob", b], capture_output=True, check=True).stdout.decode(errors="replace")
        words = sum(len(unmark(line).split()) for _, line, fenced in md_lines(text) if not fenced)
        if common[b] < COMMON and words >= MD_MIN:
            files.append((p, words, p.rsplit("/", 1)[-1].lower() in AGENT_FILES, tells(p, text)))
    if not files:
        return None
    rank = lambda agent, ts: 3 if agent or len(ts) >= 4 else 2 if len(ts) >= 2 else 1 if ts else 0
    files.sort(key=lambda f: (-rank(f[2], f[3]), f[0]))
    reasons, evidence, signs = [], [], []
    for p, words, agent, ts in files:
        if agent:
            reasons.append(f"{p}: instructions for an AI agent ({words} words).")
            evidence.append([{"path": p, "start": 1, "end": 1, "note": "instructions for an AI agent"}])
        elif ts:
            reasons.append(f"{p} ({words} words): " + "; ".join(
                f"{t['label']}" + (f" ({len(at)}×, l. {', '.join(map(str, at[:3]))}{' …' if len(at) > 3 else ''})" if "re" in t else "")
                for t, at in ts) + ".")
            evidence.append([{"path": p, "start": i, "end": i, "note": t["label"]} for t, at in ts for i in at[:2]][:KEPT])
        else:
            reasons.append(f"{p} ({words} words): nothing in how it is written points at an AI tool.")
            evidence.append([])
        signs += evidence[-1][:2]
    p, words, agent, ts = files[0]
    level = ["none", "low", "moderate", "heavy"][rank(agent, ts)]
    name = p.rsplit("/", 1)[-1]
    out = {"level": level, "confidence": "high" if agent else "medium" if level in ("heavy", "moderate") else "low",
           "summary": {"heavy": f"{name} reads as written by an AI tool" + (": instructions for one." if agent else f", with {len(ts)} of the marks they leave."),
                       "moderate": f"{name} has some of the marks AI tools leave ({len(ts)}).",
                       "low": f"{name} has one mark AI tools leave, which people leave too.",
                       "none": "Their markdown is written plainly: nothing points at an AI tool."}[level],
           "reasons": reasons, "signs": signs[:SHOWN]}
    if any(evidence):
        out["evidence"] = evidence
    if level in ("heavy", "moderate"):
        out["ask"] = f"Who wrote {name}, and with what tool?"
    return out


def markdown_given(evalroot, dirs):
    """{blob id: file} of the markdown files in the course material (base/ and dirs)."""
    out = {}
    for d in [os.path.join(evalroot, "base"), *dirs]:
        for root, sub, files in os.walk(d):
            for f in files:
                if f.lower().endswith(MARKDOWN):
                    p = os.path.join(root, f)
                    out[subprocess.run(["git", "hash-object", p], capture_output=True, text=True, check=True).stdout.strip()] = p
    return out


def own(path, lang):
    return path.endswith(lang["suffixes"]) and not any(s in "/" + path for s in SKIP)


def handout(evalroot, part, lang, dest, dirs):
    """Copy the code handed out up to this part into dest (JPlag's base code):
    the assignment's and every part's so far from base/, and all the course
    material in dirs (a part edits code handed out for an earlier one, or a lab's)."""
    asg, n = part.rsplit("_", 1)[0], part.rsplit("_part", 1)[-1]
    base = os.path.join(evalroot, "base")
    srcs = [os.path.join(base, d) for d in sorted(os.listdir(base))
            if d == asg or d.startswith(asg + "_part") and (not n.isdigit() or int(d.rsplit("_part", 1)[-1]) <= int(n))]
    for i, src in enumerate(srcs + dirs):
        for root, sub, files in os.walk(src):
            sub[:] = [x for x in sub if not x.endswith(SOLVED)]
            for f in files:
                p = os.path.join(root, f)
                if own(p, lang):
                    t = os.path.join(dest, str(i), os.path.relpath(p, src))
                    os.makedirs(os.path.dirname(t), exist_ok=True)
                    shutil.copy(p, t)


def references(evalroot):
    """{name: folder} of the AI-written solutions."""
    d = os.path.join(evalroot, "reference")
    return {n: os.path.join(d, n) for n in sorted(os.listdir(d)) if os.path.isdir(os.path.join(d, n))} if os.path.isdir(d) else {}


def pairs(peers, part, lang, refs, among):
    """{group: [(similarity, other), ...] nearest first} and each group's rank by
    closeness (1 = closest), or None when this part wasn't compared. With
    among=False the others are the references (refs); else the other groups."""
    f = os.path.join(peers, "out", part, lang["id"], "result", "results.csv")
    if not os.path.exists(f):
        return None
    near = {}
    for r in csv.DictReader(open(f)):
        a, b, v = r["submissionName1"], r["submissionName2"], float(r["averageSimilarity"])
        for x, y in ((a, b), (b, a)):
            if x not in refs and (y in refs) != among and (among or v > 0):
                near.setdefault(x, []).append((v, y))
    for g in near:
        near[g].sort(reverse=True)
    k = NEAREST if among else 1
    score = {g: sum(v for v, _ in n[:k]) / k for g, n in near.items()}
    rank = {g: i + 1 for i, g in enumerate(sorted(score, key=lambda g: -score[g]))}
    return near, rank


def matches(peers, part, lang, a, b):
    """The matching stretches between a's code and b's, longest first, a's side first."""
    with zipfile.ZipFile(os.path.join(peers, "out", part, lang["id"], "result.jplag")) as z:
        name = next((n for n in (f"comparisons/{a}-{b}.json", f"comparisons/{b}-{a}.json") if n in z.namelist()), None)
        if not name:
            return []
        d = json.loads(z.read(name))
    flip = d["firstSubmissionId"] != a
    out = []
    for m in d["matches"]:
        x, y = ("Second", "First") if flip else ("First", "Second")
        out.append({"path": m[f"{x.lower()}FileName"].split("/", 1)[1], "start": m[f"startIn{x}"]["line"], "end": m[f"endIn{x}"]["line"],
                    "other": {"path": m[f"{y.lower()}FileName"].split("/", 1)[1], "start": m[f"startIn{y}"]["line"], "end": m[f"endIn{y}"]["line"]},
                    "tokens": m[f"lengthOf{x}"]})
    for m in out:
        m["start"] = above(source(peers, part, lang, a, m["path"]), m["start"])
        m["other"]["start"] = above(source(peers, part, lang, b, m["other"]["path"]), m["other"]["start"])
    return sorted(out, key=lambda m: -m["tokens"])


# A line of a comment block, or an annotation, above code.
PREAMBLE = re.compile(r"\s*(//|/\*|\*|@\w)")


def above(lines, start):
    """Where a stretch starts once it takes in the comments (a javadoc, say)
    and annotations just above it: JPlag skips them, and so would the eye."""
    while start > 1 and PREAMBLE.match(lines[start - 2]):
        start -= 1
    return start


# Java's and JavaScript's tokens: comments (word by word), strings, names,
# numbers, single characters. Keep alike with web/js/evaldata.js's tokens().
TOKEN = re.compile(r"//[^\n]*|/\*[\s\S]*?\*/|\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`[^`]*`|[A-Za-z_$][\w$]*|\d[\w.]*|\S")
RESERVED = frozenset((
    "abstract assert boolean break byte case catch char class const continue default do double else enum extends final "
    "finally float for if implements import instanceof int interface long native new package private protected public return short static "
    "super switch synchronized this throw throws transient try void volatile while var let function async await yield of in typeof delete "
    "export from null true false undefined").split())


def tokens(text):
    """[(token, kind)], kind "comment", "name" or "other"."""
    out = []
    for m in TOKEN.finditer(text):
        t = m.group()
        if t.startswith(("//", "/*")):
            out += [(w.lower(), "comment") for w in re.findall(r"\w+", t)]
        else:
            out.append((t, "name" if re.match(r"[A-Za-z_$]", t) and t not in RESERVED else "other"))
    return out


def token_alike(x, y):
    """How alike two stretches of code are token by token, as JPlag sees them:
    (share the same, share the same once names that go together throughout
    are matched, as listKey always where the other has key)."""
    a, b = tokens(x), tokens(y)
    if not a or not b:
        return 0.0, 0.0
    shape = lambda ts: ["\0" if k == "name" else t for t, k in ts]
    pairs = [(a[i + n], b[j + n]) for i, j, size in difflib.SequenceMatcher(None, shape(a), shape(b), autojunk=False).get_matching_blocks()
             for n in range(size)]
    names = Counter((p[0], q[0]) for p, q in pairs if p[1] == "name")
    ab, ba = {}, {}
    for (p, q), c in names.most_common():
        ab.setdefault(p, q), ba.setdefault(q, p)
    same = sum(p[0] == q[0] for p, q in pairs)
    renamed = sum(p[0] != q[0] and p[1] == "name" and ab[p[0]] == q[0] and ba[q[0]] == p[0] for p, q in pairs)
    return 2 * same / (len(a) + len(b)), 2 * (same + renamed) / (len(a) + len(b))


# A line that starts a method or function, by language: its name is group 1.
DECL = {
    "java": re.compile(r"^\s*(?:(?:public|private|protected|static|final|synchronized|abstract|default)\s+)*"
                       r"(?:<[^>]+>\s+)?[\w<>\[\], ?]+\s+(\w+)\s*\([^;]*$"),
    "javascript": re.compile(r"^\s*(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*(\w+)|(?:const|let|var)\s+(\w+)\s*=|(\w+)\s*[:=]\s*(?:async\s*)?(?:function|\())"),
}
NOT_DECL = {"if", "for", "while", "switch", "catch", "return", "new", "else", "try", "synchronized"}
# How word for word matching stretches are: (share of tokens the same, the
# same once names are matched, what it says).
WORDING = [(0.9, 0.9, "nearly word for word"), (0.0, 0.9, "the same code with names changed"),
           (0.0, 0.6, "much the same code, with changes"), (0.0, 0.0, "the same structure written differently")]


def source(peers, part, lang, group, path):
    """A file of a group's submission, as lines."""
    with zipfile.ZipFile(os.path.join(peers, "out", part, lang["id"], "result.jplag")) as z:
        return z.read(f"files/{group}/{path}").decode(errors="replace").splitlines()


def enclosing(lines, start, lang):
    """The method or function a line is in, or None."""
    for line in reversed(lines[:start]):
        m = DECL[lang["id"]].match(line)
        name = m and next((x for x in m.groups() if x), None)
        if name and name not in NOT_DECL:
            return name
    return None


def why(peers, part, lang, a, b):
    """In a sentence, what a's code has in common with b's."""
    ms = matches(peers, part, lang, a, b)
    if not ms:
        return "No stretch long enough to show: what is alike is spread thin."
    mine, theirs, words = {}, {}, []
    for m in ms:
        f = m["path"]
        if f not in mine:
            mine[f] = source(peers, part, lang, a, f)
        o = m["other"]["path"]
        if o not in theirs:
            theirs[o] = source(peers, part, lang, b, o)
        x, y = mine[f][m["start"] - 1:m["end"]], theirs[o][m["other"]["start"] - 1:m["other"]["end"]]
        words.append((m["tokens"], *token_alike("\n".join(x), "\n".join(y))))
        m["where"] = f.rsplit("/", 1)[-1].rsplit(".", 1)[0] + (f".{n}" if (n := enclosing(mine[f], m["start"], lang)) else "")
    lines = sum(m["end"] - m["start"] + 1 for m in ms)
    places = list(dict.fromkeys(m["where"] for m in ms))
    total = sum(t for t, _, _ in words)
    exact, alike = (sum(t * w[k] for t, *w in words) / total for k in (0, 1))
    how = next(text for e, n, text in WORDING if exact >= e and alike >= n)
    return (f"{len(ms)} stretch{'es' * (len(ms) != 1)}, {lines} lines, in " + ", ".join(places[:4]) + (f" and {len(places) - 4} more" if len(places) > 4 else "")
            + f": {how} ({pct(alike)} of the tokens the same once names are matched, {pct(exact)} as written).")


# A comment in Java or JavaScript: a line of its own, or after the code on a line.
STRINGS = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|`[^`]*`')
TRAILING = re.compile(r"(?<!:)//|/\*")
# Comments with nothing to them (a marker, a word): never counted.
TRIVIAL = re.compile(r"^\W*(todo|fixme|xxx|end\b.*)?\W*$", re.I)


def gist(comment):
    """A comment's words, without its markers, spacing or case."""
    return re.sub(r"\s+", " ", re.sub(r"^[/*\s]+|[/*\s]+$", "", comment)).lower()


def taught(dirs):
    """The comments of the course material, never the group's own: each one's
    gist, all of them in a row (a group may break the lines elsewhere), and their
    comment_blocks in order, cut as a group's are."""
    out, blocks = [], []
    for d in dirs:
        for root, sub, files in os.walk(d):
            sub[:] = [s for s in sub if not s.endswith(SOLVED)]
            for f in files:
                if f.endswith(tuple(s for l in LANGS for s in l["suffixes"])) and "node_modules" not in root:
                    lines = open(os.path.join(root, f), errors="replace").read().splitlines()
                    out += (gist(c) for _, c in comments(lines))
                    blocks += (g for _, _, g in comment_blocks(lines))
    return {"gists": frozenset(out), "text": " ".join(out), "blocks": blocks}


def anchored(lines, known={"gists": ()}):
    """A stretch's code lines (normalised, comments taken out) and, for each,
    the comments placed at it: on its line, or on the lines just above.
    Comments with nothing to them, or from the course material (known), aren't kept."""
    code, notes, waiting, block = [], [], [], False
    for line in lines:
        t = line.strip()
        if block or t.startswith(("/*", "*", "//")):
            block = (block or t.startswith("/*")) and "*/" not in t
            waiting.append(t)
            continue
        bare = STRINGS.sub('""', t)
        m = TRAILING.search(bare)
        text = bare[:m.start()].strip() if m else bare
        if not re.search(r"\w", text):
            if not t:
                continue
            text = t
        if m:
            waiting.append(bare[m.start():])
        code.append(re.sub(r"\s+", " ", text))
        notes.append([c for c in waiting if not TRIVIAL.match(gist(c)) and gist(c) not in known["gists"]])
        waiting = []
    return code, notes


def placed(x, y, known={"gists": ()}):
    """How many of x's commented places y has a comment at too (and how many
    of those say the same words), with the code
    of the two lined up (a run of x's lines against the run of y's that
    replaced it, line by line, as the side-by-side view shows them)."""
    (cx, nx), (cy, ny) = anchored(x, known), anchored(y, known)
    both = mine = theirs = worded = 0
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, cx, cy, autojunk=False).get_opcodes():
        for k in range(max(i2 - i1, j2 - j1)):
            a = nx[i1 + k] if i1 + k < i2 else []
            b = ny[j1 + k] if j1 + k < j2 else []
            mine += bool(a)
            theirs += bool(b)
            both += bool(a and b)
            worded += bool({gist(c) for c in a} & {gist(c) for c in b})
    return both, mine, theirs, worded


def commented(peers, part, lang, a, b, known):
    """Over all of a's code alike with b's: (comments of a's placed where b has
    one too, a's comments, b's comments, how many of the first say the same
    words, the stretch with most of them)."""
    both = mine = theirs = worded = 0
    top = (0, None)
    for m in matches(peers, part, lang, a, b):
        x = source(peers, part, lang, a, m["path"])[m["start"] - 1:m["end"]]
        y = source(peers, part, lang, b, m["other"]["path"])[m["other"]["start"] - 1:m["other"]["end"]]
        k, i, j, w = placed(x, y, known)
        both, mine, theirs, worded = both + k, mine + i, theirs + j, worded + w
        top = max(top, (k, m), key=lambda t: t[0])
    return both, mine, theirs, worded, top[1]


# Commented-out code is not a comment anyone wrote: kept apart from the copied ones.
CODE = re.compile(r"[;{}]\s*$|^(public|private|protected|return|if|for|while|import|const|let|var)\b|^[\w.<>\[\]]+ \w+ = ")


def comments(lines):
    """(line number, text) of every comment in a file."""
    block = False
    for i, line in enumerate(lines, 1):
        t = line.strip()
        if block or t.startswith(("/*", "*", "//")):
            block = (block or t.startswith("/*")) and "*/" not in t
            yield i, t
            continue
        m = TRAILING.search(STRINGS.sub('""', t))
        if m:
            yield i, STRINGS.sub('""', t)[m.start():]


def keywords(text):
    """The words of a text that say something, plurals folded."""
    return frozenset(w[:-1] if w.endswith("s") and len(w) > 3 else w
                     for w in re.findall(r"[a-z][a-z0-9]+", text.lower()) if w not in STOP)


def runs(text, n):
    """Every run of n words in a text."""
    w = re.findall(r"[a-z0-9]+", text.lower())
    return {" ".join(w[i:i + n]) for i in range(len(w) - n + 1)}


def covered(text, shared):
    """What share of a text's words are inside these runs of it, and the most of
    them in a row: runs scattered over a long text are phrases, not a copy."""
    w = re.findall(r"[a-z0-9]+", text.lower())
    n = len(next(iter(shared)).split())
    inside = {i + k for i in range(len(w) - n + 1) if " ".join(w[i:i + n]) in shared for k in range(n)}
    row = most = 0
    for i in range(len(w)):
        row = row + 1 if i in inside else 0
        most = max(most, row)
    return len(inside) / len(w), most


# Text that is the same in every report whoever wrote it: a link, a reference, a
# title line (most words capitalised, no full stop), prices and other figures.
NOISE = [
    lambda t: re.search(r"https?://|www\.|\w\.(com|org|io|net|pt)\b", t),
    lambda t: re.match(r"\s*(\[\d+\]|references\b|bibliography\b|refer[eê]ncias\b)", t, re.I),
    lambda t: not re.search(r"[.!?]\s*$", t) and (ws := re.findall(r"[^\W\d_]{3,}", t)) and sum(w[0].isupper() for w in ws) >= 0.6 * len(ws),
    lambda t: len(re.findall(r"\d[\d.,]*|[$€£%]|\b(usd|eur)\b", t, re.I)) >= 0.2 * len(t.split()),
]


def comment_blocks(lines):
    """(first line, last line, gist) of a file's comments, whole-line comments in a row
    joined into one: a sentence goes on over lines, and a line of it alone is a fragment
    that a phrase in common would cover whole. Code commented out is left out."""
    block = None
    for i, c in comments(lines):
        g, whole = gist(c), lines[i - 1].strip().startswith(("/*", "*", "//"))
        if block and whole and block[1] == i - 1 and g and not CODE.search(g):
            block = (block[0], i, f"{block[2]} {g}".strip())
            continue
        if block:
            yield block
        block = (i, i, g) if whole and g and not CODE.search(g) else None
        if not whole and g and not CODE.search(g):
            yield i, i, g
    if block:
        yield block


def comment_units(peers, part):
    """The comments of a part's submissions worth comparing (comment_blocks):
    RUN words or more, not code commented out."""
    for lang in LANGS:
        f = os.path.join(peers, "out", part, lang["id"], "result.jplag")
        if not os.path.exists(f):
            continue
        with zipfile.ZipFile(f) as z:
            for n in z.namelist():
                if n.startswith("files/") and not n.endswith("/"):
                    g, path = n.split("/", 2)[1:]
                    for i, e, c in comment_blocks(z.read(n).decode(errors="replace").splitlines()):
                        if len(c.split()) >= RUN and not TRIVIAL.match(c):
                            yield {"group": g, "path": path, "at": i, "end": e, "text": c, "lang": lang}


def sentences(data):
    """(page, sentence) of a PDF's prose: RUN words or more."""
    import fitz  # PyMuPDF, only for reports
    for p, page in enumerate(fitz.open(stream=data, filetype="pdf"), 1):
        t = re.sub(r"\s+", " ", re.sub(r"-\n(?=[a-z])", "", page.get_text()))
        for s in re.split(r"(?<=[.!?:;])\s+(?=[A-Z0-9(])|[•▪●]", t):
            if len(s.split()) >= RUN and len(re.findall(r"[A-Za-z]{2,}", s)) >= RUN:
                yield p, s.strip()


def report_units(peers, part):
    for g, ss in json.load(open(f)).items() if os.path.exists(f := os.path.join(peers, "out", part, "reports.json")) else ():
        for path, page, s in ss:
            yield {"group": g, "path": path, "at": page, "text": s}


def markdown_units(peers, part):
    for g, ss in json.load(open(f)).items() if os.path.exists(f := os.path.join(peers, "out", part, "markdown.json")) else ():
        for path, line, s in ss:
            yield {"group": g, "path": path, "at": line, "text": s}


def short(text, n=20, more=" …"):
    w = text.split()
    return " ".join(w[:n]) + (more if len(w) > n else "")


# Text a group has that another has too: a new kind is one entry here. `units`
# yields a part's pieces ({group, path, at, text}), `course` the course
# material's; `run` words in a row the same, in no course material, are what
# word for word is made of. `said` names a piece of theirs, `nowhere` the course
# material it isn't in; `sign` and `ask` say a match with another group (b).
TEXTS = [
    {"id": "comment", "noun": "comment", "run": RUN, "units": comment_units,
     "course": lambda peers, known: known["blocks"],
     "said": lambda m: f"'{m['text']}' at {m['path']}:{m['at']}", "nowhere": "no course material",
     "sign": lambda b, m, other: {"path": m["path"], "start": m["at"], "end": m.get("end", m["at"]),
                                  "note": f"the same comment, {m['how']}, as {b}'s",
                                  "other": {"group": b, **other, "path": m["other"]["path"], "start": m["other"]["at"], "end": m["other"].get("end", m["other"]["at"])}},
     "ask": lambda m: f"the comment '{m['text']}'"},
    {"id": "report", "noun": "report sentence", "run": RUN, "units": report_units,
     "course": lambda peers, known: json.load(open(f)) if os.path.exists(f := os.path.join(peers, "out", "course.json")) else [],
     "said": lambda m: f"p. {m['at']} '{short(m['text'], 12)}'", "nowhere": "no course material",
     "sign": lambda b, m, other: {"page": m["at"], "quote": short(m["text"], 12, ""),
                                  "note": f"the same sentence, {m['how']}, as in {b}'s report",
                                  "said": {"group": b, **other, "path": m["other"]["path"], "page": m["other"]["at"], "quote": short(m["other"]["text"], 12, "")}},
     "ask": lambda m: f"the sentence '{short(m['text'], 12)}' in the report"},
    {"id": "markdown", "noun": "markdown sentence", "run": RUN, "units": markdown_units,
     "course": lambda peers, known: json.load(open(f)) if os.path.exists(f := os.path.join(peers, "out", "course.json")) else [],
     "said": lambda m: f"'{short(m['text'], 12)}' at {m['path']}:{m['at']}", "nowhere": "no course material",
     "sign": lambda b, m, other: {"path": m["path"], "start": m["at"], "end": m["at"],
                                  "note": f"the same sentence, {m['how']}, as in {b}'s {m['other']['path'].rsplit('/', 1)[-1]}",
                                  "other": {"group": b, **other, "path": m["other"]["path"], "start": m["other"]["at"], "end": m["other"]["at"]}},
     "ask": lambda m: f"the sentence '{short(m['text'], 12)}' in {m['path'].rsplit('/', 1)[-1]}"},
]
# Words with more than this share of the pieces are too common to look for others by.
FREQUENT = 0.01


ECHOES = {}


def echoes(peers, parts, refs, known):
    """{part: {group: {other: [match]}}}: the pieces of TEXTS a group has in a
    part that another submission (a group or an AI solution) has too, in that
    part or an earlier one, word for word or reworded, that no course material
    has, however many groups have it. A piece is told once, in the first part
    it matches in."""
    key = tuple(parts)
    if key in ECHOES:
        return ECHOES[key]
    out, told = {}, set()
    for kind in TEXTS:
        course = [c for c in kind["course"](peers, known)]
        joined = " ".join(course).lower()
        units = [dict(u, part=i) for i, p in enumerate(parts) for u in kind["units"](peers, p) if not u["group"].startswith("test-")]
        units = [u for u in units if u["text"].lower().rstrip(".,;:") not in joined and not any(f(u["text"]) for f in NOISE)] \
            + [{"group": None, "text": c} for c in course]
        taught = runs(joined, kind["run"])   # all of it in a row: course comments go on over lines too
        for u in units:
            u["words"], u["runs"] = keywords(u["text"]), runs(u["text"], kind["run"]) - taught
        df = Counter(w for u in units for w in u["words"])
        weight = {w: math.log(len(units) / n) for w, n in df.items()}
        by = {}
        for k, u in enumerate(units):
            for x in [w for w in u["words"] if df[w] <= max(COMMON, FREQUENT * len(units))] + list(u["runs"]):
                by.setdefault(x, []).append(k)
        pairs = {}
        for k, u in enumerate(units):
            if u["group"] is None:
                continue
            seen = Counter(j for x in u["words"] | u["runs"] for j in by.get(x, ()) if j != k)
            for j, n in seen.items():
                v = units[j]
                if v["group"] == u["group"]:
                    continue
                if (shared := u["runs"] & v["runs"]) and ((c := covered(u["text"], shared))[0] >= COVERED
                                                          or covered(v["text"], shared)[0] >= COVERED or c[1] >= LONG):
                    pairs[k, j] = "word for word", c[1]
                elif shared:
                    pairs[k, j] = "partly word for word", c[1]
                elif n >= 2 and len(both := u["words"] & v["words"]) >= KEYWORDS and \
                        sum(weight[w] for w in both) >= ALIKE * sum(weight[w] for w in u["words"] | v["words"]):
                    pairs[k, j] = "reworded", 0
        holders = {}
        for (k, j) in pairs:
            holders.setdefault(k, {units[k]["group"]}).add(units[j]["group"])
        # A piece the course material has too isn't theirs to copy.
        bad = {k for k, gs in holders.items() if None in gs}
        for (k, j), (how, same) in sorted(pairs.items(), key=lambda x: (units[x[0][0]]["part"], x[0])):
            u, v = units[k], units[j]
            mine, theirs = (u["group"], v["group"], kind["id"], u["text"]), (u["group"], v["group"], kind["id"], "", v["text"])
            if k in bad or j in bad or v["group"] is None or v["part"] > u["part"] or u["group"] in refs and v["group"] in refs \
                    or mine in told or theirs in told:
                continue
            told |= {mine, theirs}
            out.setdefault(parts[u["part"]], {}).setdefault(u["group"], {}).setdefault(v["group"], []).append(
                {"kind": kind["id"], "how": how, "same": same, "text": u["text"],
                 "groups": len({g for g in holders[k] | holders.get(j, set()) if g not in refs}), "path": u["path"], "at": u["at"], "end": u.get("end", u["at"]),
                 "other": {"part": parts[v["part"]], "path": v["path"], "at": v["at"], "end": v.get("end", v["at"]), "text": v["text"]}})
    ECHOES[key] = out
    return out


def pct(v):
    return f"{round(100 * v)}%"


# What each comparison is against: the usage aspect it fills, how many of the
# nearest make a group's closeness, and how its reasons and question read.
AGAINST = [
    {"aspect": "peers", "among": True, "nearest": NEAREST, "what": f"their {NEAREST} nearest groups' average",
     "ask": "did you work from anything shared with other groups (a tutorial, a colleague, an AI tool)?",
     "copied": "Another group has {} too.", "others": "other groups", "other": "other group{}"},
    {"aspect": "reference", "among": False, "nearest": 1, "what": "their nearest AI solution",
     "ask": "did you write it yourselves or with an AI tool?",
     "copied": "An AI-written solution has {} too.", "others": "the AI solutions", "other": "AI solution{}"},
]


def there(refs, b, ms):
    """Matches with their other side's paths as found in its repository: a
    reference's files are under reference/<name>/ in the evaluation repository."""
    for m in ms if b in refs else []:
        m["other"]["path"] = f"reference/{b}/" + m["other"]["path"]
    return ms


def told(kind, ms, pieces=3, groups=6):
    """Matches of a TEXTS kind, told by piece of theirs, the most shared first: who
    else has it, and their words when not the same."""
    by = {}
    for m in ms:
        by.setdefault((m["path"], m["at"], m["text"]), []).append(m)
    by = sorted(by.values(), key=len, reverse=True)
    said = [f"{kind['said'](ks[0])} is in " + ", ".join(
                m["group"] + (f" ({m['how']}: '{short(m['other']['text'], 12)}')" if m["how"] != "word for word" else "")
                for m in ks[:groups]) + (f" and {len(ks) - groups} more" if len(ks) > groups else "")
            for ks in by[:pieces]]
    n = len({m["group"] for m in ms})
    return (f"{len(by)} of their {kind['noun']}s, shared with {n} other group{'s' * (n != 1)} and in {kind['nowhere']}: "
            + "; ".join(said) + ("; …" if len(by) > pieces else ""))


def usage(peers, evalroot, parts, part, group, commits, refs, against, known):
    """`ai.usage.<aspect>` for one group: how close its code is to the others'
    (other groups, or the AI solutions), and where. Comments placed like the
    other side's make it unusually close whatever its rank; a piece of TEXTS
    the other side has too, word for word or reworded, makes it copied.
    `commits` is {part: {group: {repo, commit}}}."""
    reasons, signs, best, said, flagged, copied, asked, hints, late, alike, shown = [], [], 1.0, {}, False, {}, [], [], [], {}, {}
    here = commits[part]
    for lang in LANGS:
        got = pairs(peers, part, lang, refs, against["among"])
        if not got or group not in got[0]:
            continue
        near, rank = got
        k = against["nearest"]
        mine, n = near[group], len(rank)
        best = min(best, rank[group] / n)
        name = lang["id"].capitalize()
        for _, b in mine[:k]:
            said.setdefault(b, []).append((name, why(peers, part, lang, group, b), there(refs, b, matches(peers, part, lang, group, b))))
        reasons.append(f"{name}: {rank[group]} of {n} groups for closeness ({against['what']}); "
                       f"nearest {'are' if k > 1 else 'is'} " + ", ".join(f"{b} ({pct(v)} alike)" for v, b in mine[:k]) + ".")
        for v, b in mine[:k]:
            both, a, o, w, m = commented(peers, part, lang, group, b, known)
            if both < PLACED or both < PLACED_SHARE * min(a, o):
                continue
            flagged = True
            reasons.append(f"With {b}, {both} of their {a} comments in the alike code sit where {b} has one too ({o} there), "
                           + (f"{w} in the same words" if w else "none in the same words")
                           + ": code from the same generator comments the same places.")
            m = there(refs, b, [m])[0]
            signs.insert(0, {"path": m["path"], "start": m["start"], "end": m["end"],
                             "note": f"comments placed like {b}'s ({both} of {a} in all the alike code)",
                             "other": {"group": b, **here[b], **m["other"]}})
        for v, b in mine[:min(2, k)] if rank[group] / n <= SOME else []:
            if v < FLOOR:
                continue
            ms = there(refs, b, matches(peers, part, lang, group, b))
            files = Counter(m["path"].rsplit("/", 1)[-1] for m in ms)
            if files:
                reasons.append(f"With {b}, the alike code is mostly in " + ", ".join(f"{p} ({k} stretch{'es' * (k != 1)})" for p, k in files.most_common(3)) + ".")
            for m in ms[:SHOWN // 2]:
                signs.append({"path": m["path"], "start": m["start"], "end": m["end"],
                              "note": f"{m['tokens']} tokens alike with {b} ({pct(v)} overall)",
                              "other": {"group": b, **here[b], **m["other"]}})
    for b, ms in echoes(peers, parts, refs, known).get(part, {}).get(group, {}).items():
        if (b in refs) == against["among"]:
            continue
        # Copied: SEVERAL pieces word for word or reworded with one group, or LONG words
        # in a row in them, of those fewer than COMMON groups have. The rest is only worded alike, a hint of the same AI tool, told after the rest.
        strong = [m for m in ms if m["how"] in ("word for word", "reworded") and m["groups"] < COMMON]
        several = len(strong) >= SEVERAL or sum(m["same"] for m in strong if m["how"] == "word for word") >= LONG
        for kind in TEXTS:
            ks = there(refs, b, [dict(m, group=b, other=dict(m["other"])) for m in ms
                                 if m["kind"] == kind["id"] and b in commits[m["other"]["part"]]])
            for m in ks:
                bad = several and any((m["path"], m["at"]) == (k["path"], k["at"]) for k in strong)
                (copied if bad else alike).setdefault(kind["id"], []).append(m)
                if bad and sum(k["group"] == b for k in copied[kind["id"]]) <= SHOWN // 2:
                    signs.insert(0, kind["sign"](b, m, commits[m["other"]["part"]][b]))
    # Every piece behind a Copied or Worded alike reason, as signs, so the page shows them under it.
    pieces = lambda kind, ks: [kind["sign"](m["group"], m, commits[m["other"]["part"]][m["group"]]) for m in ks][:KEPT]
    for kind in TEXTS:
        if ks := copied.get(kind["id"]):
            reasons.insert(0, r := f"Copied: {told(kind, ks)}.")
            shown[r] = pieces(kind, ks)
            asked += [kind["ask"](m) for m in sorted(dict(((m["path"], m["at"]), m) for m in ks).values(),
                                                     key=lambda m: -sum((k["path"], k["at"]) == (m["path"], m["at"]) for k in ks))]
        if ks := alike.get(kind["id"]):
            hints.append(r := f"Worded alike: {told(kind, ks, 2, 3)}. The same AI tool words things the same way.")
            shown[r] = pieces(kind, ks)
            late += [kind["sign"](m["group"], m, commits[m["other"]["part"]][m["group"]]) for m in ks[:SHOWN // 2]]
    reasons += hints
    if not reasons:
        return {"level": "unclear", "reasons": ["They wrote no code of their own in this part that could be compared."], "signs": []}
    level = "copied" if copied else "close" if (best <= CLOSE or flagged) and signs else "some" if best <= SOME and signs else "typical"
    out = {"level": level, "confidence": "high" if flagged or copied else "medium" if level != "typical" else "low", "reasons": reasons, "signs": signs[:SHOWN] + late[:SHOWN // 2],
           "alike": {b: {"why": " ".join(f"{name}: {t}" if len(ts) > 1 else t for name, t, _ in ts), **here[b],
                         "matches": [{k: m[k] for k in ("path", "start", "end", "tokens", "other")} for _, _, ms in ts for m in ms][:KEPT]}
                     for b, ts in said.items()}}
    if shown:
        out["evidence"] = [shown.get(r, []) for r in reasons]   # one list per reason
    n = len({m["group"] for ks in copied.values() for m in ks})
    texts = [f"{kind['noun']}s" for kind in TEXTS if copied.get(kind["id"])]
    texts = ", ".join(texts[:-1]) + " and " + texts[-1] if len(texts) > 1 else "".join(texts)
    out["summary"] = {"copied": f"{texts[0].upper() + texts[1:]} the same word for word as in {n} {against['other'].format('s' * (n != 1))}." if texts else "",
                      "close": f"Their code is unusually close to {against['others']}'" + (", comments in the same places." if flagged else "."),
                      "some": f"Their code is somewhat closer to {against['others']}' than most.",
                      "typical": f"Their code is no closer to {against['others']}' than most."}[level]
    if asked:
        out["ask"] = f"Where {'does' if len(asked) == 1 else 'do'} {' and '.join(asked[:2])} come from? {against['copied'].format('it' if len(asked) == 1 else 'them')}"
    elif level != "typical":
        out["ask"] = f"Walk us through {signs[0]['path'].rsplit('/', 1)[-1]}: how did you arrive at this design, and {against['ask']}"
    return out


def write(peers, evalroot, parts, dirs, only=()):
    """Give every group of these parts in the evaluation repository its
    `ai.usage.peers` and, when there are AI solutions, `ai.usage.reference`."""
    repos = os.path.join(peers, "repos")
    refs = references(evalroot)
    # The evaluation repository as the page names repositories (in the course's organisation).
    evalrepo = git(evalroot, "remote", "get-url", "origin").strip().removesuffix(".git").rsplit("/", 1)[-1]
    commit = git(evalroot, "rev-parse", "HEAD").strip()
    known = taught([os.path.join(evalroot, "base"), *dirs])
    # A reference's files are in the evaluation repository, under reference/<name>/.
    commits = {part: {n: {"repo": evalrepo, "commit": commit} for n in refs} for part in parts}
    undelivered = {part: [] for part in parts}
    for r in os.listdir(repos):
        g, _, p = r.partition("-")
        if p in commits and (c := graded(evalroot, p, g, os.path.join(repos, r))):
            commits[p][g] = {"repo": r, "commit": c}
        elif p in commits and not g.startswith("test-"):
            undelivered[p].append(g)
    given = markdown_given(evalroot, dirs)
    for i, part in enumerate(parts):
        prev = parts[i - 1] if i and parts[i - 1].rsplit("_", 1)[0] == part.rsplit("_", 1)[0] else None
        # Groups whose repository has no commit: the Evaluate page says "Not delivered".
        with open(os.path.join(evalroot, part, "undelivered.json"), "w") as fh:
            fh.write(json.dumps({"groups": sorted(undelivered[part])}, indent=1) + "\n")
        common = Counter(b for g, c in commits[part].items() if g not in refs
                         for b in set(blobs(os.path.join(repos, c["repo"]), c["commit"]).values()))
        folder = os.path.join(evalroot, part, "groups")
        for f in sorted(os.listdir(folder)):
            group = f[:-5].removeprefix("test-")
            path = os.path.join(folder, f)
            d = json.load(open(path))
            if group not in commits[part] or only and not group.startswith(tuple(only)):
                continue
            u = d.setdefault("ai", {}).setdefault("usage", {})
            for against in AGAINST if refs else AGAINST[:1]:
                u[against["aspect"]] = usage(peers, evalroot, parts, part, group, commits, refs, against, known)
            u.pop("markdown", None)
            c, pc = commits[part][group], prev and commits[prev].get(group)
            before = set(blobs(os.path.join(repos, pc["repo"]), pc["commit"]).values()) if pc else set()
            repo = os.path.join(repos, c["repo"])
            if md := markdown(repo, c["commit"], own_markdown(repo, c["commit"], before, given), common):
                u["markdown"] = md
            with open(path, "w") as fh:
                fh.write(json.dumps(d, indent=1, ensure_ascii=False) + "\n")
            print(part, f[:-5], *(f"{a}={u[a]['level']}" for a in ("peers", "reference", "markdown") if a in u))


def reports(peers, evalroot, parts, dirs=()):
    """Write each part's report sentences to PEERS/out/<part>/reports.json
    ({group: [[path, page, sentence]]}) and the course's (the statements, and
    the course's PDFs groups keep in their repositories) to PEERS/out/course.json.
    A group's report is the PDF its file in the evaluation repository names, or
    else every PDF new in the part and in no other group's repository. Each part's
    markdown sentences (own_markdown, and the AI solutions') go to
    PEERS/out/<part>/markdown.json, and the course's markdown to course.json."""
    repos = os.path.join(peers, "repos")
    course, guides = [], {}
    folder = os.path.join(evalroot, "statements")
    for f in sorted(os.listdir(folder)) if os.path.isdir(folder) else ():
        if f.endswith(".pdf"):
            course += [t for _, t in sentences(open(os.path.join(folder, f), "rb").read())]
    coursepdf = lambda q: any(re.search(x, q, re.I) for x in COURSE_PDFS)
    given = markdown_given(evalroot, dirs)
    for f in given.values():
        course += [t for _, t in md_sentences(open(f, errors="replace").read())]
    refs = {}
    for n, d in references(evalroot).items():
        for root, _, files in os.walk(d):
            for f in files:
                if f.lower().endswith(MARKDOWN):
                    refs.setdefault(n, []).extend([os.path.relpath(os.path.join(root, f), d), line, t]
                                                  for line, t in md_sentences(open(os.path.join(root, f), errors="replace").read()))
    for i, part in enumerate(parts):
        prev = parts[i - 1] if i and parts[i - 1].rsplit("_", 1)[0] == part.rsplit("_", 1)[0] else None
        found, md = {}, {}
        for r in sorted(os.listdir(repos)):
            g, _, p = r.partition("-")
            repo = os.path.join(repos, r)
            if p != part or not (c := graded(evalroot, part, g, repo)):
                continue
            before = set()
            if prev and (pc := graded(evalroot, prev, g, prepo := os.path.join(repos, f"{g}-{prev}"))):
                before = set(blobs(prepo, pc).values())
            md[g] = (repo, own_markdown(repo, c, before, given))
            f = os.path.join(evalroot, part, "groups", f"{g}.json")
            named = (json.load(open(f)).get("report") or {}).get("path") if os.path.exists(f) else None
            pdfs = {q: b for q, b in blobs(repo, c).items() if q.lower().endswith(".pdf")}
            for q, b in pdfs.items():
                if coursepdf(q):
                    guides.setdefault(b, repo)
            found[g] = (repo, {q: b for q, b in pdfs.items() if q == named} if named in pdfs else
                        {q: b for q, b in pdfs.items() if b not in before and not coursepdf(q)})
        shared = Counter(b for _, mine in found.values() for b in set(mine.values()))
        for g, (repo, mine) in found.items():
            for b in mine.values():
                if shared[b] >= COMMON:
                    guides.setdefault(b, repo)
        out = {}
        for g, (repo, mine) in found.items():
            for q, b in sorted(mine.items()):
                if shared[b] < 2:
                    data = subprocess.run(["git", "-C", repo, "cat-file", "blob", b], capture_output=True, check=True).stdout
                    try:
                        out.setdefault(g, []).extend([q, page, t] for page, t in sentences(data))
                    except Exception as e:  # a PDF PyMuPDF can't read is no report
                        print(f"{part} {g}: {q}: {e}", file=sys.stderr)
        os.makedirs(os.path.join(peers, "out", part), exist_ok=True)
        with open(os.path.join(peers, "out", part, "reports.json"), "w") as fh:
            json.dump(out, fh, ensure_ascii=False)
        print(f"{part}: {len(out)} reports", flush=True)
        # Markdown as in COMMON groups' repositories was handed out some way we don't hold.
        common = Counter(b for _, mine in md.values() for b in set(mine.values()))
        out = dict(refs)
        for g, (repo, mine) in md.items():
            for q, b in sorted(mine.items()):
                if common[b] < COMMON:
                    text = subprocess.run(["git", "-C", repo, "cat-file", "blob", b], capture_output=True, check=True).stdout.decode(errors="replace")
                    out.setdefault(g, []).extend([q, line, t] for line, t in md_sentences(text))
        with open(os.path.join(peers, "out", part, "markdown.json"), "w") as fh:
            json.dump(out, fh, ensure_ascii=False)
        print(f"{part}: markdown of {len(out) - len(refs)} groups", flush=True)
    for b, repo in guides.items():
        data = subprocess.run(["git", "-C", repo, "cat-file", "blob", b], capture_output=True, check=True).stdout
        course += [t for _, t in sentences(data)]
    with open(os.path.join(peers, "out", "course.json"), "w") as fh:
        json.dump(sorted(set(course)), fh, ensure_ascii=False)
    print(f"course: {len(set(course))} sentences from the statements and {len(guides)} PDFs in groups' repositories")


# Options that take a value: --handout <dir> (course material, any number),
# --course-pdf <regex> (names of course PDFs in groups' repositories),
# --only <group prefix> (with --write, only these groups' files).
VALUED = ("--handout", "--course-pdf", "--only")


def main():
    args = sys.argv[1:]
    given_ = lambda flag: [args[i + 1] for i, a in enumerate(args) if a == flag]
    dirs, only = given_("--handout"), given_("--only")
    COURSE_PDFS.extend(given_("--course-pdf"))
    peers, evalroot, *parts = [a for i, a in enumerate(args) if a not in VALUED + ("--write", "--reports") and (not i or args[i - 1] not in VALUED)]
    if "--write" in args:
        return write(peers, evalroot, parts, dirs, only)
    reports(peers, evalroot, parts, dirs)
    if "--reports" in args:
        return
    given = handed_out([os.path.join(evalroot, "base"), *dirs])
    repos = os.path.join(peers, "repos")
    groups = sorted({r.split("-")[0] for r in os.listdir(repos)})
    summary = {}
    for i, part in enumerate(parts):
        prev = parts[i - 1] if i and parts[i - 1].rsplit("_", 1)[0] == part.rsplit("_", 1)[0] else None
        for lang in LANGS:
            work = os.path.join(peers, "work", part, lang["id"])
            shutil.rmtree(work, ignore_errors=True)
            handout(evalroot, part, lang, os.path.join(work, "_base"), dirs)
            wrote = {}
            for g in groups:
                repo = os.path.join(repos, f"{g}-{part}")
                c = os.path.isdir(repo) and graded(evalroot, part, g, repo)
                if not c:
                    continue
                before = set()
                if prev:
                    prepo = os.path.join(repos, f"{g}-{prev}")
                    pc = os.path.isdir(prepo) and graded(evalroot, prev, g, prepo)
                    if pc:
                        before = set(blobs(prepo, pc).values())
                files = {p: b for p, b in blobs(repo, c).items() if own(p, lang) and b not in before}
                mine = {}
                for p, b in sorted(files.items()):
                    data = subprocess.run(["git", "-C", repo, "cat-file", "blob", b],
                                          capture_output=True, check=True).stdout
                    if same(data) not in given and same(data) not in map(same, mine.values()):
                        mine[p] = data
                wrote[g] = mine
            # A file identical in several groups was handed out some way we don't hold.
            groups_with = Counter(k for mine in wrote.values() for k in {same(d) for d in mine.values()})
            refs = references(evalroot)
            for n, d in references(evalroot).items():
                wrote[n] = {}
                for root, _, files in os.walk(d):
                    for f in files:
                        p = os.path.relpath(os.path.join(root, f), d)
                        data = open(os.path.join(root, f), "rb").read()
                        if own(p, lang) and same(data) not in given and same(data) not in map(same, wrote[n].values()):
                            wrote[n][p] = data
            kept = 0
            for g, mine in wrote.items():
                mine = {p: d for p, d in mine.items() if g in refs or groups_with[same(d)] < COMMON}
                for p, data in mine.items():
                    t = os.path.join(work, "subs", g, p)
                    os.makedirs(os.path.dirname(t), exist_ok=True)
                    with open(t, "wb") as fh:
                        fh.write(data)
                kept += bool(mine)
            out = os.path.join(peers, "out", part, lang["id"])
            os.makedirs(out, exist_ok=True)
            print(f"{part} {lang['id']}: {kept} groups wrote some", flush=True)
            if kept < 2:
                continue
            base = os.path.join(work, "_base")
            subprocess.run(["java", "-jar", os.path.join(peers, "tools", "jplag.jar"),
                            "-l", lang["id"], "-M", "RUN", "--overwrite", "--csv-export",
                            "--normalize" if lang["id"] == "java" else "--cluster-skip",
                            *(["-bc", base] if os.path.isdir(base) else []),
                            "-r", os.path.join(out, "result.jplag"), os.path.join(work, "subs")],
                           check=True, stdout=subprocess.DEVNULL)
            summary[f"{part}/{lang['id']}"] = kept
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
