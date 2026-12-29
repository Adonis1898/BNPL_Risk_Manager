from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP, getcontext
import math
from typing import Any, Mapping, Sequence

# Độ chính xác cao cho phép chia/lũy kế trước khi làm tròn kết quả hiển thị
getcontext().prec = 28

VN_TZ = timezone(timedelta(hours=7))

ZERO = Decimal("0")
HUNDRED = Decimal("100")
DTI_SAFE_MAX = Decimal("0.30")
DTI_WARNING_MAX = Decimal("0.50")
DEFAULT_LATE_FEE_RATE = Decimal("0.05")
TWO_DECIMALS = Decimal("0.01")

ID_KEYS = ("loan_id", "customer_id", "id")
PRINCIPAL_KEYS = ("principal", "loan_amount", "original_amount", "total_amount", "principal_amount")
PAYMENT_KEYS = ("monthly_payment", "installment_amount", "installment", "monthly_due", "monthly_amount")
FIXED_FEE_KEYS = ("late_fee_fixed", "fixed_fee")
PLATFORM_KEYS = ("platform", "provider", "partner")

OVERDUE_STATUSES = {"overdue", "late", "qua han", "quá hạn", "delinquent", "default"}
PAID_OFF_STATUSES = {"paid", "paid_off", "closed", "settled", "tat toan", "tất toán", "completed"}

TRUE_STRINGS = {"true", "1", "yes", "y", "co", "có"}
FALSE_STRINGS = {"false", "0", "no", "n", "", "none", "null", "khong", "không"}


def today_vn() -> date:
    """Trả về ngày hiện tại theo múi giờ Việt Nam (UTC+7)."""
    return datetime.now(VN_TZ).date()


def _extract_first(mapping: Mapping[str, Any], keys: Sequence[str]) -> tuple[str | None, Any]:
    """Lấy giá trị khác None đầu tiên tìm thấy trong danh sách khóa dự phòng."""
    for key in keys:
        if key in mapping and mapping[key] is not None:
            return key, mapping[key]
    return None, None


def _round_money(value: Decimal) -> float:
    return float(value.quantize(TWO_DECIMALS, rounding=ROUND_HALF_UP))


def _to_decimal(value: Any, field_name: str, *, allow_negative: bool = False) -> Decimal:
    """Chuyển đổi số sang Decimal an toàn, chặn bool/NaN/Inf/chuỗi lỗi."""
    if isinstance(value, bool):
        raise ValueError(f"{field_name} không được là kiểu bool ({value!r})")
    if value is None:
        raise ValueError(f"{field_name} không được để trống (None)")

    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{field_name} phải là số hữu hạn (nhận được {value!r})")
        dec = Decimal(str(value))
    elif isinstance(value, int):
        dec = Decimal(value)
    elif isinstance(value, Decimal):
        dec = value
    elif isinstance(value, str):
        raw = value.strip()
        if not raw:
            raise ValueError(f"{field_name} là chuỗi rỗng")
        try:
            dec = Decimal(raw)
        except InvalidOperation as exc:
            raise ValueError(f"{field_name} không phải số hợp lệ ({value!r})") from exc
    else:
        raise ValueError(f"{field_name} có kiểu không hợp lệ ({type(value).__name__})")

    if not dec.is_finite():
        raise ValueError(f"{field_name} phải là số hữu hạn (nhận được {value!r})")
    if not allow_negative and dec < ZERO:
        raise ValueError(f"{field_name} không được âm (nhận được {dec})")
    return dec


def _parse_non_negative_int(value: Any, field_name: str) -> int:
    dec = _to_decimal(value, field_name, allow_negative=False)
    if dec != dec.to_integral_value():
        raise ValueError(f"{field_name} phải là số nguyên (nhận được {value!r})")
    return int(dec)


