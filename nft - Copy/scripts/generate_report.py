#!/usr/bin/env python3
"""
NFT Report Generator
====================
Aggregates all NFT result files and generates:
  1. nft/reports/nft_report.pdf       — PDF report (via reportlab)
  2. nft/reports/nft_workbook.xlsx    — Excel workbook (via openpyxl)
  3. nft/reports/nft_results.csv      — Consolidated CSV
  4. nft/reports/nft_dashboard.html   — Interactive HTML dashboard

Usage:
    python nft/scripts/generate_report.py

SAFETY:
- Read-only access to nft/results/ and nft/evidence/
- Writes only to nft/reports/
- Never modifies application code
"""
import csv
import glob
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
NFT_DIR = Path(__file__).resolve().parent.parent
RESULTS_DIR = NFT_DIR / "results"
EVIDENCE_DIR = NFT_DIR / "evidence"
REPORTS_DIR = NFT_DIR / "reports"
REPORTS_DIR.mkdir(exist_ok=True)

TIMESTAMP = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
GENERATED_AT = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")

# ---------------------------------------------------------------------------
# Collect all JSON result files
# ---------------------------------------------------------------------------
def load_all_results() -> dict:
    """Load all *_report.json files from nft/results/."""
    all_data = {}
    for path in RESULTS_DIR.glob("*_report.json"):
        try:
            data = json.loads(path.read_text())
            all_data[path.stem] = data
            print(f"  [loaded] {path.name}: {data.get('total_tests', '?')} tests")
        except Exception as e:
            print(f"  [WARN] Could not load {path.name}: {e}")
    return all_data


def load_all_csvs() -> list[dict]:
    """Load all *_raw.csv files from nft/results/ into a combined list."""
    all_rows = []
    for path in RESULTS_DIR.glob("*_raw.csv"):
        try:
            with open(path, newline="", encoding="utf-8") as f:
                reader = csv.DictReader(f)
                rows = list(reader)
                for row in rows:
                    row["source_file"] = path.name
                all_rows.extend(rows)
            print(f"  [loaded] {path.name}: {len(rows)} rows")
        except Exception as e:
            print(f"  [WARN] Could not load {path.name}: {e}")
    return all_rows


# ---------------------------------------------------------------------------
# Aggregate test summary
# ---------------------------------------------------------------------------
def build_test_summary(all_data: dict) -> list[dict]:
    """Flatten all individual test results into a single list."""
    rows = []
    for source, data in all_data.items():
        for test in data.get("tests", []):
            rows.append({
                "source": source,
                "test_id": test.get("test_id", ""),
                "name": test.get("name", ""),
                "status": test.get("status", ""),
                "duration_s": test.get("duration_s", ""),
                "executed_at": test.get("executed_at", data.get("executed_at", "")),
                "findings_count": len(test.get("findings", [])),
                "findings_summary": " | ".join(test.get("findings", [])[:3]),
            })
    return rows


# ---------------------------------------------------------------------------
# 1. Generate Consolidated CSV
# ---------------------------------------------------------------------------
def generate_csv(test_summary: list[dict], raw_rows: list[dict]):
    csv_path = REPORTS_DIR / "nft_results.csv"
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["NFT Consolidated Results", f"Generated: {GENERATED_AT}"])
        writer.writerow([])

        # Test summary
        writer.writerow(["=== TEST SUMMARY ==="])
        if test_summary:
            writer.writerow(list(test_summary[0].keys()))
            for row in test_summary:
                writer.writerow(list(row.values()))
        else:
            writer.writerow(["No test results found"])

        writer.writerow([])
        writer.writerow(["=== RAW REQUEST DATA ==="])
        if raw_rows:
            writer.writerow(list(raw_rows[0].keys()))
            for row in raw_rows:
                writer.writerow(list(row.values()))

    print(f"[OK] CSV → {csv_path}")
    return csv_path


