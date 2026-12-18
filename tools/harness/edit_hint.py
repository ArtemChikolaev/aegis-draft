"""Non-blocking PostToolUse context for Claude Code and Codex."""
import json
from pathlib import Path
import re
import sys


def hints(event):
    tool = event.get("tool_input") or {}
    if event.get("tool_name") == "apply_patch":
        paths = re.findall(r"^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$",
                           tool.get("command", ""), re.M)
    else:
        paths = [tool.get("file_path", "")]
    root = Path(__file__).resolve().parents[2]
    for name in paths:
        path = (Path(event.get("cwd") or root) / name).resolve()
        if not path.is_relative_to(root):
            continue
        rel = path.relative_to(root).as_posix()
        if rel.startswith("schema/") and rel.endswith(".schema.json"):
            yield "Синхронизируй pipeline/internal/model и web/src/types/data.ts вручную. Проверь make data-check."
        elif rel.startswith("web/public/data/") and rel.endswith(".json"):
            yield "Боевой набор обновляет data-refresh. Проверь происхождение diff и make data-check."
        elif rel.startswith("pipeline/internal/rating/") and rel.endswith(".go") and not rel.endswith("_test.go"):
            yield "При изменении формулы, весов или окна обнови rating.ModelVersion."


if __name__ == "__main__":
    messages = list(dict.fromkeys(hints(json.load(sys.stdin))))
    if messages:
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PostToolUse", "additionalContext": "\n".join(messages)
        }}, ensure_ascii=False))
