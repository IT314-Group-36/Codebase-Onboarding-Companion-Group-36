import csv
import json
import html
from pathlib import Path
from collections import Counter
from datetime import datetime, timezone

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak
)

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"
REPORTS = ROOT / "reports"
REPORTS.mkdir(exist_ok=True)

# New filenames: original reports are never overwritten.
PREFIX = "nft_final"
generated = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

# Read original JSON reports without modifying them.
all_tests = []
source_counts = {}
for path in sorted(RESULTS.glob("*_report.json")):
    data = json.loads(path.read_text(encoding="utf-8"))
    tests = data.get("tests", [])
    source_counts[path.name] = len(tests)

    for test in tests:
        row = dict(test)
        row["source"] = path.name
        row["original_status"] = str(test.get("status", "")).upper()
        row["final_status"] = row["original_status"]

        # This specific recorded PASS did not execute the real ownership check.
        if path.name == "security_report.json" and test.get("test_id") == "SEC-02":
            row["final_status"] = "BLOCKED"
            row["review_note"] = (
                "Original PASS was not supported: resource ownership check "
                "was skipped because the required repository precondition was absent."
            )
        else:
            row["review_note"] = ""

        all_tests.append(row)

# Count original executions and unique IDs.
original_total = len(all_tests)
unique_ids = set(str(t.get("test_id", "")) for t in all_tests)
original_counts = Counter(t["original_status"] for t in all_tests)
final_counts = Counter(t["final_status"] for t in all_tests)

# Supplemental IDOR check was executed separately; it is not part of original JSON totals.
supplemental = {
    "test_id": "SEC-06",
    "name": "Repository ownership / IDOR verification",
    "status": "PASS",
    "evidence": "User A (owner): HTTP 200; User B (non-owner): HTTP 404",
    "note": "One existing synthetic repository was checked using API-generated session tokens. No token values were saved."
}

# Defects: distinguish confirmed execution findings from observations requiring further validation.
defects = [
    ["DEF-001", "Medium", "Frontend/api.js", "getFileContent silently falls back on HTTP errors; visible error handling needs reproduction.", "Code-review observation", "Needs confirmation"],
    ["DEF-002", "Medium", "Frontend/QAPage", "searchCode failures may be silently swallowed.", "Code-review observation", "Needs confirmation"],
    ["DEF-003", "High", "Frontend/api.js", "SSE JSON.parse lacks a visible try/catch in the audited code.", "Code-review observation", "Needs confirmation"],
    ["DEF-004", "Low", "Frontend/ConnectRepoPage", "Polling uses a fixed 1500 ms interval without exponential backoff.", "Code-review observation", "Needs confirmation"],
    ["DEF-005", "Low", "Frontend/Sidebar", "GET /repos may be fetched again on route changes.", "Code-review observation", "Needs confirmation"],
    ["DEF-006", "Low", "Frontend/graphAdapter", "Bare-array input handling may leave rawEdges/rawStats undefined.", "Code-review observation", "Needs confirmation"],
    ["DEF-007", "Low", "Nginx/Vercel configuration", "CSP Report-Only configuration was observed; effective deployed policy needs verification.", "Configuration observation", "Needs confirmation"],
    ["DEF-008", "Medium", "FastAPI direct API port", "X-Content-Type-Options: nosniff was missing on the direct API response during testing.", "SEC-04 / SRV-03 evidence", "Confirmed observation"],
    ["DEF-009", "Medium", "Repository ingestion", "A 200 KB request was accepted; no documented maximum request size was established in this test.", "VOL-01 boundary result", "Policy clarification required"],
    ["DEF-010", "Medium", "API under high concurrency", "Stress run showed substantial latency degradation and request errors at 50 and 100 virtual users.", "STRESS-01 evidence", "Confirmed performance limitation"],
]