def _parse_bool_flag(value: Any, field_name: str) -> bool:
    """Ép kiểu cờ boolean nghiêm ngặt — tránh bool('false') == True."""
    if value is None:
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float, Decimal)):
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError(f"{field_name} phải là giá trị hữu hạn ({value!r})")
        if isinstance(value, Decimal) and not value.is_finite():
            raise ValueError(f"{field_name} phải là giá trị hữu hạn ({value!r})")
        if value == 1:
            return True
        if value == 0:
            return False
        raise ValueError(f"{field_name} số không hợp lệ cho cờ boolean ({value!r})")
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in TRUE_STRINGS:
            return True
        if normalized in FALSE_STRINGS:
            return False
        raise ValueError(f"{field_name} chuỗi boolean không hợp lệ ({value!r})")
    raise ValueError(f"{field_name} có kiểu không hợp lệ ({type(value).__name__})")


def _parse_iso_date(value: Any) -> date | None:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return None
        try:
            return date.fromisoformat(raw[:10])
        except ValueError as exc:
            raise ValueError(f"due_date không đúng định dạng YYYY-MM-DD ({value!r})") from exc
    raise ValueError(f"due_date có kiểu không hợp lệ ({type(value).__name__})")


def _extract_fixed_fee(
    loan: Mapping[str, Any],
    fallback_fixed_fee: float | int | Decimal = 0.0,
    use_fallback_when_zero: bool = False,
) -> Decimal:
    """Trích xuất phí phạt cố định mỗi kỳ.

    - Khi late_fee_fixed / fixed_fee vắng mặt hoặc None: dùng fallback_fixed_fee.
    - Khi giá trị bằng 0: chỉ thay bằng fallback_fixed_fee nếu use_fallback_when_zero=True.
    """
    fallback_dec = _to_decimal(fallback_fixed_fee, "fallback_fixed_fee", allow_negative=False)
    key, raw_fee = _extract_first(loan, FIXED_FEE_KEYS)
    if key is None:
        return fallback_dec

    fee_dec = _to_decimal(raw_fee, key, allow_negative=False)
    if fee_dec == ZERO and use_fallback_when_zero and fallback_dec > ZERO:
        return fallback_dec
    return fee_dec


def _normalize_status(loan: Mapping[str, Any]) -> str:
    raw = loan.get("status")
    return raw.strip().lower() if isinstance(raw, str) else ""


def _is_loan_paid_off(loan: Mapping[str, Any]) -> bool:
    if loan.get("remaining_terms") is not None:
        remaining = _parse_non_negative_int(loan["remaining_terms"], "remaining_terms")
        if remaining == 0:
            return True
    return _normalize_status(loan) in PAID_OFF_STATUSES


def _is_loan_overdue(
    loan: Mapping[str, Any],
    as_of_date: date | None = None,
) -> tuple[bool, list[str]]:
    """Trả về (quá hạn hay không, danh sách lý do)."""
    reasons: list[str] = []

    if "is_overdue" in loan and _parse_bool_flag(loan.get("is_overdue"), "is_overdue"):
        reasons.append("is_overdue=true")

    if loan.get("overdue_periods") is not None:
        overdue_periods = _parse_non_negative_int(loan["overdue_periods"], "overdue_periods")
        if overdue_periods > 0:
            reasons.append(f"overdue_periods={overdue_periods}")

    if loan.get("days_overdue") is not None:
        days_overdue = _parse_non_negative_int(loan["days_overdue"], "days_overdue")
        if days_overdue > 0:
            reasons.append(f"days_overdue={days_overdue}")

    status = _normalize_status(loan)
    if status in OVERDUE_STATUSES:
        reasons.append(f"status={status}")

    if as_of_date is not None and loan.get("due_date") is not None:
        due = _parse_iso_date(loan.get("due_date"))
        if due is not None and due < as_of_date:
            reasons.append(f"due_date={due.isoformat()} < {as_of_date.isoformat()}")

    return bool(reasons), reasons