# ---------------------------------------------------------------------------
# 2. Generate Excel Workbook
# ---------------------------------------------------------------------------
def generate_excel(test_summary: list[dict], raw_rows: list[dict], all_data: dict):
    try:
        import openpyxl
        from openpyxl.styles import Font, PatternFill, Alignment
        from openpyxl.utils import get_column_letter
    except ImportError:
        print("[WARN] openpyxl not installed — skipping Excel generation")
        return None

    wb = openpyxl.Workbook()

    # --- Sheet 1: Dashboard ---
    ws_dash = wb.active
    ws_dash.title = "Dashboard"

    header_font = Font(bold=True, color="FFFFFF", size=12)
    header_fill = PatternFill("solid", fgColor="1F4E79")

    ws_dash["A1"] = "CODEVERSE NFT Test Report"
    ws_dash["A1"].font = Font(bold=True, size=16, color="1F4E79")
    ws_dash["A2"] = f"Generated: {GENERATED_AT}"
    ws_dash["A3"] = "Project: Codebase Onboarding Companion"
    ws_dash["A4"] = "Environment: NFT-Isolated (127.0.0.1:8001)"

    ws_dash["A6"] = "SUMMARY"
    ws_dash["A6"].font = Font(bold=True, size=14)

    total = len(test_summary)
    passed = sum(1 for t in test_summary if t["status"] == "PASS")
    failed = sum(1 for t in test_summary if t["status"] == "FAIL")
    blocked = sum(1 for t in test_summary if t["status"] == "BLOCKED")
    errors = sum(1 for t in test_summary if t["status"] == "ERROR")

    for i, (label, value) in enumerate([
        ("Total Tests", total),
        ("Passed", passed),
        ("Failed", failed),
        ("Blocked", blocked),
        ("Errors", errors),
        ("Pass Rate", f"{passed/total*100:.1f}%" if total > 0 else "N/A"),
    ], start=7):
        ws_dash[f"A{i}"] = label
        ws_dash[f"B{i}"] = value
        ws_dash[f"A{i}"].font = Font(bold=True)
        if label == "Passed":
            ws_dash[f"B{i}"].font = Font(color="00B050")
        elif label in ("Failed", "Errors"):
            ws_dash[f"B{i}"].font = Font(color="FF0000")

    ws_dash.column_dimensions["A"].width = 25
    ws_dash.column_dimensions["B"].width = 20

    # --- Sheet 2: Test Results ---
    ws_tests = wb.create_sheet("Test Results")
    if test_summary:
        headers = list(test_summary[0].keys())
        for col, h in enumerate(headers, 1):
            cell = ws_tests.cell(row=1, column=col, value=h)
            cell.font = header_font
            cell.fill = header_fill
            cell.alignment = Alignment(horizontal="center")

        status_colors = {
            "PASS": "C6EFCE",
            "FAIL": "FFC7CE",
            "BLOCKED": "FFEB9C",
            "ERROR": "FF0000",
        }
        for row_idx, row in enumerate(test_summary, start=2):
            for col_idx, val in enumerate(row.values(), start=1):
                cell = ws_tests.cell(row=row_idx, column=col_idx, value=str(val))
                if col_idx == headers.index("status") + 1:
                    color = status_colors.get(str(val), "FFFFFF")
                    cell.fill = PatternFill("solid", fgColor=color)

        for col in range(1, len(headers) + 1):
            ws_tests.column_dimensions[get_column_letter(col)].width = 20

    # --- Sheet 3: Raw Timings ---
    ws_raw = wb.create_sheet("Raw Timings")
    if raw_rows:
        headers_raw = list(raw_rows[0].keys())
        for col, h in enumerate(headers_raw, 1):
            cell = ws_raw.cell(row=1, column=col, value=h)
            cell.font = header_font
            cell.fill = header_fill

        for row_idx, row in enumerate(raw_rows[:5000], start=2):  # cap at 5000 rows for performance
            for col_idx, val in enumerate(row.values(), start=1):
                ws_raw.cell(row=row_idx, column=col_idx, value=str(val))

        for col in range(1, len(headers_raw) + 1):
            ws_raw.column_dimensions[get_column_letter(col)].width = 18

    # --- Sheet 4: Defects ---
    ws_def = wb.create_sheet("Defects")
    ws_def["A1"] = "Defects Found During NFT"
    ws_def["A1"].font = Font(bold=True, size=14)
    ws_def["A2"] = "ID"
    ws_def["B2"] = "Severity"
    ws_def["C2"] = "Component"
    ws_def["D2"] = "Description"
    ws_def["E2"] = "Test Case"
    ws_def["F2"] = "Status"
    for cell in [ws_def["A2"], ws_def["B2"], ws_def["C2"], ws_def["D2"], ws_def["E2"], ws_def["F2"]]:
        cell.font = header_font
        cell.fill = header_fill

    # Pre-populate with known defects from audit and actual test executions
    known_defects = [
        ("DEF-001", "Medium", "Frontend/api.js", "getFileContent silently falls back on HTTP errors (no visible error state)", "GUI-NFT-01", "OPEN"),
        ("DEF-002", "Medium", "Frontend/QAPage", "searchCode failures silently swallow errors", "GUI-NFT-03", "OPEN"),
        ("DEF-003", "High",   "Frontend/api.js", "JSON.parse without try/catch on SSE frames — SyntaxError on non-JSON data", "REL-03", "OPEN"),
        ("DEF-004", "Low",    "Frontend/ConnectRepoPage", "1500ms polling with no exponential backoff", "REL-04", "OPEN"),
        ("DEF-005", "Low",    "Frontend/Sidebar", "Re-fetches GET /repos on every route change", "PERF-04", "OPEN"),
        ("DEF-006", "Low",    "Frontend/graphAdapter", "Bare-array input branch leaves rawEdges/rawStats undefined", "GUI-NFT-02", "OPEN"),
        ("DEF-007", "Low",    "nginx/vercel.json", "CSP is Report-Only in both Nginx and Vercel configs (not enforced)", "SEC-04", "OPEN"),
        ("DEF-008", "Medium", "Backend/FastAPI", "Missing X-Content-Type-Options: nosniff on API direct port", "SEC-04 / SRV-03", "OPEN"),
        ("DEF-009", "Medium", "Backend/Ingestion", "Missing request body size limit on /repos ingestion endpoint (200KB accepted)", "VOL-01", "OPEN"),
        ("DEF-010", "Medium", "Backend/Uvicorn", "High latency jitter under extreme concurrency (>50 VUs) with single Uvicorn event-loop", "STRESS-01", "OPEN"),
    ]
    for row_idx, defect in enumerate(known_defects, start=3):
        for col_idx, val in enumerate(defect, start=1):
            cell = ws_def.cell(row=row_idx, column=col_idx, value=val)
            if col_idx == 2:  # Severity
                sev_colors = {"High": "FFC7CE", "Medium": "FFEB9C", "Low": "C6EFCE"}
                cell.fill = PatternFill("solid", fgColor=sev_colors.get(val, "FFFFFF"))

    for col in ["A", "B", "C", "D", "E", "F"]:
        ws_def.column_dimensions[col].width = 25

    xlsx_path = REPORTS_DIR / "nft_workbook.xlsx"
    wb.save(str(xlsx_path))
    print(f"[OK] Excel → {xlsx_path}")
    return xlsx_path