limitations = [
    ["Security", "Original security SEC-02 resource ownership check was skipped; it is classified BLOCKED in this report."],
    ["IDOR", "Supplemental SEC-06 passed for one existing synthetic repository; it does not prove every resource endpoint is protected."],
    ["Performance", "Stress test showed degradation at high concurrency; original PASS labels should not be interpreted as meeting an unstated performance SLA."],
    ["Rate limiting", "120 rapid requests produced no 429 response; rate limiting was not demonstrated by this run."],
    ["Volume", "Database reltuples estimate was -1 (unknown estimate); exact row count was not verified by that measurement."],
    ["GUI", "GUI checks inspected HTML, assets and SPA routes; no full visual/manual interaction test was performed."],
    ["Usability", "Automated HTML/CSS checks were performed; no human usability sessions were conducted."],
    ["Compatibility", "User-Agent headers were varied; actual cross-browser and physical mobile-device testing was not performed."],
    ["Load", "Results are from the isolated local NFT environment and should not be treated as production capacity guarantees."],
    ["LLM / integrations", "LLM and external integrations were disabled in the isolated test environment; those paths were not validated."],
]

# CSV 1: concise test results.
results_csv = REPORTS / f"{PREFIX}_results.csv"
with results_csv.open("w", newline="", encoding="utf-8-sig") as f:
    writer = csv.writer(f)
    writer.writerow(["Test ID", "Test Name", "Final Status", "Source", "Review Note"])
    for t in all_tests:
        writer.writerow([
            t.get("test_id", ""), t.get("name", ""), t["final_status"],
            t["source"], t["review_note"]
        ])

# CSV 2: detailed register including findings and metrics.
register_csv = REPORTS / f"{PREFIX}_test_register.csv"
with register_csv.open("w", newline="", encoding="utf-8-sig") as f:
    writer = csv.writer(f)
    writer.writerow([
        "Test ID", "Test Name", "Original Status", "Final Status",
        "Source", "Duration (s)", "Findings", "Metrics", "Review Note"
    ])
    for t in all_tests:
        writer.writerow([
            t.get("test_id", ""), t.get("name", ""), t["original_status"],
            t["final_status"], t["source"], t.get("duration_s", ""),
            " | ".join(map(str, t.get("findings", []))),
            json.dumps(t.get("metrics", {}), ensure_ascii=False),
            t["review_note"]
        ])

# Excel workbook.
wb = Workbook()
ws = wb.active
ws.title = "Summary"
ws.append(["CODEVERSE - NFT FINAL REPORT"])
ws.append(["Generated", generated])
ws.append(["Original recorded executions", original_total])
ws.append(["Distinct original test IDs", len(unique_ids)])
ws.append(["Original raw status counts", json.dumps(dict(original_counts))])
ws.append(["Reviewed final status counts", json.dumps(dict(final_counts))])
ws.append(["Supplemental verification", "SEC-06 PASS (reported separately; not included in original totals)"])
ws.append([])
ws.append(["Source JSON", "Recorded executions"])
for source, count in source_counts.items():
    ws.append([source, count])

def style_header(sheet, row=1):
    for cell in sheet[row]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="1F4E78")
        cell.alignment = Alignment(wrap_text=True, vertical="top")

for cell in ws[1]:
    cell.font = Font(bold=True, size=16, color="1F4E78")
ws.column_dimensions["A"].width = 38
ws.column_dimensions["B"].width = 90

wt = wb.create_sheet("Test Register")
wt.append(["Test ID", "Test Name", "Original Status", "Final Status", "Source",
           "Duration (s)", "Findings", "Metrics", "Review Note"])
for t in all_tests:
    wt.append([
        t.get("test_id", ""), t.get("name", ""), t["original_status"],
        t["final_status"], t["source"], t.get("duration_s", ""),
        " | ".join(map(str, t.get("findings", []))),
        json.dumps(t.get("metrics", {}), ensure_ascii=False),
        t["review_note"]
    ])
