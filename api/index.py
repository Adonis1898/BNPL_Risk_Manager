import json
from pathlib import Path
import sys
from typing import Any, Dict, List

from flask import Flask, jsonify, request

API_DIR = Path(__file__).resolve().parent
ROOT_DIR = API_DIR.parent
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

try:
    from .analytics_sort import aggregate_by_dicts, estimate_single_late_fee, merge_sort_loans
    from .debt_reminder import build_reminder_queue
    from .risk_simulator import evaluate_dti_risk, simulate_late_penalty, validate_loan
except ImportError:
    from analytics_sort import aggregate_by_dicts, estimate_single_late_fee, merge_sort_loans
    from debt_reminder import build_reminder_queue
    from risk_simulator import evaluate_dti_risk, simulate_late_penalty, validate_loan

app = Flask(__name__)


def _load_sample_loans() -> List[Dict[str, Any]]:
    candidates = [
        ROOT_DIR / "sample_data.json",
        ROOT_DIR / "public" / "sample_data.json",
    ]
    for path in candidates:
        if path.exists():
            with path.open("r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, list):
                return data
    return []


@app.get("/api/health")
def health() -> Any:
    return jsonify({"status": "ok", "service": "bnpl-risk-manager"})


@app.get("/api/dashboard")
def dashboard() -> Any:
    include_invalid = request.args.get("include_invalid", "true").lower() == "true"
    sort_by = request.args.get("sort_by", "principal_amount")

    raw_loans = _load_sample_loans()
    valid_loans: List[Dict[str, Any]] = []
    invalid_loans: List[Dict[str, Any]] = []

    for loan in raw_loans:
        errs = validate_loan(loan)
        risk = evaluate_dti_risk(loan.get("monthly_payment"), loan.get("monthly_income_vnd"))
        enriched = {
            **loan,
            "validation_errors": errs,
            "is_valid": len(errs) == 0,
            "dti_percent": risk["dti_percent"],
            "risk_level": "invalid" if errs else ("red" if loan.get("is_overdue") else risk["level"]),
            "risk_label": "Dữ liệu lỗi" if errs else ("Quá hạn" if loan.get("is_overdue") else risk["label"]),
            "estimated_late_fee": round(estimate_single_late_fee(loan)),
        }
        if errs:
            invalid_loans.append(enriched)
        else:
            valid_loans.append(enriched)

    target_loans = (valid_loans + invalid_loans) if include_invalid else valid_loans
    sorted_loans = merge_sort_loans(target_loans, sort_by=sort_by)
    dicts = aggregate_by_dicts(valid_loans)
    reminders = build_reminder_queue(valid_loans, limit=10)

    return jsonify(
        {
            "summary": {
                "total": len(raw_loans),
                "valid": len(valid_loans),
                "invalid": len(invalid_loans),
                "overdue": sum(1 for x in valid_loans if x.get("is_overdue")),
                "total_principal": sum(float(x.get("principal_amount") or 0) for x in valid_loans),
            },
            "analytics": dicts,
            "reminders": reminders,
            "loans": sorted_loans,
        }
    )


@app.post("/api/simulate")
def api_simulate() -> Any:
    payload = request.get_json(silent=True) or {}
    sim = simulate_late_penalty(
        monthly_payment=payload.get("monthly_payment", 0),
        late_fee_fixed=payload.get("late_fee_fixed", 0),
        late_fee_rate=payload.get("late_fee_rate", 0.05),
        periods=payload.get("periods", 3),
        compound=bool(payload.get("compound", True)),
    )
    risk = evaluate_dti_risk(payload.get("monthly_payment", 0), payload.get("monthly_income_vnd", 0))
    return jsonify({"risk": risk, "simulation": sim})