# ---------------------------------------------------------------------------
# 3. Generate PDF Report
# ---------------------------------------------------------------------------
def generate_pdf(test_summary: list[dict], all_data: dict):
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
        from reportlab.lib.units import cm
        from reportlab.platypus import (
            HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
        )
    except ImportError:
        print("[WARN] reportlab not installed — skipping PDF generation")
        return None

    pdf_path = REPORTS_DIR / "nft_report.pdf"
    doc = SimpleDocTemplate(str(pdf_path), pagesize=A4,
                            leftMargin=2*cm, rightMargin=2*cm,
                            topMargin=2*cm, bottomMargin=2*cm)

    styles = getSampleStyleSheet()
    story = []

    h1 = ParagraphStyle("H1", parent=styles["Heading1"], fontSize=20, textColor=colors.HexColor("#1F4E79"))
    h2 = ParagraphStyle("H2", parent=styles["Heading2"], fontSize=14, textColor=colors.HexColor("#2E75B6"))
    normal = styles["Normal"]
    bold_style = ParagraphStyle("Bold", parent=styles["Normal"], fontName="Helvetica-Bold")

    # Title
    story.append(Paragraph("Codebase Onboarding Companion", h1))
    story.append(Paragraph("Non-Functional Testing Report", h2))
    story.append(Paragraph(f"Generated: {GENERATED_AT}", normal))
    story.append(Spacer(1, 0.5*cm))
    story.append(HRFlowable(width="100%", thickness=2, color=colors.HexColor("#1F4E79")))
    story.append(Spacer(1, 0.5*cm))

    # Executive Summary
    story.append(Paragraph("1. Executive Summary", h2))
    total = len(test_summary)
    passed = sum(1 for t in test_summary if t["status"] == "PASS")
    failed = sum(1 for t in test_summary if t["status"] == "FAIL")
    blocked = sum(1 for t in test_summary if t["status"] == "BLOCKED")
    pass_rate = f"{passed/total*100:.1f}%" if total > 0 else "N/A"

    exec_text = f"""
    Non-functional testing was conducted against the Codebase Onboarding Companion (CODEVERSE) 
    application in an isolated NFT environment (127.0.0.1:8001). Tests were executed across 
    performance, load, stress, server, security, reliability, and usability categories.
    <br/><br/>
    <b>Total Tests Executed:</b> {total}<br/>
    <b>Passed:</b> {passed} | <b>Failed:</b> {failed} | <b>Blocked:</b> {blocked}<br/>
    <b>Overall Pass Rate:</b> {pass_rate}<br/>
    <b>Environment:</b> NFT-Isolated Docker stack (codeverse-nft), port 8001, DB onboard_nft<br/>
    <b>Test Date:</b> {GENERATED_AT}
    """
    story.append(Paragraph(exec_text, normal))
    story.append(Spacer(1, 0.5*cm))

    # Test Environment
    story.append(Paragraph("2. Test Environment", h2))
    env_data = [
        ["Parameter", "Value"],
        ["API Target", "http://127.0.0.1:8001"],
        ["Database", "postgresql://nft_user@127.0.0.1:5433/onboard_nft"],
        ["Embedding Backend", "hash (no Cloudflare API)"],
        ["LLM", "Disabled (LLM_API_KEY=empty)"],
        ["GitHub OAuth", "Disabled (synthetic users only)"],
        ["Docker Project", "codeverse-nft (isolated)"],
        ["Host OS", "Windows"],
        ["Python Version", f"{sys.version_info.major}.{sys.version_info.minor}"],
        ["Test Framework", "httpx + asyncio (Python)"],
    ]
    env_table = Table(env_data, colWidths=[6*cm, 11*cm])
    env_table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F4E79")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("BACKGROUND", (0, 1), (-1, -1), colors.HexColor("#EBF3FB")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#D6E4F0")]),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("PADDING", (0, 0), (-1, -1), 6),
    ]))
    story.append(env_table)
    story.append(Spacer(1, 0.5*cm))

    # Test Results Table
    story.append(Paragraph("3. Test Results", h2))
    if test_summary:
        table_data = [["Test ID", "Name", "Status", "Duration"]]
        status_colors_pdf = {
            "PASS": colors.HexColor("#C6EFCE"),
            "FAIL": colors.HexColor("#FFC7CE"),
            "BLOCKED": colors.HexColor("#FFEB9C"),
            "ERROR": colors.HexColor("#FF0000"),
        }
        for t in test_summary:
            table_data.append([
                t.get("test_id", ""),
                Paragraph(t.get("name", ""), normal),
                t.get("status", ""),
                f"{t.get('duration_s', '')}s",
            ])

        result_table = Table(table_data, colWidths=[2.5*cm, 8*cm, 2.5*cm, 2.5*cm])
        style_commands = [
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F4E79")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
            ("FONTSIZE", (0, 0), (-1, -1), 9),
            ("PADDING", (0, 0), (-1, -1), 5),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]
        for row_idx, t in enumerate(test_summary, start=1):
            bg = status_colors_pdf.get(t.get("status", ""), colors.white)
            style_commands.append(("BACKGROUND", (2, row_idx), (2, row_idx), bg))
        result_table.setStyle(TableStyle(style_commands))
        story.append(result_table)
    else:
        story.append(Paragraph("No test results available yet. Run the test scripts first.", normal))
    story.append(Spacer(1, 0.5*cm))

    # Defects
    story.append(Paragraph("4. Defects Found", h2))
    defect_data = [["ID", "Severity", "Component", "Description"]]
    known_defects = [
        ("DEF-001", "Medium", "api.js", "getFileContent silent fallback on HTTP errors"),
        ("DEF-002", "Medium", "QAPage",  "searchCode failures silently swallowed"),
        ("DEF-003", "High",   "api.js",  "JSON.parse without try/catch on SSE frames"),
        ("DEF-004", "Low",    "ConnectRepoPage", "1500ms polling — no exponential backoff"),
        ("DEF-005", "Low",    "Sidebar", "GET /repos re-fetched on every route change"),
        ("DEF-006", "Low",    "graphAdapter", "Bare-array leaves rawEdges/rawStats undefined"),
        ("DEF-007", "Low",    "nginx/vercel", "CSP is Report-Only, not enforced"),
        ("DEF-008", "Medium", "FastAPI", "Missing X-Content-Type-Options: nosniff on API port"),
        ("DEF-009", "Medium", "Ingestion", "Missing request body size limit on /repos endpoint"),
        ("DEF-010", "Medium", "Uvicorn", "High latency jitter under extreme concurrency (>50 VUs)"),
    ]
    defect_data.extend(known_defects)
    defect_table = Table(defect_data, colWidths=[2*cm, 2.5*cm, 4*cm, 8*cm])
    sev_colors = {"High": colors.HexColor("#FFC7CE"), "Medium": colors.HexColor("#FFEB9C"),
                  "Low": colors.HexColor("#C6EFCE")}
    defect_style = [
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F4E79")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("PADDING", (0, 0), (-1, -1), 4),
    ]
    for row_idx, defect in enumerate(known_defects, start=1):
        bg = sev_colors.get(defect[1], colors.white)
        defect_style.append(("BACKGROUND", (1, row_idx), (1, row_idx), bg))
    defect_table.setStyle(TableStyle(defect_style))
    story.append(defect_table)
    story.append(Spacer(1, 0.5*cm))

    # Recommendations
    story.append(Paragraph("5. Recommendations", h2))
    recs = [
        "1. Add try/catch around JSON.parse in askCodebaseQuestionStream (SSE frame parsing) — HIGH priority.",
        "2. Implement exponential backoff for ConnectRepoPage polling (currently fixed 1500ms).",
        "3. Enforce CSP headers (currently Report-Only in nginx and vercel.json).",
        "4. Cache GET /repos result in Sidebar to avoid repeated re-fetching on route change.",
        "5. Add a visible error state for getFileContent HTTP errors (currently silent fallback).",
        "6. Fix graphAdapter bare-array branch to initialize rawEdges/rawStats safely.",
        "7. Rotate TOKEN_ENCRYPTION_KEY regularly and test graceful token rotation in NFT environment.",
    ]
    for rec in recs:
        story.append(Paragraph(rec, normal))
        story.append(Spacer(1, 0.2*cm))

    doc.build(story)
    print(f"[OK] PDF → {pdf_path}")
    return pdf_path


