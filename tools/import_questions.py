"""tests.xlsx -> data/questions.json.
Формат xlsx: A=№, B=вопрос, C..F=варианты, в конце каждого варианта [corct] или [wrong].
Запуск: python tools/import_questions.py tests.xlsx
"""
import json, re, sys
from openpyxl import load_workbook

ws = load_workbook(sys.argv[1]).worksheets[0]
qs = []
for r in ws.iter_rows(min_row=2, values_only=True):
    if not r[1]:
        continue
    opts = []
    for cell in r[2:6]:
        if not cell:
            continue
        m = re.match(r"^(.*?)\s*\[(corct|correct|wrong)\]\s*$", str(cell), re.S)
        if not m:
            sys.exit(f"Вопрос {r[0]}: у варианта нет метки [corct]/[wrong]: {cell}")
        opts.append({"text": m.group(1).strip(), "correct": m.group(2) != "wrong"})
    if len(opts) != 4 or not any(o["correct"] for o in opts):
        sys.exit(f"Вопрос {r[0]}: нужно 4 варианта и минимум 1 правильный")
    qs.append({"id": len(qs) + 1, "text": str(r[1]).strip(), "options": opts})
json.dump(qs, open("data/questions.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("вопросов:", len(qs), "| с 1 верным:", sum(1 for q in qs if sum(o["correct"] for o in q["options"]) == 1),
      "| с несколькими:", sum(1 for q in qs if sum(o["correct"] for o in q["options"]) > 1))
