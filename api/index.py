from __future__ import annotations

from collections import defaultdict
from datetime import date
import json
import math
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
    from .debt_reminder import (
        DebtReminder,
        build_reminder_heap,
        mark_paid,
        validate as validate_reminder_debt,
    )
    from .risk_simulator import (
        evaluate_portfolio_by_customer,
        evaluate_risk_level,
        simulate_late_penalty,
        today_vn,
    )
except ImportError:
    from analytics_sort import (
        VALID_SORT_FIELDS,
        calculate_single_term_late_fee,
        get_detailed_analytics,
        merge_sort_bnpl,
    )
    from debt_reminder import (
        DebtReminder,
        build_reminder_heap,
        mark_paid,
        validate as validate_reminder_debt,
    )
    from risk_simulator import (
        evaluate_portfolio_by_customer,
        evaluate_risk_level,
        simulate_late_penalty,
        today_vn,
    )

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


def _extract_income(loan: Dict[str, Any]) -> Any:
    for key in ("monthly_income_vnd", "monthly_income", "income"):
        if key in loan and loan[key] is not None:
            return loan[key]
    return None


def _parse_as_of_date(raw: Any) -> date:
    if isinstance(raw, str) and raw.strip():
        try:
            return date.fromisoformat(raw.strip()[:10])
        except ValueError:
            pass
    return today_vn()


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
        _extract_income(loan),
        as_of_date=as_of_date,
    )
    errs = list(risk.get("errors") or [])

    if not errs:
        for key, msg in (
            ("principal_amount", "principal_amount phải > 0"),
            ("monthly_payment", "monthly_payment phải > 0"),
        ):
            val = loan.get(key)
            try:
                num = float(val) if val is not None and not isinstance(val, bool) else float("nan")
            except (ValueError, TypeError):
                num = float("nan")
            if not math.isfinite(num) or num <= 0:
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


def _apply_grouped_customer_risk(
    valid_loans: List[Dict[str, Any]],
    as_of_date: Any = None,
) -> List[Dict[str, Any]]:
    """Gộp các khoản hợp lệ cùng customer_id để tính đúng tổng DTI đa nền tảng."""
    grouped: Dict[str, List[int]] = defaultdict(list)
    for idx, loan in enumerate(valid_loans):
        cid = loan.get("customer_id")
        group_key = str(cid) if cid else str(loan.get("id") or loan.get("loan_id") or f"ROW_{idx}")
        grouped[group_key].append(idx)

    enriched_list = [dict(x) for x in valid_loans]
    for indices in grouped.values():
        if len(indices) <= 1:
            idx = indices[0]
            enriched_list[idx]["customer_total_monthly_payment"] = enriched_list[idx].get(
                "monthly_payment"
            )
            continue

        group_items = [enriched_list[i] for i in indices]
        income = None
        for item in group_items:
            income = _extract_income(item)
            if income is not None:
                break

        group_risk = evaluate_risk_level(group_items, income, as_of_date=as_of_date)
        group_ui_level = COLOR_TO_UI_LEVEL.get(group_risk["color"], "invalid")
        for i in indices:
            item = enriched_list[i]
            item["dti_percent"] = group_risk["dti_percent"]
            item["customer_total_monthly_payment"] = group_risk["total_monthly_payment"]
            item["risk_level"] = group_ui_level
            item["risk_label"] = "Quá hạn" if item.get("is_overdue") else group_risk["risk_level"]

    return enriched_list


@app.get("/api/health")
def health() -> Any:
    return jsonify({"status": "ok", "service": "bnpl-risk-manager"})


