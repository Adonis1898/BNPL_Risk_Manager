from datetime import date
import json
from pathlib import Path
import sys
from typing import Any, Dict, List, Set

from flask import Flask, jsonify, request

API_DIR = Path(__file__).resolve().parent
ROOT_DIR = API_DIR.parent
if str(API_DIR) not in sys.path:
    sys.path.insert(0, str(API_DIR))

try:
    from .analytics_sort import (
        VALID_SORT_FIELDS,
        calculate_single_term_late_fee,
        get_detailed_analytics,
        merge_sort_bnpl,
    )
    from .debt_reminder import DebtReminder, validate as validate_reminder_debt
    from .risk_simulator import evaluate_risk_level, simulate_late_penalty
except ImportError:
    from analytics_sort import (
        VALID_SORT_FIELDS,
        calculate_single_term_late_fee,
        get_detailed_analytics,
        merge_sort_bnpl,
    )
    from debt_reminder import DebtReminder, validate as validate_reminder_debt
    from risk_simulator import evaluate_risk_level, simulate_late_penalty

app = Flask(__name__)

COLOR_TO_UI_LEVEL = {
    "green": "green",
    "orange": "yellow",
    "red": "red",
    "gray": "invalid",
}


def _parse_bool(value: Any, default: bool = True) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, (int, float)):
        return bool(value)
    text = str(value).strip().lower()
    if text in ("true", "1", "yes", "y"):
        return True
    if text in ("false", "0", "no", "n"):
        return False
    return default