def _get_loan_id(loan: Mapping[str, Any], index: int) -> str:
    _, raw_id = _extract_first(loan, ID_KEYS)
    return str(raw_id) if raw_id is not None else f"LOAN_{index + 1}"


def _resolve_as_of_date(as_of_date: date | str | None) -> date | None:
    if as_of_date is None:
        return None
    return _parse_iso_date(as_of_date)


def evaluate_risk_level(
    bnpl_list: Sequence[Mapping[str, Any]],
    monthly_income: Any,
    as_of_date: date | str | None = None,
) -> dict[str, Any]:
    """Phân loại rủi ro BNPL 4 tầng ưu tiên:
      0. Dữ liệu không hợp lệ (gray)
      1. Quá hạn (red)
      2. DTI > 50% (red)
      3. 30% < DTI <= 50% (orange)
      4. DTI <= 30% và không quá hạn (green)

    Truyền as_of_date (vd. date(2026, 12, 29)) để tự động phát hiện hồ sơ
    có due_date < as_of_date dù đang gắn is_overdue=false.
    """
    errors: list[str] = []
    parsed_as_of: date | None = None
    income_dec: Decimal | None = None

    try:
        parsed_as_of = _resolve_as_of_date(as_of_date)
    except ValueError as exc:
        errors.append(str(exc))

    try:
        candidate = _to_decimal(monthly_income, "monthly_income", allow_negative=True)
        if candidate <= ZERO:
            errors.append(f"monthly_income phải > 0 (nhận được {candidate})")
        else:
            income_dec = candidate
    except ValueError as exc:
        errors.append(str(exc))

    if not isinstance(bnpl_list, (list, tuple)):
        errors.append("bnpl_list phải là list hoặc tuple")
        return {
            "risk_level": "Dữ liệu không hợp lệ",
            "color": "gray",
            "reason": "Lỗi dữ liệu đầu vào",
            "monthly_income": _round_money(income_dec) if income_dec is not None else None,
            "total_monthly_payment": 0.0,
            "dti_ratio": None,
            "dti_percent": None,
            "is_overdue": False,
            "active_loan_count": 0,
            "paid_off_loan_count": 0,
            "overdue_loans": [],
            "due_today_loans": [],
            "errors": errors,
        }

    total_monthly_payment = ZERO
    active_loan_count = 0
    paid_off_loan_count = 0
    overdue_loans: list[dict[str, Any]] = []
    due_today_loans: list[str] = []

    for idx, loan in enumerate(bnpl_list):
        if not isinstance(loan, Mapping):
            errors.append(f"Khoản vay [{idx}] phải là dict/Mapping")
            continue

        loan_id = _get_loan_id(loan, idx)
        loan_has_error = False

        if loan.get("remaining_terms") is not None:
            try:
                _parse_non_negative_int(loan["remaining_terms"], f"{loan_id}.remaining_terms")
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        principal_key, principal_val = _extract_first(loan, PRINCIPAL_KEYS)
        if principal_key is not None:
            try:
                _to_decimal(principal_val, f"{loan_id}.{principal_key}", allow_negative=False)
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        payment_key, payment_val = _extract_first(loan, PAYMENT_KEYS)
        payment_dec: Decimal | None = None
        if payment_key is not None:
            try:
                payment_dec = _to_decimal(payment_val, f"{loan_id}.{payment_key}", allow_negative=False)
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        if loan.get("overdue_periods") is not None:
            try:
                _parse_non_negative_int(loan["overdue_periods"], f"{loan_id}.overdue_periods")
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        if loan.get("days_overdue") is not None:
            try:
                _parse_non_negative_int(loan["days_overdue"], f"{loan_id}.days_overdue")
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        if loan.get("late_fee_rate") is not None:
            try:
                _to_decimal(loan["late_fee_rate"], f"{loan_id}.late_fee_rate", allow_negative=False)
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        fee_key, fee_val = _extract_first(loan, FIXED_FEE_KEYS)
        if fee_key is not None:
            try:
                _to_decimal(fee_val, f"{loan_id}.{fee_key}", allow_negative=False)
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        if "is_overdue" in loan:
            try:
                _parse_bool_flag(loan.get("is_overdue"), f"{loan_id}.is_overdue")
            except ValueError as exc:
                errors.append(str(exc))
                loan_has_error = True

        due_obj: date | None = None
        if loan.get("due_date") is not None:
            try:
                due_obj = _parse_iso_date(loan.get("due_date"))
            except ValueError as exc:
                errors.append(f"{loan_id}.{exc}")
                loan_has_error = True

        if loan_has_error:
            continue

        if _is_loan_paid_off(loan):
            paid_off_loan_count += 1
            continue

        if payment_dec is None:
            errors.append(f"{loan_id}: thiếu trường tiền trả hàng tháng ({'/'.join(PAYMENT_KEYS)})")
            continue

        active_loan_count += 1
        total_monthly_payment += payment_dec

        is_overdue, reasons = _is_loan_overdue(loan, as_of_date=parsed_as_of)
        if is_overdue:
            overdue_loans.append({"loan_id": loan_id, "reasons": reasons})
        elif parsed_as_of is not None and due_obj == parsed_as_of:
            due_today_loans.append(loan_id)

    if errors or income_dec is None:
        return {
            "risk_level": "Dữ liệu không hợp lệ",
            "color": "gray",
            "reason": f"Phát hiện {len(errors)} lỗi dữ liệu đầu vào",
            "monthly_income": _round_money(income_dec) if income_dec is not None else None,
            "total_monthly_payment": _round_money(total_monthly_payment),
            "dti_ratio": None,
            "dti_percent": None,
            "is_overdue": bool(overdue_loans),
            "active_loan_count": active_loan_count,
            "paid_off_loan_count": paid_off_loan_count,
            "overdue_loans": overdue_loans,
            "due_today_loans": due_today_loans,
            "errors": errors,
        }

    dti_ratio = (total_monthly_payment / income_dec) if active_loan_count > 0 else ZERO
    dti_percent = float((dti_ratio * HUNDRED).quantize(TWO_DECIMALS, rounding=ROUND_HALF_UP))

    if overdue_loans:
        risk_level, color, reason = "Báo động đỏ", "red", "Có khoản vay quá hạn thanh toán"
    elif dti_ratio > DTI_WARNING_MAX:
        risk_level, color, reason = "Báo động đỏ", "red", "DTI vượt ngưỡng 50%"
    elif dti_ratio > DTI_SAFE_MAX:
        risk_level, color, reason = "Cảnh báo", "orange", "DTI nằm trong khoảng (30%, 50%]"
    else:
        risk_level, color, reason = "An toàn", "green", "DTI <= 30% và không quá hạn"

    return {
        "risk_level": risk_level,
        "color": color,
        "reason": reason,
        "monthly_income": _round_money(income_dec),
        "total_monthly_payment": _round_money(total_monthly_payment),
        "dti_ratio": float(dti_ratio.quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)),
        "dti_percent": dti_percent,
        "is_overdue": bool(overdue_loans),
        "active_loan_count": active_loan_count,
        "paid_off_loan_count": paid_off_loan_count,
        "overdue_loans": overdue_loans,
        "due_today_loans": due_today_loans,
        "errors": [],
    }


