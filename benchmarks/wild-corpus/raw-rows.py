#!/usr/bin/env python3
"""Dump the raw XLSForm rows behind a finding, for manual inspection.

Usage: raw-rows.py <form.xlsx> <name1,name2,...> [list_name1,list_name2,...]
A name "#<row>" selects that survey row (for cht-conf's generated_note_name_<row> notes).
Prints JSON: survey rows (row number, type, name, relevance, label) for the given names and the
groups that contain them, plus choices rows for the given list names.
"""
import json
import sys

import openpyxl


def norm(h):
    return str(h).strip().lower() if h is not None else ""


def main():
    path, names = sys.argv[1], [n for n in sys.argv[2].split(",") if n]
    lists = [n for n in (sys.argv[3].split(",") if len(sys.argv) > 3 else []) if n]
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = {"survey": [], "choices": [], "groups": []}
    sheets = {s.lower(): s for s in wb.sheetnames}
    if "survey" not in sheets:
        print(json.dumps({"error": "no survey sheet"}))
        return
    ws = wb[sheets["survey"]]
    rows = list(ws.iter_rows(values_only=True))
    header = [norm(h) for h in rows[0]]

    def col(*cands):
        for c in cands:
            if c in header:
                return header.index(c)
        for i, h in enumerate(header):
            if any(h.startswith(c) for c in cands):
                return i
        return None

    ci = {
        "type": col("type"),
        "name": col("name"),
        "relevance": col("relevant", "relevance"),
        "label": col("label::english (en)", "label::english", "label::en", "label"),
        "calculation": col("calculation"),
    }
    stack = []
    for rn, r in enumerate(rows[1:], start=2):
        get = lambda k: (str(r[ci[k]]).strip() if ci[k] is not None and ci[k] < len(r) and r[ci[k]] is not None else "")
        t, n = get("type"), get("name")
        if t.startswith("begin") and ("group" in t or "repeat" in t):
            stack.append({"row": rn, "type": t, "name": n, "relevance": get("relevance"), "label": get("label")})
        elif t.startswith("end") and stack:
            stack.pop()
        # "#84" selects survey row 84 (cht-conf names an unnamed note row "generated_note_name_84").
        if n in names or f"#{rn}" in names:
            out["survey"].append(
                {"row": rn, "type": t, "name": n, "relevance": get("relevance"), "calculation": get("calculation"),
                 "label": get("label"), "groups": [g["name"] for g in stack if g["name"] != n]}
            )
            for g in stack:
                if g["name"] != n and g not in out["groups"]:
                    out["groups"].append(g)
    if lists and "choices" in sheets:
        cs = list(wb[sheets["choices"]].iter_rows(values_only=True))
        ch = [norm(h) for h in cs[0]]
        li = ch.index("list_name") if "list_name" in ch else (ch.index("list name") if "list name" in ch else 0)
        ni = ch.index("name") if "name" in ch else 1
        lab = next((i for i, h in enumerate(ch) if h.startswith("label")), None)
        for rn, r in enumerate(cs[1:], start=2):
            if r and len(r) > li and r[li] is not None and str(r[li]).strip() in lists:
                out["choices"].append({"row": rn, "list_name": str(r[li]).strip(), "name": str(r[ni]).strip() if r[ni] is not None else "",
                                       "label": str(r[lab]).strip() if lab is not None and lab < len(r) and r[lab] is not None else ""})
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