def _load_sample_loans() -> List[Dict[str, Any]]:
    candidates = [
        ROOT_DIR / "sample_data.json",
        ROOT_DIR / "public" / "sample_data.json",
        API_DIR / "sample_data.json",
    ]
    for path in candidates:
        if path.exists():
            with path.open("r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, list):
                return data
    return []


def _enrich_loan(loan: Dict[str, Any], as_of_date: Any = None) -> Dict[str, Any]:
    risk = evaluate_risk_level(
        [loan],
        loan.get("monthly_income_vnd"),
        as_of_date=as_of_date,
    )
    errs = list(risk.get("errors") or [])

    if not errs:
        for key, msg in (
            ("principal_amount", "principal_amount phải > 0"),
            ("monthly_payment", "monthly_payment phải > 0"),
        ):
            val = loan.get(key)
            if val is None or float(val) <= 0:
                errs.append(msg)

    is_valid = len(errs) == 0
    ui_level = "invalid" if not is_valid else COLOR_TO_UI_LEVEL.get(risk["color"], "invalid")
    is_overdue = bool(risk.get("is_overdue")) if is_valid else False

    if not is_valid:
        ui_label = "Dữ liệu lỗi"
    elif is_overdue:
        ui_label = "Quá hạn"
    else:
        ui_label = risk["risk_level"]

    return {
        **loan,
        "validation_errors": errs,
        "is_valid": is_valid,
        "is_overdue": is_overdue if is_valid else loan.get("is_overdue", False),
        "dti_percent": risk["dti_percent"],
        "risk_level": ui_level,
        "risk_label": ui_label,
        "estimated_late_fee": round(calculate_single_term_late_fee(loan)),
    }


@app.get("/api/health")
def health() -> Any:
    return jsonify({"status": "ok", "service": "bnpl-risk-manager"})


@app.get("/api/dashboard")
def dashboard() -> Any:
    include_invalid = _parse_bool(request.args.get("include_invalid"), default=True)
    use_due_date = _parse_bool(request.args.get("use_due_date"), default=False)
    as_of = date.today() if use_due_date else None

    sort_by = request.args.get("sort_by", "principal_amount")
    if sort_by not in VALID_SORT_FIELDS:
        sort_by = "principal_amount"

    raw_loans = _load_sample_loans()
    valid_loans: List[Dict[str, Any]] = []
    invalid_loans: List[Dict[str, Any]] = []

    for loan in raw_loans:
        enriched = _enrich_loan(loan, as_of_date=as_of)
        if enriched["is_valid"]:
            valid_loans.append(enriched)
        else:
            invalid_loans.append(enriched)

    target_loans = (valid_loans + invalid_loans) if include_invalid else valid_loans
    sorted_loans = merge_sort_bnpl(target_loans, sort_by=sort_by)

    analytics = {
        "by_platform": get_detailed_analytics(valid_loans, group_by="platform"),
        "by_category": get_detailed_analytics(valid_loans, group_by="category"),
    }

    # Lọc an toàn trước khi đưa vào DebtReminder (tránh crash tại CN052 hoặc trùng ID)
    reminder_debts: List[Dict[str, Any]] = []
    seen_ids: Set[str] = set()
    for loan in valid_loans:
        try:
            checked = validate_reminder_debt(loan)
            if checked["id"] in seen_ids:
                continue
            seen_ids.add(checked["id"])
            reminder_debts.append(loan)
        except ValueError:
            continue

    reminders = DebtReminder(reminder_debts).get_nearest(k=10, today=date.today())

    return jsonify(
        {
            "summary": {
                "total": len(raw_loans),
                "valid": len(valid_loans),
                "invalid": len(invalid_loans),
                "overdue": sum(1 for x in valid_loans if x.get("is_overdue")),
                "total_principal": sum(float(x.get("principal_amount") or 0) for x in valid_loans),
            },
            "analytics": analytics,
            "reminders": reminders,
            "loans": sorted_loans,
        }
    )


@app.post("/api/simulate")
def api_simulate() -> Any:
    payload = request.get_json(silent=True) or {}
    try:
        periods = int(payload.get("periods", 3))
        compound = _parse_bool(payload.get("compound"), default=True)
        loan_input = {
            "id": payload.get("id") or "SIM_NEW",
            "platform": payload.get("platform") or "SPayLater",
            "monthly_payment": payload.get("monthly_payment", 0),
            "late_fee_fixed": payload.get("late_fee_fixed", 0),
            "late_fee_rate": payload.get("late_fee_rate", 0.05),
        }
        sim = simulate_late_penalty(
            loan_input,
            max_periods=periods,
            compound=compound,
        )
        risk_raw = evaluate_risk_level(
            [
                {
                    "id": loan_input["id"],
                    "monthly_payment": loan_input["monthly_payment"],
                    "remaining_terms": 3,
                    "is_overdue": False,
                }
            ],
            payload.get("monthly_income_vnd", 0),
        )
    except (ValueError, TypeError) as exc:
        return jsonify({"error": str(exc)}), 400

    risk_out = {
        **risk_raw,
        "level": COLOR_TO_UI_LEVEL.get(risk_raw["color"], "invalid"),
        "label": risk_raw["risk_level"],
    }
    sim_out = {
        **sim,
        "total_penalty": sim["cumulative_penalty"],
    }
    return jsonify({"risk": risk_out, "simulation": sim_out})
# Bổ sung vào api/index.py (Flask==3.0.0)
from flask import jsonify, request
from api.debt_reminder import build_reminder_heap, mark_paid
from api.risk_simulator import evaluate_portfolio_by_customer, evaluate_risk_level, today_vn


@app.route("/api/risk/portfolio", methods=["POST"])
def api_risk_portfolio():
    payload = request.get_json(silent=True) or {}
    loans = payload.get("loans", [])
    monthly_income = payload.get("monthly_income")
    as_of_date = payload.get("as_of_date") or today_vn().isoformat()
    mode = payload.get("mode", "portfolio")

    if mode == "dataset":
        return jsonify(evaluate_portfolio_by_customer(loans, as_of_date=as_of_date))
    return jsonify(evaluate_risk_level(loans, monthly_income=monthly_income, as_of_date=as_of_date))


@app.route("/api/reminders", methods=["POST"])
def api_reminders():
    payload = request.get_json(silent=True) or {}
    loans = payload.get("loans", [])
    as_of_date = payload.get("as_of_date") or today_vn().isoformat()
    return jsonify({"as_of_date": as_of_date, "items": build_reminder_heap(loans, as_of_date=as_of_date)})


@app.route("/api/mark-paid", methods=["POST"])
def api_mark_paid():
    payload = request.get_json(silent=True) or {}
    loan = payload.get("loan")
    if not isinstance(loan, dict):
        return jsonify({"error": "Thiếu object loan"}), 400
    as_of_date = payload.get("as_of_date") or today_vn().isoformat()
    return jsonify({"loan": mark_paid(loan, as_of_date=as_of_date)})