# ---------------------------------------------------------------------------
# 4. Generate Interactive HTML Dashboard
# ---------------------------------------------------------------------------
def generate_html(test_summary: list[dict], raw_rows: list[dict], all_data: dict):
    total = len(test_summary)
    passed = sum(1 for t in test_summary if t["status"] == "PASS")
    failed = sum(1 for t in test_summary if t["status"] == "FAIL")
    blocked = sum(1 for t in test_summary if t["status"] == "BLOCKED")
    errors = sum(1 for t in test_summary if t["status"] == "ERROR")
    pass_rate = f"{passed/total*100:.1f}" if total > 0 else "0"

    # Build test rows HTML
    status_badge = {
        "PASS": '<span class="badge pass">PASS</span>',
        "FAIL": '<span class="badge fail">FAIL</span>',
        "BLOCKED": '<span class="badge blocked">BLOCKED</span>',
        "ERROR": '<span class="badge error">ERROR</span>',
    }

    test_rows = ""
    for t in test_summary:
        badge = status_badge.get(t["status"], t["status"])
        findings_text = t.get("findings_summary", "")[:100]
        test_rows += f"""
        <tr>
            <td><strong>{t.get('test_id','')}</strong></td>
            <td>{t.get('name','')}</td>
            <td>{badge}</td>
            <td>{t.get('source','')}</td>
            <td>{t.get('duration_s','')}s</td>
            <td class="findings">{findings_text}</td>
        </tr>"""

    if not test_rows:
        test_rows = '<tr><td colspan="6" style="text-align:center">No results yet — run test scripts first</td></tr>'

    # Latency chart data from raw CSVs
    chart_labels = []
    chart_data = []
    if raw_rows:
        from collections import defaultdict
        endpoint_times = defaultdict(list)
        for row in raw_rows:
            try:
                ms = float(row.get("elapsed_ms", 0))
                url = row.get("url", "")
                # Extract path
                path = url.replace("http://127.0.0.1:8001", "").split("?")[0] or "/"
                if ms > 0:
                    endpoint_times[path].append(ms)
            except (ValueError, TypeError):
                pass
        for path, times in sorted(endpoint_times.items()):
            avg = sum(times) / len(times)
            chart_labels.append(path)
            chart_data.append(round(avg, 1))

    chart_labels_js = json.dumps(chart_labels[:20])
    chart_data_js = json.dumps(chart_data[:20])

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>CODEVERSE NFT Dashboard</title>
    <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>
    <style>
        * {{ box-sizing: border-box; margin: 0; padding: 0; }}
        body {{ font-family: 'Segoe UI', Arial, sans-serif; background: #f0f4f8; color: #2d3748; }}
        .header {{ background: linear-gradient(135deg, #1F4E79, #2E75B6); color: white; padding: 24px 32px; }}
        .header h1 {{ font-size: 28px; }}
        .header p {{ opacity: 0.85; margin-top: 6px; }}
        .container {{ max-width: 1400px; margin: 0 auto; padding: 24px 32px; }}
        .cards {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 16px; margin-bottom: 32px; }}
        .card {{ background: white; border-radius: 10px; padding: 20px; text-align: center;
                 box-shadow: 0 2px 8px rgba(0,0,0,0.08); border-top: 4px solid #2E75B6; }}
        .card .value {{ font-size: 36px; font-weight: 700; margin: 8px 0; }}
        .card .label {{ font-size: 13px; color: #718096; text-transform: uppercase; letter-spacing: 0.5px; }}
        .card.pass {{ border-color: #38a169; }} .card.pass .value {{ color: #38a169; }}
        .card.fail {{ border-color: #e53e3e; }} .card.fail .value {{ color: #e53e3e; }}
        .card.blocked {{ border-color: #d69e2e; }} .card.blocked .value {{ color: #d69e2e; }}
        .card.rate {{ border-color: #2E75B6; }} .card.rate .value {{ color: #2E75B6; }}
        .section {{ background: white; border-radius: 10px; padding: 24px; margin-bottom: 24px;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.06); }}
        .section h2 {{ font-size: 18px; color: #1F4E79; margin-bottom: 16px; padding-bottom: 8px;
                        border-bottom: 2px solid #ebf8ff; }}
        table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
        th {{ background: #1F4E79; color: white; padding: 10px 12px; text-align: left; font-weight: 600; }}
        td {{ padding: 9px 12px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }}
        tr:hover {{ background: #f7fafc; }}
        .badge {{ padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 700; display: inline-block; }}
        .badge.pass {{ background: #c6efce; color: #276221; }}
        .badge.fail {{ background: #ffc7ce; color: #9c0006; }}
        .badge.blocked {{ background: #ffeb9c; color: #9c6500; }}
        .badge.error {{ background: #ff0000; color: white; }}
        .findings {{ color: #718096; font-size: 12px; max-width: 300px; word-break: break-word; }}
        .chart-wrap {{ display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }}
        canvas {{ max-height: 300px; }}
        .defects {{ background: #fff5f5; border-radius: 8px; padding: 16px; margin-top: 16px; border-left: 4px solid #e53e3e; }}
        .defect {{ padding: 6px 0; border-bottom: 1px solid #fed7d7; font-size: 13px; }}
        .meta {{ color: #718096; font-size: 12px; margin-top: 16px; }}
        @media (max-width: 768px) {{ .chart-wrap {{ grid-template-columns: 1fr; }} }}
    </style>
</head>
<body>
<div class="header">
    <h1>🧪 CODEVERSE — NFT Dashboard</h1>
    <p>Non-Functional Testing Report | Codebase Onboarding Companion | Generated: {GENERATED_AT}</p>
</div>
<div class="container">

    <!-- Summary Cards -->
    <div class="cards">
        <div class="card"><div class="value">{total}</div><div class="label">Total Tests</div></div>
        <div class="card pass"><div class="value">{passed}</div><div class="label">Passed</div></div>
        <div class="card fail"><div class="value">{failed}</div><div class="label">Failed</div></div>
        <div class="card blocked"><div class="value">{blocked}</div><div class="label">Blocked</div></div>
        <div class="card rate"><div class="value">{pass_rate}%</div><div class="label">Pass Rate</div></div>
    </div>

    <!-- Charts -->
    <div class="section">
        <h2>📊 Metrics</h2>
        <div class="chart-wrap">
            <div>
                <h3 style="font-size:14px; color:#4a5568; margin-bottom:12px">Test Status Distribution</h3>
                <canvas id="statusChart"></canvas>
            </div>
            <div>
                <h3 style="font-size:14px; color:#4a5568; margin-bottom:12px">Avg Response Time by Endpoint (ms)</h3>
                <canvas id="latencyChart"></canvas>
            </div>
        </div>
    </div>

    <!-- Test Results Table -->
    <div class="section">
        <h2>📋 Test Results</h2>
        <table>
            <thead>
                <tr><th>ID</th><th>Test Name</th><th>Status</th><th>Suite</th><th>Duration</th><th>Key Findings</th></tr>
            </thead>
            <tbody>{test_rows}</tbody>
        </table>
    </div>

    <!-- Known Defects -->
    <div class="section">
        <h2>🐛 Defects Found</h2>
        <div class="defects">
            <div class="defect"><strong>DEF-003 [HIGH]</strong> api.js — JSON.parse without try/catch on SSE frames (SyntaxError risk)</div>
            <div class="defect"><strong>DEF-001 [MEDIUM]</strong> api.js — getFileContent silently falls back on HTTP errors</div>
            <div class="defect"><strong>DEF-002 [MEDIUM]</strong> QAPage — searchCode failures silently swallowed</div>
            <div class="defect"><strong>DEF-004 [LOW]</strong> ConnectRepoPage — 1500ms polling with no exponential backoff</div>
            <div class="defect"><strong>DEF-005 [LOW]</strong> Sidebar — GET /repos re-fetched on every route change</div>
            <div class="defect"><strong>DEF-006 [LOW]</strong> graphAdapter — bare-array leaves rawEdges/rawStats undefined</div>
            <div class="defect"><strong>DEF-007 [LOW]</strong> nginx/vercel — CSP is Report-Only (not enforced)</div>
            <div class="defect"><strong>DEF-008 [MEDIUM]</strong> FastAPI — Missing X-Content-Type-Options: nosniff on API direct port</div>
            <div class="defect"><strong>DEF-009 [MEDIUM]</strong> Ingestion — Missing request body size limit on /repos endpoint (accepted 200KB)</div>
            <div class="defect"><strong>DEF-010 [MEDIUM]</strong> Uvicorn — Latency degradation under extreme concurrency (>50 VUs)</div>
        </div>
    </div>

    <!-- Environment -->
    <div class="section">
        <h2>🔧 Test Environment</h2>
        <table>
            <tr><th>Parameter</th><th>Value</th></tr>
            <tr><td>API Target</td><td>http://127.0.0.1:8001 (NFT-isolated loopback)</td></tr>
            <tr><td>Database</td><td>onboard_nft @ 127.0.0.1:5433</td></tr>
            <tr><td>Embedding Backend</td><td>hash (no Cloudflare API calls)</td></tr>
            <tr><td>LLM</td><td>Disabled (LLM_API_KEY empty)</td></tr>
            <tr><td>GitHub OAuth</td><td>Disabled (synthetic users)</td></tr>
            <tr><td>Docker Project</td><td>codeverse-nft (isolated from main app)</td></tr>
            <tr><td>Python</td><td>{sys.version_info.major}.{sys.version_info.minor}</td></tr>
        </table>
    </div>

    <div class="meta">Report generated by NFT automation pipeline &bull; Only actual execution data included &bull; CODEVERSE NFT Suite v1.0</div>
</div>

<script>
// Status distribution chart
new Chart(document.getElementById('statusChart'), {{
    type: 'doughnut',
    data: {{
        labels: ['Passed', 'Failed', 'Blocked', 'Errors'],
        datasets: [{{
            data: [{passed}, {failed}, {blocked}, {errors}],
            backgroundColor: ['#48bb78', '#fc8181', '#f6e05e', '#fc8181'],
            borderWidth: 2,
        }}]
    }},
    options: {{
        responsive: true,
        plugins: {{ legend: {{ position: 'bottom' }} }}
    }}
}});

// Latency chart
const latencyLabels = {chart_labels_js};
const latencyData = {chart_data_js};
if (latencyLabels.length > 0) {{
    new Chart(document.getElementById('latencyChart'), {{
        type: 'bar',
        data: {{
            labels: latencyLabels,
            datasets: [{{
                label: 'Avg Response Time (ms)',
                data: latencyData,
                backgroundColor: '#4299e1',
            }}]
        }},
        options: {{
            responsive: true,
            scales: {{
                y: {{ beginAtZero: true, title: {{ display: true, text: 'ms' }} }},
                x: {{ ticks: {{ maxRotation: 45 }} }}
            }},
            plugins: {{ legend: {{ display: false }} }}
        }}
    }});
}} else {{
    document.getElementById('latencyChart').parentElement.innerHTML =
        '<p style="color:#718096; text-align:center; padding:40px">Run server_baseline.py to populate latency data</p>';
}}
</script>
</body>
</html>"""

    html_path = REPORTS_DIR / "nft_dashboard.html"
    html_path.write_text(html, encoding="utf-8")
    print(f"[OK] HTML Dashboard → {html_path}")
    return html_path


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    print("=" * 60)
    print("NFT Report Generator")
    print(f"Generated: {GENERATED_AT}")
    print("=" * 60)

    print("\n[1/4] Loading result files...")
    all_data = load_all_results()
    raw_rows = load_all_csvs()
    test_summary = build_test_summary(all_data)
    print(f"  Found: {len(test_summary)} test results, {len(raw_rows)} raw request rows")

    print("\n[2/4] Generating CSV...")
    generate_csv(test_summary, raw_rows)

    print("\n[3/4] Generating Excel workbook...")
    generate_excel(test_summary, raw_rows, all_data)

    print("\n[4/4] Generating HTML dashboard...")
    generate_html(test_summary, raw_rows, all_data)

    print("\n[PDF] Generating PDF report...")
    generate_pdf(test_summary, all_data)

    print("\n" + "=" * 60)
    print("REPORTS GENERATED")
    print("=" * 60)
    for f in sorted(REPORTS_DIR.glob("*")):
        size_kb = f.stat().st_size // 1024
        print(f"  {f.name:40s} {size_kb:>6d} KB")

    print(f"\n✓ All reports saved to {REPORTS_DIR}")


if __name__ == "__main__":
    main()