def simulate_late_penalty(
    loan: Mapping[str, Any],
    max_periods: int = 3,
    compound: bool = True,
    fallback_fixed_fee: float | int | Decimal = 0.0,
    use_fallback_when_zero: bool = False,
) -> dict[str, Any]:
    """Mô phỏng tiền gốc dồn & phí phạt trễ hạn qua max_periods kỳ:
      - compound=True  (phạt kép): lãi phạt tính trên (dư nợ tích lũy kỳ trước + gốc kỳ mới)
      - compound=False (phạt đơn): lãi phạt chỉ tính trên tổng gốc quá hạn tích lũy
    """
    if not isinstance(loan, Mapping):
        raise ValueError("loan phải là dict/Mapping")
    periods = _parse_non_negative_int(max_periods, "max_periods")

    payment_key, payment_val = _extract_first(loan, PAYMENT_KEYS)
    if payment_key is None:
        raise ValueError(f"Thiếu trường tiền gốc/trả mỗi kỳ ({'/'.join(PAYMENT_KEYS)})")
    monthly_payment = _to_decimal(payment_val, payment_key, allow_negative=False)

    rate = (
        _to_decimal(loan["late_fee_rate"], "late_fee_rate", allow_negative=False)
        if loan.get("late_fee_rate") is not None
        else DEFAULT_LATE_FEE_RATE
    )
    fixed_fee = _extract_fixed_fee(
        loan,
        fallback_fixed_fee=fallback_fixed_fee,
        use_fallback_when_zero=use_fallback_when_zero,
    )

    _, platform_raw = _extract_first(loan, PLATFORM_KEYS)
    platform = str(platform_raw) if platform_raw is not None else "Không xác định"
    loan_id = _get_loan_id(loan, 0)

    cumulative_principal = ZERO
    cumulative_penalty = ZERO
    running_balance = ZERO
    schedule: list[dict[str, float | int]] = []

    for period in range(1, periods + 1):
        cumulative_principal += monthly_payment
        if compound:
            penalty_base = running_balance + monthly_payment
            period_penalty = penalty_base * rate + fixed_fee
            cumulative_penalty += period_penalty
            running_balance = penalty_base + period_penalty
        else:
            penalty_base = cumulative_principal
            period_penalty = cumulative_principal * rate + fixed_fee
            cumulative_penalty += period_penalty
            running_balance = cumulative_principal + cumulative_penalty

        schedule.append(
            {
                "period": period,
                "penalty_base": _round_money(penalty_base),
                "period_penalty": _round_money(period_penalty),
                "cumulative_principal": _round_money(cumulative_principal),
                "cumulative_penalty": _round_money(cumulative_penalty),
                "total_payable": _round_money(running_balance),
            }
        )

    return {
        "loan_id": loan_id,
        "platform": platform,
        "mode": "compound" if compound else "simple",
        "monthly_payment": _round_money(monthly_payment),
        "late_fee_rate": float(rate),
        "fixed_fee_applied": _round_money(fixed_fee),
        "max_periods": periods,
        "cumulative_principal": _round_money(cumulative_principal),
        "cumulative_penalty": _round_money(cumulative_penalty),
        "total_payable": _round_money(running_balance),
        "schedule": schedule,
    }