style_header(wt)
for col, width in enumerate([14, 38, 16, 16, 32, 14, 65, 55, 65], start=1):
    wt.column_dimensions[chr(64 + col)].width = width
wt.freeze_panes = "A2"
wt.auto_filter.ref = wt.dimensions

wd = wb.create_sheet("Defect Register")
wd.append(["Defect ID", "Severity", "Component", "Description", "Evidence Type", "Assessment"])
for d in defects:
    wd.append(d)
style_header(wd)
for col, width in enumerate([14, 14, 28, 75, 32, 30], start=1):
    wd.column_dimensions[chr(64 + col)].width = width
wd.freeze_panes = "A2"
wd.auto_filter.ref = wd.dimensions

wl = wb.create_sheet("Limitations")
wl.append(["Area", "Limitation / interpretation"])
for item in limitations:
    wl.append(item)
style_header(wl)
wl.column_dimensions["A"].width = 22
wl.column_dimensions["B"].width = 110

wsup = wb.create_sheet("Supplemental")
wsup.append(["Test ID", "Test Name", "Status", "Evidence", "Note"])
wsup.append([
    supplemental["test_id"], supplemental["name"], supplemental["status"],
    supplemental["evidence"], supplemental["note"]
])
style_header(wsup)
for col, width in enumerate([14, 38, 14, 75, 90], start=1):
    wsup.column_dimensions[chr(64 + col)].width = width

xlsx_path = REPORTS / f"{PREFIX}_workbook.xlsx"
wb.save(xlsx_path)

# PDF report.
pdf_path = REPORTS / f"{PREFIX}_report.pdf"
styles = getSampleStyleSheet()
story = [
    Paragraph("CODEVERSE - Non-Functional Testing Final Report", styles["Title"]),
    Paragraph(f"Generated: {generated}", styles["Normal"]),
    Spacer(1, 0.3 * cm),
    Paragraph("1. Execution Summary", styles["Heading2"]),
    Paragraph(
        f"Original recorded executions: {original_total}. "
        f"Distinct original test IDs: {len(unique_ids)}. "
        f"Original raw statuses: {dict(original_counts)}. "
        f"Reviewed final statuses: {dict(final_counts)}.",
        styles["BodyText"]
    ),
    Paragraph(
        "Supplemental SEC-06 IDOR verification: PASS, reported separately "
        "and excluded from the original execution totals.",
        styles["BodyText"]
    ),
    Spacer(1, 0.25 * cm),
    Paragraph("2. Test Results", styles["Heading2"]),
]
table_data = [["ID", "Test", "Status", "Source"]]
for t in all_tests:
    table_data.append([
        str(t.get("test_id", "")),
        Paragraph(html.escape(str(t.get("name", ""))[:110]), styles["BodyText"]),
        t["final_status"],
        Paragraph(html.escape(t["source"]), styles["BodyText"])
    ])
tbl = Table(table_data, colWidths=[2.0*cm, 7.5*cm, 2.5*cm, 5.5*cm], repeatRows=1)
tbl.setStyle(TableStyle([
    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F4E78")),
    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
    ("GRID", (0, 0), (-1, -1), 0.35, colors.grey),
    ("FONTSIZE", (0, 0), (-1, -1), 7),
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F2F5F8")]),
]))
story.extend([tbl, PageBreak(), Paragraph("3. Defect Register", styles["Heading2"])])
defect_data = [["ID", "Severity", "Component", "Description", "Assessment"]]
for d in defects:
    defect_data.append([
        d[0], d[1], Paragraph(html.escape(d[2]), styles["BodyText"]),
        Paragraph(html.escape(d[3]), styles["BodyText"]),
        Paragraph(html.escape(d[5]), styles["BodyText"])
    ])
