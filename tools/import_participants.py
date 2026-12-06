"""Список участников (xlsx) -> data/participants.json.
Используется ТОЛЬКО тег, имя и город. Телефоны и даты рождения в проект не попадают.
Запуск: python tools/import_participants.py путь/к/списку.xlsx
"""
import json, re, sys
from openpyxl import load_workbook

def norm(tag):
    t = str(tag or "").strip()
    t = re.sub(r"^(https?://)?(t\.me/|telegram\.me/)", "", t, flags=re.I)
    t = t.strip().lstrip("@").strip().rstrip(",.;").lower()
    return t if re.fullmatch(r"[a-z0-9_]{4,32}", t) else None

wb = load_workbook(sys.argv[1], data_only=True)
ws = wb.worksheets[0]
hdr = [str(c.value or "").strip() for c in ws[1]]
col = {h: i for i, h in enumerate(hdr)}
out, skipped, seen = [], 0, set()
for r in ws.iter_rows(min_row=2, values_only=True):
    tag = norm(r[col["Telegram тег"]])
    if not tag:
        skipped += 1
        continue
    if tag in seen:
        continue
    seen.add(tag)
    first = str(r[col["Имя"]] or "").strip()
    last = str(r[col["Фамилия"]] or "").strip()
    out.append({"tag": tag, "first": first, "last": last, "city": str(r[col["Город"]] or "").strip()})
json.dump(out, open("data/participants.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(f"допущено: {len(out)}, пропущено (нет/некорректный тег): {skipped}")