def simulate_portfolio_late_risk(
    bnpl_list: Sequence[Mapping[str, Any]],
    max_periods: int = 3,
    compound: bool = True,
    fallback_fixed_fee: float | int | Decimal = 0.0,
    use_fallback_when_zero: bool = False,
) -> dict[str, Any]:
    """Tổng hợp mô phỏng phạt trễ hạn cho danh mục nhiều khoản vay O(n * max_periods)."""
    periods = _parse_non_negative_int(max_periods, "max_periods")

    total_principal = ZERO
    total_penalty = ZERO
    total_payable = ZERO
    paid_off_loan_count = 0
    skipped_invalid: list[dict[str, str]] = []
    loans_result: list[dict[str, Any]] = []

    period_buckets = [
        {
            "period": p,
            "cumulative_principal": ZERO,
            "period_penalty": ZERO,
            "cumulative_penalty": ZERO,
            "total_payable": ZERO,
        }
        for p in range(1, periods + 1)
    ]

    for idx, loan in enumerate(bnpl_list):
        if not isinstance(loan, Mapping):
            skipped_invalid.append({"loan_id": f"LOAN_{idx + 1}", "error": "Không phải dict/Mapping"})
            continue

        loan_id = _get_loan_id(loan, idx)
        try:
            if _is_loan_paid_off(loan):
                paid_off_loan_count += 1
                continue
            sim = simulate_late_penalty(
                loan,
                max_periods=periods,
                compound=compound,
                fallback_fixed_fee=fallback_fixed_fee,
                use_fallback_when_zero=use_fallback_when_zero,
            )
        except ValueError as exc:
            skipped_invalid.append({"loan_id": loan_id, "error": str(exc)})
            continue

        loans_result.append(sim)
        total_principal += Decimal(str(sim["cumulative_principal"]))
        total_penalty += Decimal(str(sim["cumulative_penalty"]))
        total_payable += Decimal(str(sim["total_payable"]))

        for bucket, row in zip(period_buckets, sim["schedule"]):
            bucket["cumulative_principal"] += Decimal(str(row["cumulative_principal"]))
            bucket["period_penalty"] += Decimal(str(row["period_penalty"]))
            bucket["cumulative_penalty"] += Decimal(str(row["cumulative_penalty"]))
            bucket["total_payable"] += Decimal(str(row["total_payable"]))

    return {
        "mode": "compound" if compound else "simple",
        "max_periods": periods,
        "active_loan_count": len(loans_result),
        "paid_off_loan_count": paid_off_loan_count,
        "skipped_invalid": skipped_invalid,
        "total_cumulative_principal": _round_money(total_principal),
        "total_cumulative_penalty": _round_money(total_penalty),
        "total_payable": _round_money(total_payable),
        "period_totals": [
            {
                "period": b["period"],
                "cumulative_principal": _round_money(b["cumulative_principal"]),
                "period_penalty": _round_money(b["period_penalty"]),
                "cumulative_penalty": _round_money(b["cumulative_penalty"]),
                "total_payable": _round_money(b["total_payable"]),
            }
            for b in period_buckets
        ],
        "loans": loans_result,
    }