@app.get("/api/dashboard")
def dashboard() -> Any:
    include_invalid = _parse_bool(request.args.get("include_invalid"), default=True)
    # Mặc định bật kiểm tra quá hạn theo due_date (múi giờ VN UTC+7)
    use_due_date = _parse_bool(request.args.get("use_due_date"), default=True)
    as_of_param = request.args.get("as_of_date")
    vn_today = _parse_as_of_date(as_of_param)
    as_of = vn_today if use_due_date else None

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

    # Nếu có nhiều khoản cùng customer_id thì cộng tổng DTI theo khách hàng
    valid_loans = _apply_grouped_customer_risk(valid_loans, as_of_date=as_of)

    target_loans = (valid_loans + invalid_loans) if include_invalid else valid_loans
    sorted_loans = merge_sort_bnpl(target_loans, sort_by=sort_by)

    analytics = {
        "by_platform": get_detailed_analytics(valid_loans, group_by="platform"),
        "by_category": get_detailed_analytics(valid_loans, group_by="category"),
    }

    # Lọc an toàn trước khi đưa vào DebtReminder (tránh crash tại dòng lỗi hoặc trùng ID)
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

    reminders = DebtReminder(reminder_debts, today=vn_today).get_nearest(k=10, today=vn_today)

    return jsonify(
        {
            "summary": {
                "total": len(raw_loans),
                "valid": len(valid_loans),
                "invalid": len(invalid_loans),
                "overdue": sum(1 for x in valid_loans if x.get("is_overdue")),
                "total_principal": sum(float(x.get("principal_amount") or 0) for x in valid_loans),
                "as_of_date": vn_today.isoformat(),
                "due_date_enabled": use_due_date,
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
        periods = max(1, min(36, int(payload.get("periods", 3))))
        compound = _parse_bool(payload.get("compound"), default=True)
        as_of = _parse_as_of_date(payload.get("as_of_date"))
        loan_input = {
            "id": payload.get("id") or "SIM_NEW",
            "platform": payload.get("platform") or "SPayLater",
            "monthly_payment": payload.get("monthly_payment", 0),
            "late_fee_fixed": payload.get("late_fee_fixed", 0),
            "late_fee_rate": payload.get("late_fee_rate", 0.05),
            "remaining_terms": payload.get("remaining_terms", 3),
            "due_date": payload.get("due_date"),
            "is_overdue": payload.get("is_overdue", False),
        }
        sim = simulate_late_penalty(
            loan_input,
            max_periods=periods,
            compound=compound,
        )

        # Hỗ trợ cộng dồn khoản nợ hiện có nếu frontend gửi existing_loans hoặc existing_monthly_payment
        dti_loans: List[Dict[str, Any]] = [loan_input]
        existing_loans = payload.get("existing_loans")
        if isinstance(existing_loans, list):
            for ex in existing_loans:
                if isinstance(ex, dict):
                    dti_loans.append(ex)
        elif payload.get("existing_monthly_payment") not in (None, "", 0):
            dti_loans.append(
                {
                    "id": "EXISTING_TOTAL",
                    "monthly_payment": payload.get("existing_monthly_payment"),
                    "remaining_terms": 1,
                    "is_overdue": False,
                }
            )

        income_val = _extract_income(payload)
        if income_val is None:
            income_val = 0

        risk_raw = evaluate_risk_level(
            dti_loans,
            income_val,
            as_of_date=as_of,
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


@app.post("/api/risk/portfolio")
def api_risk_portfolio() -> Any:
    payload = request.get_json(silent=True) or {}
    loans = payload.get("loans", [])
    if not isinstance(loans, list):
        return jsonify({"error": "Trường loans phải là danh sách"}), 400

    monthly_income = _extract_income(payload)
    as_of_date = payload.get("as_of_date") or today_vn().isoformat()
    mode = payload.get("mode", "portfolio")

    if mode == "dataset":
        return jsonify(evaluate_portfolio_by_customer(loans, as_of_date=as_of_date))
    return jsonify(evaluate_risk_level(loans, monthly_income=monthly_income, as_of_date=as_of_date))


@app.post("/api/reminders")
def api_reminders() -> Any:
    payload = request.get_json(silent=True) or {}
    loans = payload.get("loans", [])
    if not isinstance(loans, list):
        return jsonify({"error": "Trường loans phải là danh sách"}), 400

    as_of_date = payload.get("as_of_date") or today_vn().isoformat()
    return jsonify(
        {
            "as_of_date": as_of_date,
            "items": build_reminder_heap(loans, as_of_date=as_of_date),
        }
    )


@app.post("/api/mark-paid")
def api_mark_paid() -> Any:
    payload = request.get_json(silent=True) or {}
    loan = payload.get("loan")
    if not isinstance(loan, dict):
        return jsonify({"error": "Thiếu object loan"}), 400

    as_of_date = payload.get("as_of_date") or today_vn().isoformat()
    try:
        updated = mark_paid(loan, as_of_date=as_of_date)
    except (ValueError, TypeError) as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify({"loan": updated})


@app.post("/api/analyze")
def api_analyze() -> Any:
    """Chạy Heap (debt_reminder) và Dictionary + Merge Sort (analytics_sort) trên dữ liệu giao diện gửi lên."""
    payload = request.get_json(silent=True) or {}
    loans = payload.get("loans")
    if not isinstance(loans, list):
        return jsonify({"error": "Trường loans phải là danh sách"}), 400
    today = _parse_as_of_date(payload.get("as_of_date"))

    heap_input: List[Dict[str, Any]] = []
    seen: Set[str] = set()
    for loan in loans:
        try:
            checked = validate_reminder_debt(loan)
        except (ValueError, TypeError):
            continue
        if checked["id"] not in seen:
            seen.add(checked["id"])
            heap_input.append(loan)
    reminders = DebtReminder(heap_input, today=today).get_nearest(k=len(heap_input), today=today)

    return jsonify(
        {
            "heap_order": [r["id"] for r in reminders],
            "sorted": {
                key: [x.get("id") for x in merge_sort_bnpl(loans, sort_by=key)]
                for key in ("principal_amount", "estimated_late_fee")
            },
            "by_platform": get_detailed_analytics(loans, group_by="platform"),
            "by_category": get_detailed_analytics(loans, group_by="category"),
        }
    )
