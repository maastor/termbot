"""Summarize .tmp/{unit,int-main}.json and optional int-legacy.json and perf.json.

Vitest startTime is milliseconds since the epoch. If recorded by the runner,
appRevision and serverRevision are commit IDs, not branch or tag names.
"""
import json
import math
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


def load(path, problems):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError()
        return data
    except OSError:
        problems.append(f"{path}: missing or unreadable")
    except ValueError:
        problems.append(f"{path}: invalid JSON report")
    return {}


def revision(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{7,40}", value):
        return f"`{value}`"
    return "not recorded"


def summarize(path, label, problems, details):
    report = load(path, problems)
    counts = Counter()
    details.extend(["", f"## {label} (`{path}`)", ""])
    start = report.get("startTime")
    if type(start) in (int, float) and start > 0:
        try:
            details.append(f"- Started: {datetime.fromtimestamp(start / 1000, timezone.utc).isoformat()}")
        except (OverflowError, ValueError, OSError):
            problems.append(f"{path}: invalid startTime")
    details.append(f"- termBot revision: {revision(report.get('appRevision'))}")
    if label != "Unit":
        details.append(f"- Maestro revision: {revision(report.get('serverRevision'))}")

    if report.get("success") is not True:
        problems.append(f"{path}: runner did not report success")
    for field in ("numFailedTestSuites", "numRuntimeErrorTestSuites", "errors", "unhandledErrors", "error", "wasInterrupted"):
        if report.get(field):
            problems.append(f"{path}: runner reported {field}")
    snapshot = report.get("snapshot")
    if isinstance(snapshot, dict) and snapshot.get("failure"):
        problems.append(f"{path}: snapshot failure")

    files = report.get("testResults")
    if not isinstance(files, list):
        problems.append(f"{path}: invalid testResults")
        files = []
    for file in files:
        if (not isinstance(file, dict) or not isinstance(file.get("name"), str)
                or not file["name"].strip() or not isinstance(file.get("assertionResults"), list)):
            problems.append(f"{path}: invalid file result")
            continue
        name = file["name"].replace("\\", "/")
        name = "test/" + name.rsplit("/test/", 1)[1] if "/test/" in name else name
        details.extend(["", f"### `{name}`", ""])
        cases = file["assertionResults"]
        if (not cases or file.get("status") not in (None, "passed", "pending", "skipped")
                or file.get("testExecError") or file.get("message") or file.get("errors") or file.get("error")):
            problems.append(f"{path}: file error or no cases in `{name}`")
        per_file = Counter()
        for case in cases:
            if not isinstance(case, dict):
                case = {}
            status = case.get("status")
            if status in ("pending", "skipped", "todo", "disabled"):
                result = "skip"
            elif status in ("passed", "failed"):
                result = status
            else:
                result = "error"
            per_file[result] += 1
            parents = case.get("ancestorTitles")
            titles = parents if isinstance(parents, list) else []
            title = case.get("fullName") or " › ".join(map(str, [*titles, case.get("title", "(unnamed)")]))
            details.append(f"- {result}: {title}")
        if file.get("status") in ("pending", "skipped") and per_file["passed"]:
            problems.append(f"{path}: skipped file reports passing cases in `{name}`")
        counts.update(per_file)
        details.append(f"\n{per_file['passed']} passed, {per_file['failed']} failed, {per_file['skip']} skipped, {per_file['error']} unknown.")

    if counts["passed"] + counts["failed"] == 0:
        problems.append(f"{path}: no executed tests")
    if counts["failed"] or counts["error"]:
        problems.append(f"{path}: failed or unrecognized test outcomes")
    for key, expected in (("numTotalTests", sum(counts.values())), ("numPassedTests", counts["passed"]),
                          ("numFailedTests", counts["failed"])):
        if key in report and (type(report[key]) is not int or report[key] != expected):
            problems.append(f"{path}: {key} disagrees with recorded cases")
    return counts


def main():
    tmp = Path(".tmp")
    problems, details = [], []
    ref = load(Path("server.compat.json"), problems).get("sourceRef")
    summary = ["| Suite | Pass | Fail | Skip | Unknown |", "|---|---:|---:|---:|---:|"]
    total = Counter()
    for label, filename in (("Unit", "unit.json"), ("Integration", "int-main.json"), ("Legacy", "int-legacy.json")):
        path = tmp / filename
        if label == "Legacy" and not path.exists():
            continue
        counts = summarize(path, label, problems, details)
        summary.append(f"| {label} | {counts['passed']} | {counts['failed']} | {counts['skip']} | {counts['error']} |")
        if label != "Legacy":
            total.update(counts)
    summary.append(f"| **Primary total** | **{total['passed']}** | **{total['failed']}** | **{total['skip']}** | **{total['error']}** |")

    perf = tmp / "perf.json"
    if perf.exists():
        samples = load(perf, problems)
        if not samples:
            problems.append(f"{perf}: no measurements")
        metrics = ("frames", "avgMs", "p50Ms", "p95Ms", "slowestMs", "firstPaintMs", "openMs")
        details.extend(["", f"## Performance (`{perf}`, collected separately)", ""])
        for scenario, sample in samples.items():
            values = []
            if isinstance(sample, dict):
                for key in metrics:
                    value = sample.get(key)
                    if (type(value) is int or type(value) is float and math.isfinite(value)) and value >= 0:
                        values.append(f"{key}: {value}")
            if values:
                details.append(f"- {scenario}: {', '.join(values)}")
            else:
                problems.append(f"{perf}: no measurements for {scenario}")

    output = Path("TEST-REPORT.md")
    if output.exists() and "> Historical snapshot" in output.read_text(encoding="utf-8"):
        tmp.mkdir(exist_ok=True)
        output = tmp / output.name
    lines = [
        "# termBot test report", "",
        "**Failed or incomplete**" if problems else "No failures reported in the supplied results.",
        "", *[f"- {issue}" for issue in problems], "",
        f"Configured Maestro source ref: `{ref or 'not recorded'}`. This does not identify the tested revision.",
        "", *summary, *details, "",
    ]
    output.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote {output}")
    return int(bool(problems))


if __name__ == "__main__":
    raise SystemExit(main())