def _extract_income(items: Sequence[Mapping[str, Any]]) -> Any:
    """Tìm giá trị thu nhập đầu tiên khác None từ monthly_income_vnd -> monthly_income -> income."""
    for item in items:
        for key in ("monthly_income_vnd", "monthly_income", "income"):
            if key in item and item[key] is not None:
                return item[key]
    return None


def evaluate_portfolio_by_customer(
    loans: list[dict[str, Any]],
    as_of_date: date | str | None = None,
) -> dict[str, Any]:
    """Gộp toàn bộ khoản nợ theo customer_id (fallback về id/loan_id nếu dữ liệu cũ chưa tách)
    rồi gọi evaluate_risk_level() với thu nhập của đúng khách hàng đó.
    Tránh tình trạng tính DTI riêng từng khoản nền tảng.
    """
    ref_date = as_of_date if as_of_date is not None else today_vn()
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)

    if isinstance(loans, list):
        for idx, loan in enumerate(loans):
            if not isinstance(loan, Mapping):
                continue
            cid = str(
                loan.get("customer_id")
                or loan.get("id")
                or loan.get("loan_id")
                or f"UNKNOWN_{idx + 1}"
            )
            grouped[cid].append(dict(loan))

    results: dict[str, dict[str, Any]] = {}
    counts: dict[str, int] = {
        "An toàn": 0,
        "Cảnh báo": 0,
        "Báo động đỏ": 0,
        "Dữ liệu không hợp lệ": 0,
    }

    for cid, items in grouped.items():
        income = _extract_income(items)
        res = evaluate_risk_level(items, monthly_income=income, as_of_date=ref_date)
        results[cid] = res
        label = res.get("risk_level", "Dữ liệu không hợp lệ")
        counts[label] = counts.get(label, 0) + 1

    return {
        "as_of_date": ref_date.isoformat() if isinstance(ref_date, date) else str(ref_date),
        "customer_count": len(grouped),
        "distribution": counts,
        "customers": results,
    }
