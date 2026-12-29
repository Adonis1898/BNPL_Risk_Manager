"""Module nhắc nợ BNPL dùng Priority Queue (min-heap, heapq).

Cách dùng khi ghép app:
    reminder = DebtReminder(load_debts_from_json("sample_data.json"))
    reminder.get_nearest(5)            # 5 kỳ ưu tiên nhất
    reminder.get_reminders(within=7)   # quá hạn + đến hạn trong 7 ngày
"""
from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta, timezone
import heapq
from itertools import count
import json
import math
from typing import Any

URGENT_DAYS = 3   # <= 3 ngày: khẩn cấp
SOON_DAYS = 7     # <= 7 ngày: sắp đến hạn
REQUIRED_KEYS = (
    "id",
    "item_name",
    "platform",
    "monthly_payment",
    "remaining_terms",
    "due_date",
    "is_overdue",
)
VN_TZ = timezone(timedelta(hours=7))


def _today_vn() -> date:
    return datetime.now(VN_TZ).date()


def parse_date(value: Any) -> date:
    """Nhận date, datetime hoặc chuỗi YYYY-MM-DD."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return datetime.strptime(str(value).strip()[:10], "%Y-%m-%d").date()


def _parse_iso_date(val: Any) -> date | None:
    if isinstance(val, datetime):
        return val.date()
    if isinstance(val, date):
        return val
    if not isinstance(val, str) or not val.strip():
        return None
    try:
        return date.fromisoformat(val.strip()[:10])
    except ValueError:
        return None


def _safe_float(val: Any, default: float | None = None) -> float | None:
    if val is None or isinstance(val, bool):
        return default
    try:
        num = float(str(val).strip().replace(",", "")) if isinstance(val, str) else float(val)
    except (ValueError, TypeError):
        return default
    if not math.isfinite(num):
        return default
    return num


def _safe_int(val: Any, default: int | None = None) -> int | None:
    if val is None or isinstance(val, bool):
        return default
    num = _safe_float(val, default=None)
    if num is None or int(num) != num:
        return default
    return int(num)


def validate(debt: dict[str, Any]) -> dict[str, Any]:
    """Trả về bản sao đã chuẩn hóa; ném ValueError nếu dữ liệu lỗi."""
    if not isinstance(debt, dict):
        raise ValueError("khoản nợ phải là dict")
    missing = [k for k in REQUIRED_KEYS if k not in debt]
    if missing:
        raise ValueError(f"thiếu trường {missing}")
    if not debt["id"]:
        raise ValueError("id rỗng")
    d = dict(debt)
    d["due_date"] = parse_date(d["due_date"])
    if (
        isinstance(d["monthly_payment"], bool)
        or not isinstance(d["monthly_payment"], (int, float))
        or not math.isfinite(d["monthly_payment"])
        or not d["monthly_payment"] > 0
    ):
        raise ValueError("monthly_payment phải là số dương")
    if (
        isinstance(d["remaining_terms"], bool)
        or not isinstance(d["remaining_terms"], int)
        or d["remaining_terms"] <= 0
    ):
        raise ValueError("remaining_terms phải là số nguyên dương")
    if not isinstance(d["is_overdue"], bool):
        raise ValueError("is_overdue phải là True/False")
    return d


def classify(days_left: int, is_overdue: bool = False) -> tuple[str, str]:
    """So sánh ngày đến hạn: trả về (mức cảnh báo, thông điệp)."""
    if days_left < 0:
        return "QUÁ HẠN", f"Đã quá hạn {-days_left} ngày"
    if is_overdue:
        return "QUÁ HẠN", "Đang có kỳ trễ hạn chưa thanh toán"
    if days_left == 0:
        return "HÔM NAY", "Đến hạn hôm nay"
    message = f"Còn {days_left} ngày"
    if days_left <= URGENT_DAYS:
        return "KHẨN CẤP", message
    if days_left <= SOON_DAYS:
        return "SẮP ĐẾN HẠN", message
    return "BÌNH THƯỜNG", message


def add_one_month(d: date, anchor_day: int | None = None) -> date:
    """Cộng 1 tháng, giữ ngày gốc (31/1 -> 28/2 -> 31/3).

    Tương thích cả 1 tham số `add_one_month(d)` và 2 tham số `add_one_month(d, anchor_day)`.
    """
    target_day = d.day if anchor_day is None else anchor_day
    year, month = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)
    return date(year, month, min(target_day, calendar.monthrange(year, month)[1]))


class DebtReminder:
    """Min-heap các kỳ thanh toán, mỗi khoản nợ giữ một kỳ gần nhất.

    Khóa: (nhóm, ngày đến hạn, -số tiền, thứ tự thêm, id)
    nhóm = 0 nếu đang quá hạn (is_overdue=True hoặc due_date < today), ngược lại 1.
    Khi sửa/xóa, phần tử cũ ở lại trong heap và bị bỏ qua khi lên đỉnh
    (lazy deletion), nên không phải tìm kiếm trong heap.
    """

    def __init__(self, debts: Any = (), today: date | str | None = None):
        self._seq = count()
        self._today = parse_date(today) if today is not None else _today_vn()
        self._debts: dict[str, dict[str, Any]] = {}    # id -> dữ liệu khoản nợ
        self._live: dict[str, tuple[Any, ...]] = {}    # id -> phần tử heap còn hiệu lực
        self._heap: list[tuple[Any, ...]] = []
        for raw in debts:
            d = validate(raw)
            if d["id"] in self._debts:
                raise ValueError(f"trùng id {d['id']}")
            self._heap.append(self._register(d))
        heapq.heapify(self._heap)                      # O(n)

    def __len__(self) -> int:
        return len(self._debts)

    def _entry_priority(self, d: dict[str, Any], ref_today: date) -> int:
        return 0 if (d["is_overdue"] or d["due_date"] < ref_today) else 1

    def _register(self, d: dict[str, Any]) -> tuple[Any, ...]:
        d.setdefault("anchor_day", d["due_date"].day)
        entry = (
            self._entry_priority(d, self._today),
            d["due_date"],
            -d["monthly_payment"],
            next(self._seq),
            d["id"],
        )
        self._debts[d["id"]] = d
        self._live[d["id"]] = entry
        return entry

    def add(self, debt: dict[str, Any]) -> None:
        """Thêm mới hoặc cập nhật một khoản nợ: O(log n)."""
        heapq.heappush(self._heap, self._register(validate(debt)))

    def remove(self, debt_id: str) -> None:
        """Xóa một khoản nợ: O(1), dọn khỏi heap sau."""
        del self._debts[debt_id]
        del self._live[debt_id]

    def mark_paid(self, debt_id: str, today: date | str | None = None) -> date | None:
        """Thanh toán một kỳ, đẩy kỳ tiếp theo vào heap: O(log n)."""
        ref_today = parse_date(today) if today is not None else self._today
        d = dict(self._debts[debt_id])
        d["remaining_terms"] -= 1
        if d["remaining_terms"] == 0:
            self.remove(debt_id)
            return None
        d["due_date"] = add_one_month(d["due_date"], d["anchor_day"])
        d["is_overdue"] = d["due_date"] < ref_today
        heapq.heappush(self._heap, self._register(d))
        return d["due_date"]

    def _pop_live(self) -> tuple[Any, ...] | None:
        """Lấy phần tử còn hiệu lực ở đỉnh heap, bỏ phần tử cũ."""
        while self._heap:
            entry = heapq.heappop(self._heap)
            if self._live.get(entry[-1]) is entry:
                return entry
        return None

    def _describe(self, debt_id: str, today: date) -> dict[str, Any]:
        d = self._debts[debt_id]
        days_left = (d["due_date"] - today).days       # so sánh ngày
        effective_overdue = bool(d["is_overdue"] or days_left < 0)
        level, message = classify(days_left, effective_overdue)
        return {
            "id": debt_id,
            "item_name": d["item_name"],
            "platform": d["platform"],
            "monthly_payment": d["monthly_payment"],
            "due_date": d["due_date"].isoformat(),
            "days_left": days_left,
            "is_overdue": effective_overdue,
            "level": level,
            "message": message,
        }

    def _extract(self, today: date, keep_going: Any) -> list[dict[str, Any]]:
        """Pop theo thứ tự ưu tiên rồi push lại: O(k log n)."""
        if today != self._today:
            temp_heap: list[tuple[Any, ...]] = []
            for idx, (debt_id, d) in enumerate(self._debts.items()):
                temp_heap.append(
                    (
                        self._entry_priority(d, today),
                        d["due_date"],
                        -d["monthly_payment"],
                        idx,
                        debt_id,
                    )
                )
            heapq.heapify(temp_heap)
            result: list[dict[str, Any]] = []
            while temp_heap:
                entry = heapq.heappop(temp_heap)
                info = self._describe(entry[-1], today)
                if not keep_going(entry, info, len(result)):
                    break
                result.append(info)
            return result

        taken, result = [], []
        while True:
            entry = self._pop_live()
            if entry is None:
                break
            taken.append(entry)
            info = self._describe(entry[-1], today)
            if not keep_going(entry, info, len(result)):
                break
            result.append(info)
        for entry in taken:
            heapq.heappush(self._heap, entry)
        return result

    def get_nearest(self, k: int = 5, today: date | str | None = None) -> list[dict[str, Any]]:
        """k kỳ ưu tiên nhất (không làm mất dữ liệu)."""
        ref_today = parse_date(today) if today is not None else _today_vn()
        return self._extract(ref_today, lambda e, info, n: n < k)

    def get_reminders(self, within: int = SOON_DAYS, today: date | str | None = None) -> list[dict[str, Any]]:
        """Mọi khoản quá hạn và khoản đến hạn trong `within` ngày."""
        ref_today = parse_date(today) if today is not None else _today_vn()
        return self._extract(
            ref_today,
            lambda e, info, n: e[0] == 0 or info["days_left"] <= within,
        )


def load_debts_from_json(path: str) -> list[dict[str, Any]]:
    """Đọc sample_data.json (một list các dict theo schema của nhóm)."""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_debts_from_excel(
    path: str,
    today: date | str | None = None,
) -> tuple[list[dict[str, Any]], list[tuple[str, str]]]:
    """Đọc file Excel khách hàng theo sheet Schema_Mapping.

    Trả về (debts, errors). Cần cài openpyxl. Mở file bằng Excel/Google Sheets
    ít nhất một lần để các công thức có sẵn giá trị.
    """
    from openpyxl import load_workbook

    ref_today = parse_date(today) if today is not None else _today_vn()
    ws = load_workbook(path, data_only=True)["Khách hàng cá nhân"]
    platforms = ("SPayLater", "Kredivo", "MoMo", "Fundiin")
    debts, errors = [], []
    for row in ws.iter_rows(min_row=4, values_only=True):
        code = str(row[1] or "")
        if not code.startswith("CN"):
            continue
        try:
            amounts, total, due, late = row[6:10], row[10], parse_date(row[12]), row[13]
            if min(amounts) < 0 or late < 0:
                raise ValueError("số tiền hoặc số kỳ trễ bị âm")
            monthly = round(total * 1_000_000)
            remaining = 3 + late
            debts.append(
                validate(
                    {
                        "id": code,
                        "item_name": f"Khoản BNPL - {row[2]} ({row[4]})",
                        "platform": platforms[amounts.index(max(amounts))],
                        "category": "Cá nhân",
                        "principal_amount": monthly * remaining,
                        "monthly_payment": monthly,
                        "total_terms": 6,
                        "remaining_terms": remaining,
                        "due_date": due,
                        "late_fee_fixed": 30000 if late > 0 else 0,
                        "late_fee_rate": 0.05,
                        "is_overdue": late > 0 or due < ref_today,
                    }
                )
            )
        except (ValueError, TypeError) as exc:
            errors.append((code, str(exc)))
    return debts, errors


def format_reminders(items: list[dict[str, Any]]) -> str:
    lines = [f"{'Mã':<7}{'Nền tảng':<11}{'Số tiền (đ)':>13}  {'Đến hạn':<12}Cảnh báo"]
    for r in items:
        lines.append(
            f"{r['id']:<7}{r['platform']:<11}{r['monthly_payment']:>13,.0f}  "
            f"{r['due_date']:<12}[{r['level']}] {r['message']}"
        )
    return "\n".join(lines)


def _is_valid_active_loan(loan: dict[str, Any]) -> bool:
    if not isinstance(loan, dict):
        return False
    rem = _safe_int(loan.get("remaining_terms", 0), default=None)
    pay = _safe_float(loan.get("monthly_payment", 0), default=None)
    principal_raw = loan.get("principal_amount", loan.get("principal", pay))
    principal = _safe_float(principal_raw, default=None)
    ovp = _safe_int(loan.get("overdue_periods", 0), default=None)

    inc_raw = loan.get("monthly_income_vnd")
    if inc_raw is None:
        inc_raw = loan.get("monthly_income")

    if rem is None or pay is None or principal is None or ovp is None:
        return False
    if rem <= 0 or pay <= 0 or principal < 0 or ovp < 0:
        return False
    if inc_raw is not None:
        inc = _safe_float(inc_raw, default=None)
        if inc is None or inc <= 0:
            return False
    return True


def build_reminder_heap(
    loans: list[dict[str, Any]],
    as_of_date: date | str | None = None,
) -> list[dict[str, Any]]:
    """Min-Heap sắp theo khóa (status_priority, days_remaining, -monthly_payment, id):

    - 0: Quá hạn (is_overdue == True, overdue_periods > 0 hoặc due_date < as_of_date)
    - 1: Đến hạn hôm nay (due_date == as_of_date)
    - 2: Sắp đến hạn (due_date > as_of_date)
    """
    ref = _parse_iso_date(as_of_date) or _today_vn()
    heap: list[tuple[int, int, float, str, dict[str, Any]]] = []

    if not isinstance(loans, list):
        return []

    for loan in loans:
        if not _is_valid_active_loan(loan):
            continue
        due = _parse_iso_date(loan.get("due_date"))
        if due is None:
            continue

        days_remaining = (due - ref).days
        ovp = _safe_int(loan.get("overdue_periods", 0), default=0) or 0
        raw_overdue = loan.get("is_overdue", False)
        if isinstance(raw_overdue, str):
            explicit_overdue = (
                raw_overdue.strip().lower() in ("true", "1", "yes", "có", "co") or ovp > 0
            )
        else:
            explicit_overdue = bool(raw_overdue) or ovp > 0

        if explicit_overdue or days_remaining < 0:
            priority = 0
            status_label = "Quá hạn"
            days_overdue = max(0, -days_remaining)
        elif days_remaining == 0:
            priority = 1
            status_label = "Đến hạn hôm nay"
            days_overdue = 0
        else:
            priority = 2
            status_label = "Sắp đến hạn"
            days_overdue = 0

        pay = _safe_float(loan.get("monthly_payment"), default=0.0) or 0.0
        enriched = {
            **loan,
            "is_overdue": priority == 0,
            "days_remaining": days_remaining,
            "days_overdue": days_overdue,
            "due_status": status_label,
        }
        lid = str(loan.get("id") or loan.get("loan_id") or "")
        heapq.heappush(heap, (priority, days_remaining, -pay, lid, enriched))

    ordered: list[dict[str, Any]] = []
    while heap:
        ordered.append(heapq.heappop(heap)[4])
    return ordered


def mark_paid(loan: dict[str, Any], as_of_date: date | str | None = None) -> dict[str, Any]:
    """Xử lý thanh toán 1 kỳ cho 1 khoản vay (dict):

    - Giảm remaining_terms đi 1 (tối thiểu 0)
    - Tiến due_date thêm 1 tháng chuẩn lịch (xử lý 28/29/30/31)
    - Giảm overdue_periods đi 1 (tối thiểu 0); cập nhật lại is_overdue theo due_date mới
    """
    if not isinstance(loan, dict):
        raise ValueError("loan phải là dict")

    ref = _parse_iso_date(as_of_date) or _today_vn()
    updated = dict(loan)
    rem = max(0, _safe_int(updated.get("remaining_terms", 0), default=0) or 0)
    if rem == 0:
        updated["is_overdue"] = False
        return updated

    new_rem = rem - 1
    updated["remaining_terms"] = new_rem

    pay = _safe_float(updated.get("monthly_payment", 0), default=0.0) or 0.0
    old_principal = _safe_float(
        updated.get("principal_amount", updated.get("principal", pay * rem)),
        default=pay * rem,
    )
    old_principal = old_principal if old_principal is not None else pay * rem
    updated["principal_amount"] = 0 if new_rem == 0 else max(0, round(old_principal - pay))

    old_due = _parse_iso_date(updated.get("due_date")) or ref
    anchor_day = _safe_int(updated.get("anchor_day"), default=None) or old_due.day
    updated["anchor_day"] = anchor_day
    new_due = add_one_month(old_due, anchor_day)
    updated["due_date"] = new_due.isoformat()

    old_ovp = max(0, _safe_int(updated.get("overdue_periods", 0), default=0) or 0)
    new_ovp = 0 if new_rem == 0 else max(0, old_ovp - 1)
    updated["overdue_periods"] = new_ovp
    updated["is_overdue"] = False if new_rem == 0 else (new_ovp > 0 or new_due < ref)
    return updated


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else "sample_data.json"
    today = parse_date(sys.argv[2]) if len(sys.argv) > 2 else _today_vn()
    if path.endswith(".xlsx"):
        debts, errors = load_debts_from_excel(path, today)
        for code, why in errors:
            print(f"Bỏ qua {code}: {why}")
    else:
        debts = load_debts_from_json(path)
    print(format_reminders(DebtReminder(debts, today=today).get_reminders(today=today)))
