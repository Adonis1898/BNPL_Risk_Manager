
"""Module nhắc nợ BNPL dùng Priority Queue (min-heap, heapq).

Cách dùng khi ghép app:
    reminder = DebtReminder(load_debts_from_json("sample_data.json"))
    reminder.get_nearest(5)            # 5 kỳ ưu tiên nhất
    reminder.get_reminders(within=7)   # quá hạn + đến hạn trong 7 ngày
"""
import calendar
import heapq
import json
from datetime import date, datetime
from itertools import count

URGENT_DAYS = 3   # <= 3 ngày: khẩn cấp
SOON_DAYS = 7     # <= 7 ngày: sắp đến hạn
REQUIRED_KEYS = ("id", "item_name", "platform", "monthly_payment",
                 "remaining_terms", "due_date", "is_overdue")


def parse_date(value):
    """Nhận date, datetime hoặc chuỗi YYYY-MM-DD."""
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return datetime.strptime(str(value), "%Y-%m-%d").date()


def validate(debt):
    """Trả về bản sao đã chuẩn hóa; ném ValueError nếu dữ liệu lỗi."""
    missing = [k for k in REQUIRED_KEYS if k not in debt]
    if missing:
        raise ValueError(f"thiếu trường {missing}")
    if not debt["id"]:
        raise ValueError("id rỗng")
    d = dict(debt)
    d["due_date"] = parse_date(d["due_date"])
    if not isinstance(d["monthly_payment"], (int, float)) or not d["monthly_payment"] > 0:
        raise ValueError("monthly_payment phải là số dương")
    if not isinstance(d["remaining_terms"], int) or d["remaining_terms"] <= 0:
        raise ValueError("remaining_terms phải là số nguyên dương")
    if not isinstance(d["is_overdue"], bool):
        raise ValueError("is_overdue phải là True/False")
    return d


def classify(days_left, is_overdue=False):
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


def add_one_month(d, anchor_day):
    """Cộng 1 tháng, giữ ngày gốc (31/1 -> 28/2 -> 31/3)."""
    year, month = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)
    return date(year, month, min(anchor_day, calendar.monthrange(year, month)[1]))


class DebtReminder:
    """Min-heap các kỳ thanh toán, mỗi khoản nợ giữ một kỳ gần nhất.

    Khóa: (nhóm, ngày đến hạn, -số tiền, thứ tự thêm, id)
    nhóm = 0 nếu đã bị đánh dấu quá hạn, ngược lại 1.
    Khi sửa/xóa, phần tử cũ ở lại trong heap và bị bỏ qua khi lên đỉnh
    (lazy deletion), nên không phải tìm kiếm trong heap.
    """

    def __init__(self, debts=()):
        self._seq = count()
        self._debts = {}    # id -> dữ liệu khoản nợ
        self._live = {}     # id -> phần tử heap còn hiệu lực
        self._heap = []
        for raw in debts:
            d = validate(raw)
            if d["id"] in self._debts:
                raise ValueError(f"trùng id {d['id']}")
            self._heap.append(self._register(d))
        heapq.heapify(self._heap)                      # O(n)

    def __len__(self):
        return len(self._debts)

    def _register(self, d):
        d.setdefault("anchor_day", d["due_date"].day)
        entry = (0 if d["is_overdue"] else 1, d["due_date"],
                 -d["monthly_payment"], next(self._seq), d["id"])
        self._debts[d["id"]] = d
        self._live[d["id"]] = entry
        return entry

    def add(self, debt):
        """Thêm mới hoặc cập nhật một khoản nợ: O(log n)."""
        heapq.heappush(self._heap, self._register(validate(debt)))

    def remove(self, debt_id):
        """Xóa một khoản nợ: O(1), dọn khỏi heap sau."""
        del self._debts[debt_id]
        del self._live[debt_id]

    def mark_paid(self, debt_id, today=None):
        """Thanh toán một kỳ, đẩy kỳ tiếp theo vào heap: O(log n)."""
        today = parse_date(today or date.today())
        d = dict(self._debts[debt_id])
        d["remaining_terms"] -= 1
        if d["remaining_terms"] == 0:
            self.remove(debt_id)
            return None
        d["due_date"] = add_one_month(d["due_date"], d["anchor_day"])
        d["is_overdue"] = d["due_date"] < today
        heapq.heappush(self._heap, self._register(d))
        return d["due_date"]

    def _pop_live(self):
        """Lấy phần tử còn hiệu lực ở đỉnh heap, bỏ phần tử cũ."""
        while self._heap:
            entry = heapq.heappop(self._heap)
            if self._live.get(entry[-1]) is entry:
                return entry
        return None

    def _describe(self, debt_id, today):
        d = self._debts[debt_id]
        days_left = (d["due_date"] - today).days       # so sánh ngày
        level, message = classify(days_left, d["is_overdue"])
        return {
            "id": debt_id,
            "item_name": d["item_name"],
            "platform": d["platform"],
            "monthly_payment": d["monthly_payment"],
            "due_date": d["due_date"].isoformat(),
            "days_left": days_left,
            "level": level,
            "message": message,
        }

    def _extract(self, today, keep_going):
        """Pop theo thứ tự ưu tiên rồi push lại: O(k log n)."""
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

    def get_nearest(self, k=5, today=None):
        """k kỳ ưu tiên nhất (không làm mất dữ liệu)."""
        today = parse_date(today or date.today())
        return self._extract(today, lambda e, info, n: n < k)

    def get_reminders(self, within=SOON_DAYS, today=None):
        """Mọi khoản quá hạn và khoản đến hạn trong `within` ngày."""
        today = parse_date(today or date.today())
        return self._extract(
            today, lambda e, info, n: e[0] == 0 or info["days_left"] <= within)


def load_debts_from_json(path):
    """Đọc sample_data.json (một list các dict theo schema của nhóm)."""
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def load_debts_from_excel(path, today=None):
    """Đọc file Excel khách hàng theo sheet Schema_Mapping.

    Trả về (debts, errors). Cần cài openpyxl. Mở file bằng Excel/Google Sheets
    ít nhất một lần để các công thức có sẵn giá trị.
    """
    from openpyxl import load_workbook

    today = parse_date(today or date.today())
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
            debts.append(validate({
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
                "is_overdue": late > 0 or due < today,
            }))
        except (ValueError, TypeError) as exc:
            errors.append((code, str(exc)))
    return debts, errors


def format_reminders(items):
    lines = [f"{'Mã':<7}{'Nền tảng':<11}{'Số tiền (đ)':>13}  {'Đến hạn':<12}Cảnh báo"]
    for r in items:
        lines.append(f"{r['id']:<7}{r['platform']:<11}{r['monthly_payment']:>13,.0f}  "
                     f"{r['due_date']:<12}[{r['level']}] {r['message']}")
    return "\n".join(lines)


if __name__ == "__main__":
    import sys

    path = sys.argv[1] if len(sys.argv) > 1 else "sample_data.json"
    today = parse_date(sys.argv[2]) if len(sys.argv) > 2 else date.today()
    if path.endswith(".xlsx"):
        debts, errors = load_debts_from_excel(path, today)
        for code, why in errors:
            print(f"Bỏ qua {code}: {why}")
    else:
        debts = load_debts_from_json(path)
    print(format_reminders(DebtReminder(debts).get_reminders(today=today)))