dt = Table(defect_data, colWidths=[1.5*cm, 1.7*cm, 3.2*cm, 8.5*cm, 3.0*cm], repeatRows=1)
dt.setStyle(TableStyle([
    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F4E78")),
    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
    ("GRID", (0, 0), (-1, -1), 0.35, colors.grey),
    ("FONTSIZE", (0, 0), (-1, -1), 7),
    ("VALIGN", (0, 0), (-1, -1), "TOP"),
]))
story.extend([dt, Spacer(1, 0.3*cm), Paragraph("4. Test Limitations", styles["Heading2"])])
for area, note in limitations:
    story.append(Paragraph(f"<b>{html.escape(area)}:</b> {html.escape(note)}", styles["BodyText"]))
    story.append(Spacer(1, 0.12*cm))
story.append(Paragraph("5. Supplemental IDOR Verification", styles["Heading2"]))
story.append(Paragraph(
    f"{supplemental['test_id']} - {supplemental['name']}: {supplemental['status']}. "
    f"{html.escape(supplemental['evidence'])}. {html.escape(supplemental['note'])}",
    styles["BodyText"]
))
doc = SimpleDocTemplate(str(pdf_path), pagesize=landscape(A4),
                        rightMargin=1.2*cm, leftMargin=1.2*cm,
                        topMargin=1.2*cm, bottomMargin=1.2*cm)
doc.build(story)

# HTML dashboard.
html_path = REPORTS / f"{PREFIX}_dashboard.html"
rows = []
for t in all_tests:
    rows.append(
        "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>".format(
            html.escape(str(t.get("test_id", ""))),
            html.escape(str(t.get("name", ""))),
            html.escape(t["final_status"]),
            html.escape(t["source"])
        )
    )
html_doc = f"""<!doctype html>
<html><head><meta charset="utf-8"><title>CODEVERSE NFT Final Report</title>
<style>
body{{font-family:Arial,sans-serif;margin:30px;color:#243247}}
h1,h2{{color:#1f4e78}} table{{border-collapse:collapse;width:100%;margin:16px 0}}
th,td{{border:1px solid #ccc;padding:8px;text-align:left;font-size:13px}}
th{{background:#1f4e78;color:white}} tr:nth-child(even){{background:#f2f5f8}}
.note{{padding:12px;background:#f4f6f8;margin:12px 0}}
</style></head><body>
<h1>CODEVERSE - NFT Final Report</h1><p>Generated: {generated}</p>
<div class="note"><b>Original executions:</b> {original_total} |
<b>Distinct original test IDs:</b> {len(unique_ids)} |
<b>Reviewed status counts:</b> {html.escape(str(dict(final_counts)))}</div>
<p>SEC-06 supplemental IDOR verification: PASS - User A HTTP 200; User B HTTP 404.
This supplemental check is not included in the original execution totals.</p>
<h2>Test Results</h2><table><tr><th>ID</th><th>Test</th><th>Final Status</th><th>Source</th></tr>
{''.join(rows)}</table>
<h2>Defect Register</h2><table><tr><th>ID</th><th>Severity</th><th>Component</th><th>Description</th><th>Assessment</th></tr>
{''.join('<tr>'+''.join('<td>'+html.escape(str(v))+'</td>' for v in d)+'</tr>' for d in defects)}
</table>
<h2>Limitations</h2><ul>
{''.join('<li><b>'+html.escape(a)+':</b> '+html.escape(b)+'</li>' for a,b in limitations)}
</ul></body></html>"""
html_path.write_text(html_doc, encoding="utf-8")

print("FINAL REPORT FILES CREATED:")
for path in [results_csv, register_csv, xlsx_path, pdf_path, html_path]:
    print(f"{path.name} | {path.stat().st_size} bytes")
print("Original JSON and CSV evidence was not modified.")
print(f"Original executions: {original_total}; distinct IDs: {len(unique_ids)}")
print("Reviewed status counts:", dict(final_counts))
print("Supplemental SEC-06:", supplemental["status"], "(separate)")
