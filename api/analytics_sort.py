"""Module thống kê dư nợ bằng Dictionary (Hash Table) và sắp xếp bằng Merge Sort.

Dự án: Xây dựng Hệ thống Quản lý và Cảnh báo Rủi ro "Mua trước trả sau" (BNPL)
Môn học: Cấu trúc dữ liệu & Giải thuật
Sinh viên thực hiện: Nghiêm Huỳnh Ngọc Anh | MSSV: 050113250039 | STT: 3
Vai trò phụ trách: Thuật toán (Thống kê & Sắp xếp)
Ràng buộc kỹ thuật: 100% Python Standard Library, không import chéo,
                     không mutate dữ liệu gốc, đầu ra chuẩn JSON-serializable.
"""

import copy
import json
import math
from typing import Any, Callable, Dict, List, Tuple

VALID_GROUP_FIELDS = ("platform", "category")
VALID_SORT_FIELDS = ("principal_amount", "late_fee_rate", "estimated_late_fee")


# ==============================================================================
# 1. CÁC HÀM TIỆN ÍCH XỬ LÝ DỮ LIỆU AN TOÀN (EDGE-CASE HANDLING)
# ==============================================================================


def safe_float(
    value: Any,
    default: float = 0.0,
    allow_negative: bool = False,
) -> float:
    """Ép kiểu an toàn về số thực (float), tránh crash hệ thống khi gặp dữ liệu lỗi.

    Mục đích:
        Xử lý các ca biên từ JSON hoặc dữ liệu nhập tay như None, bool, chuỗi số
        có khoảng trắng/dấu phẩy ("3,000,000"), chuỗi rác ("abc"), NaN/Inf hoặc số âm.

    Args:
        value (Any): Giá trị cần chuyển đổi.
        default (float): Giá trị mặc định trả về khi dữ liệu không hợp lệ.
        allow_negative (bool): Cho phép giá trị âm hay không (mặc định False -> 0.0).

    Returns:
        float: Giá trị số thực hợp lệ đã chuẩn hóa.

    Độ phức tạp:
        - Thời gian: O(1)
        - Không gian: O(1)
    """
    if value is None or isinstance(value, bool):
        return default

    try:
        if isinstance(value, str):
            cleaned = value.strip().replace(",", "")
            if not cleaned:
                return default
            numeric_val = float(cleaned)
        else:
            numeric_val = float(value)
    except (ValueError, TypeError):
        return default

    if math.isnan(numeric_val) or math.isinf(numeric_val):
        return default

    if not allow_negative and numeric_val < 0:
        return 0.0

    return numeric_val


def safe_bool(value: Any, default: bool = False) -> bool:
    """Ép kiểu an toàn về giá trị logic (bool) cho trường trạng thái quá hạn.

    Mục đích:
        Chuẩn hóa trường `is_overdue` khi nhận vào bool, số (0/1) hoặc chuỗi ("true"/"false").

    Args:
        value (Any): Giá trị cần chuyển đổi.
        default (bool): Giá trị mặc định nếu không thể xác định.

    Returns:
        bool: Giá trị True hoặc False.

    Độ phức tạp:
        - Thời gian: O(1)
        - Không gian: O(1)
    """
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in ("true", "1", "yes"):
            return True
        if normalized in ("false", "0", "no"):
            return False
    return default


def normalize_label(value: Any, default: str = "Khác") -> str:
    """Chuẩn hóa nhãn chuỗi cho `platform` và `category`.

    Mục đích:
        Loại bỏ khoảng trắng thừa ở hai đầu chuỗi (tránh trường hợp " MoMo " và "MoMo"
        bị tách thành 2 khóa khác nhau trong Dictionary). Nếu thiếu hoặc rỗng, gán "Khác".

    Args:
        value (Any): Chuỗi tên nền tảng hoặc danh mục.
        default (str): Nhãn mặc định khi giá trị rỗng hoặc không hợp lệ.

    Returns:
        str: Nhãn chuỗi đã chuẩn hóa.

    Độ phức tạp:
        - Thời gian: O(m) với m là độ dài chuỗi (coi như O(1) vì nhãn rất ngắn).
        - Không gian: O(m)
    """
    if value is None or isinstance(value, bool):
        return default
    text = str(value).strip()
    return text if text else default


def calculate_single_term_late_fee(loan: Dict[str, Any]) -> float:
    """Tính phí phạt dự kiến khi trễ 1 kỳ thanh toán cho một khoản BNPL.

    Mục đích:
        Tách riêng công thức tính phí phạt để dễ kiểm thử và đồng bộ nghiệp vụ với
        module mô phỏng rủi ro nếu nhóm điều chỉnh công thức sau này.
        Công thức chuẩn:
            estimated_late_fee = late_fee_fixed + (monthly_payment * late_fee_rate)

    Args:
        loan (Dict[str, Any]): Dictionary biểu diễn 1 khoản BNPL theo Data Schema 12 trường.

    Returns:
        float: Phí phạt dự kiến khi trễ 1 kỳ (VND), làm tròn 2 chữ số thập phân.

    Độ phức tạp:
        - Thời gian: O(1)
        - Không gian: O(1)
    """
    if not isinstance(loan, dict):
        return 0.0

    # Công thức chuẩn: Phí phạt cố định + (Số tiền trả mỗi kỳ * Tỷ lệ phạt/kỳ)
    late_fee_fixed = safe_float(loan.get("late_fee_fixed"), default=0.0)
    monthly_payment = safe_float(loan.get("monthly_payment"), default=0.0)
    late_fee_rate = safe_float(loan.get("late_fee_rate"), default=0.0)

    estimated_fee = late_fee_fixed + (monthly_payment * late_fee_rate)
    return round(estimated_fee, 2)


# ==============================================================================
# 2. LÕI THUẬT TOÁN SẮP XẾP MERGE SORT (CHIA ĐỂ TRỊ - STABLE SORT)
# ==============================================================================


def _merge_descending(
    left: List[Any],
    right: List[Any],
    key_fn: Callable[[Any], Tuple[Any, ...]],
) -> List[Any]:
    """Bước Trộn (Conquer/Combine) hai danh sách con đã sắp xếp giảm dần.

    Mục đích:
        Trộn hai mảng con `left` và `right` thành một mảng duy nhất giảm dần theo `key_fn`.
        Sử dụng phép so sánh `>=` để đảm bảo tính ổn định (Stable Sort): khi khóa bằng nhau,
        phần tử nằm ở mảng trái (`left`, xuất hiện trước trong mảng gốc) luôn được chọn trước.

    Args:
        left (List[Any]): Nửa trái đã sắp xếp giảm dần.
        right (List[Any]): Nửa phải đã sắp xếp giảm dần.
        key_fn (Callable): Hàm trích xuất tuple khóa so sánh cho mỗi phần tử.

    Returns:
        List[Any]: Danh sách mới đã trộn theo thứ tự giảm dần.

    Độ phức tạp:
        - Thời gian: O(n_left + n_right)
        - Không gian: O(n_left + n_right)
    """
    merged: List[Any] = []
    i = 0
    j = 0
    len_left = len(left)
    len_right = len(right)

    while i < len_left and j < len_right:
        # Dùng ">=" để bảo toàn thứ tự gốc khi khóa bằng nhau (Stable Sort)
        if key_fn(left[i]) >= key_fn(right[j]):
            merged.append(left[i])
            i += 1
        else:
            merged.append(right[j])
            j += 1

    # Nối phần tử còn dư ở một trong hai mảng con
    if i < len_left:
        merged.extend(left[i:])
    if j < len_right:
        merged.extend(right[j:])

    return merged


def _merge_sort_recursive(
    items: List[Any],
    key_fn: Callable[[Any], Tuple[Any, ...]],
) -> List[Any]:
    """Bước Chia (Divide) đệ quy của thuật toán Merge Sort theo chiều giảm dần.

    Mục đích:
        Chia đôi danh sách liên tiếp cho tới khi kích thước <= 1, sau đó gọi
        `_merge_descending` để gộp dần lên thành danh sách hoàn chỉnh.

    Args:
        items (List[Any]): Danh sách phần tử cần sắp xếp.
        key_fn (Callable): Hàm tạo khóa so sánh cho từng phần tử.

    Returns:
        List[Any]: Danh sách mới đã sắp xếp giảm dần.

    Độ phức tạp:
        - Thời gian: O(n log n) trong mọi trường hợp (Best = Average = Worst).
        - Không gian: O(n) cho mảng phụ và O(log n) cho ngăn xếp đệ quy -> O(n).
    """
    n = len(items)
    if n <= 1:
        return list(items)

    mid = n // 2
    left_sorted = _merge_sort_recursive(items[:mid], key_fn)
    right_sorted = _merge_sort_recursive(items[mid:], key_fn)
    return _merge_descending(left_sorted, right_sorted, key_fn)


# ==============================================================================
# 3. NHÓM HÀM THỐNG KÊ DƯ NỢ BẰNG DICTIONARY (HASH TABLE)
# ==============================================================================


def _aggregate_debt_by_field(
    bnpl_list: List[Dict[str, Any]],
    field_name: str,
) -> Dict[str, float]:
    """Hàm nội bộ gom nhóm tổng dư nợ gốc theo một trường khóa bằng Dictionary.

    Mục đích:
        Duyệt tuyến tính danh sách BNPL đúng 1 lần, dùng Dictionary (Hash Table)
        để cộng dồn `principal_amount` của các khoản hợp lệ (`principal_amount > 0`).

    Args:
        bnpl_list (List[Dict[str, Any]]): Danh sách các khoản BNPL.
        field_name (str): Tên trường gom nhóm ("platform" hoặc "category").

    Returns:
        Dict[str, float]: Từ điển dạng {ten_nhom: tong_principal_amount}.

    Độ phức tạp:
        - Thời gian: O(n) trung bình (mỗi thao tác băm/cập nhật Dictionary là O(1)).
        - Không gian: O(k) với k là số lượng nhóm phân biệt (k << n).
    """
    if not isinstance(bnpl_list, list):
        return {}

    totals: Dict[str, float] = {}
    for item in bnpl_list:
        if not isinstance(item, dict):
            continue

        principal = safe_float(item.get("principal_amount"), default=0.0)
        # Chỉ thống kê các khoản có dư nợ gốc dương (> 0)
        if principal <= 0:
            continue

        group_key = normalize_label(item.get(field_name))
        # Tra cứu và cập nhật trong Hash Table với độ phức tạp trung bình O(1)
        totals[group_key] = round(totals.get(group_key, 0.0) + principal, 2)

    return totals


def aggregate_debt_by_platform(bnpl_list: List[Dict[str, Any]]) -> Dict[str, float]:
    """Thống kê tổng dư nợ gốc (VND) theo từng nền tảng BNPL.

    Mục đích:
        Cung cấp góc nhìn nhanh về mức độ tập trung dư nợ trên các nền tảng như
        SPayLater, Kredivo, MoMo, Fundiin bằng cấu trúc dữ liệu Dictionary.

    Args:
        bnpl_list (List[Dict[str, Any]]): Danh sách các khoản BNPL đầu vào.

    Returns:
        Dict[str, float]: Dictionary dạng {ten_nen_tang: tong_du_no_goc}.

    Độ phức tạp:
        - Thời gian: O(n) trung bình, O(n^2) xấu nhất lý thuyết do đụng độ băm.
        - Không gian: O(k) với k là số nền tảng phân biệt.
    """
    return _aggregate_debt_by_field(bnpl_list, "platform")


def aggregate_debt_by_category(bnpl_list: List[Dict[str, Any]]) -> Dict[str, float]:
    """Thống kê tổng dư nợ gốc (VND) theo từng danh mục mua sắm.

    Mục đích:
        Giúp người dùng nhận diện nhóm chi tiêu chiếm dư nợ lớn nhất (Điện tử,
        Gia dụng, Thời trang, Ăn uống...) thông qua Hash Table.

    Args:
        bnpl_list (List[Dict[str, Any]]): Danh sách các khoản BNPL đầu vào.

    Returns:
        Dict[str, float]: Dictionary dạng {ten_danh_muc: tong_du_no_goc}.

    Độ phức tạp:
        - Thời gian: O(n) trung bình.
        - Không gian: O(k) với k là số danh mục phân biệt.
    """
    return _aggregate_debt_by_field(bnpl_list, "category")


def get_detailed_analytics(
    bnpl_list: List[Dict[str, Any]],
    group_by: str = "platform",
) -> Dict[str, Any]:
    """Tổng hợp thống kê chi tiết bằng Dictionary và xuất JSON chuẩn cho Frontend.

    Mục đích:
        Gom nhóm các khoản BNPL hợp lệ (`principal_amount > 0`) theo `platform` hoặc
        `category`, tính tổng dư nợ, tổng tiền trả hàng tháng, số đơn hàng, tỷ trọng %
        và sắp xếp danh sách nhóm theo tổng dư nợ giảm dần bằng Merge Sort tự cài đặt.

    Args:
        bnpl_list (List[Dict[str, Any]]): Danh sách các khoản BNPL đầu vào.
        group_by (str): Trường gom nhóm, nhận "platform" hoặc "category".

    Returns:
        Dict[str, Any]: Cấu trúc JSON chuẩn gồm:
            - total_debt (float): Tổng dư nợ toàn bộ.
            - total_monthly_payment (float): Tổng tiền phải trả mỗi tháng.
            - total_orders (int): Tổng số khoản hợp lệ.
            - labels (List[str]): Danh sách tên nhóm (sắp xếp dư nợ giảm dần).
            - values (List[float]): Danh sách tổng dư nợ tương ứng từng nhóm.
            - percentages (List[float]): Tỷ trọng % từng nhóm (làm tròn 2 chữ số).
            - counts (List[int]): Số lượng đơn hàng của từng nhóm.
            - details (Dict[str, Dict[str, Any]]): Chi tiết từng nhóm.

    Raises:
        ValueError: Nếu `group_by` không thuộc ("platform", "category").

    Độ phức tạp:
        - Thời gian: O(n + k log k) với n là số khoản BNPL và k là số nhóm phân biệt.
          Vì k << n nên tổng độ phức tạp thực tế tiệm cận O(n).
        - Không gian: O(k) cho bảng băm thống kê và các mảng đầu ra.
    """
    if group_by not in VALID_GROUP_FIELDS:
        raise ValueError(
            f"Tham số group_by không hợp lệ: '{group_by}'. "
            f"Chỉ chấp nhận một trong {VALID_GROUP_FIELDS}."
        )

    empty_result: Dict[str, Any] = {
        "total_debt": 0.0,
        "total_monthly_payment": 0.0,
        "total_orders": 0,
        "labels": [],
        "values": [],
        "percentages": [],
        "counts": [],
        "details": {},
    }

    if not isinstance(bnpl_list, list) or not bnpl_list:
        return empty_result

    # Bước 1: Gom nhóm bằng Hash Table (Dictionary) trong O(n)
    group_map: Dict[str, Dict[str, Any]] = {}
    total_debt = 0.0
    total_monthly_payment = 0.0
    total_orders = 0

    for item in bnpl_list:
        if not isinstance(item, dict):
            continue

        principal = safe_float(item.get("principal_amount"), default=0.0)
        if principal <= 0:
            continue

        monthly = safe_float(item.get("monthly_payment"), default=0.0)
        group_name = normalize_label(item.get(group_by))

        if group_name not in group_map:
            group_map[group_name] = {
                "count": 0,
                "total_principal": 0.0,
                "total_monthly_payment": 0.0,
            }

        bucket = group_map[group_name]
        bucket["count"] += 1
        bucket["total_principal"] = round(bucket["total_principal"] + principal, 2)
        bucket["total_monthly_payment"] = round(
            bucket["total_monthly_payment"] + monthly, 2
        )

        total_debt += principal
        total_monthly_payment += monthly
        total_orders += 1

    if total_orders == 0:
        return empty_result

    total_debt = round(total_debt, 2)
    total_monthly_payment = round(total_monthly_payment, 2)

    # Bước 2: Sắp xếp các nhóm giảm dần theo tổng dư nợ bằng Merge Sort tự cài đặt O(k log k)
    sorted_entries = _merge_sort_recursive(
        list(group_map.items()),
        key_fn=lambda entry: (
            entry[1]["total_principal"],
            entry[1]["count"],
        ),
    )

    # Bước 3: Định dạng dữ liệu đầu ra chuẩn JSON
    labels: List[str] = []
    values: List[float] = []
    percentages: List[float] = []
    counts: List[int] = []
    details: Dict[str, Dict[str, Any]] = {}

    for label, stats in sorted_entries:
        group_principal = round(stats["total_principal"], 2)
        group_monthly = round(stats["total_monthly_payment"], 2)
        group_count = int(stats["count"])
        pct = round((group_principal / total_debt) * 100, 2) if total_debt > 0 else 0.0

        labels.append(label)
        values.append(group_principal)
        percentages.append(pct)
        counts.append(group_count)
        details[label] = {
            "count": group_count,
            "total_principal": group_principal,
            "total_monthly_payment": group_monthly,
            "percentage": pct,
        }

    return {
        "total_debt": total_debt,
        "total_monthly_payment": total_monthly_payment,
        "total_orders": total_orders,
        "labels": labels,
        "values": values,
        "percentages": percentages,
        "counts": counts,
        "details": details,
    }


# ==============================================================================
# 4. NHÓM HÀM SẮP XẾP BNPL BẰNG MERGE SORT & LỌC TOP RỦI RO
# ==============================================================================


def _build_bnpl_sort_key(
    loan: Dict[str, Any],
    sort_by: str,
) -> Tuple[float, float, int]:
    """Tạo tuple khóa so sánh có hỗ trợ tie-breaking cho khoản BNPL.

    Mục đích:
        Áp dụng quy tắc ưu tiên khi sắp xếp giảm dần:
        1. Giá trị khóa chính (`principal_amount` | `late_fee_rate` | `estimated_late_fee`).
        2. Nếu bằng nhau -> ưu tiên `principal_amount` cao hơn.
        3. Nếu tiếp tục bằng nhau -> ưu tiên khoản đang quá hạn (`is_overdue == True`).
        4. Nếu vẫn bằng nhau -> thuật toán Merge Sort bảo toàn thứ tự xuất hiện ban đầu.

    Args:
        loan (Dict[str, Any]): Bản ghi khoản BNPL.
        sort_by (str): Tên tiêu chí sắp xếp chính.

    Returns:
        Tuple[float, float, int]: Bộ khóa (primary_value, principal_amount, overdue_flag).

    Độ phức tạp:
        - Thời gian: O(1)
        - Không gian: O(1)
    """
    principal = safe_float(loan.get("principal_amount"), default=0.0)
    is_overdue_flag = 1 if safe_bool(loan.get("is_overdue"), default=False) else 0

    if sort_by == "principal_amount":
        primary_val = principal
    elif sort_by == "late_fee_rate":
        primary_val = safe_float(loan.get("late_fee_rate"), default=0.0)
    elif sort_by == "estimated_late_fee":
        primary_val = calculate_single_term_late_fee(loan)
    else:
        primary_val = principal

    return (primary_val, principal, is_overdue_flag)


def merge_sort_bnpl(
    bnpl_list: List[Dict[str, Any]],
    sort_by: str = "principal_amount",
) -> List[Dict[str, Any]]:
    """Sắp xếp danh sách các khoản BNPL giảm dần bằng thuật toán Merge Sort tự cài đặt.

    Mục đích:
        Xếp hạng mức độ ưu tiên xử lý nợ/rủi ro theo 1 trong 3 tiêu chí:
        - "principal_amount": Tổng tiền gốc/dư nợ còn lại giảm dần.
        - "late_fee_rate": Tỷ lệ lãi/phí phạt % mỗi kỳ giảm dần.
        - "estimated_late_fee": Phí phạt dự kiến khi trễ 1 kỳ giảm dần.
        Đảm bảo KHÔNG làm biến đổi danh sách gốc (tạo bản sao độc lập và đính kèm
        thêm trường `estimated_late_fee` đã tính sẵn).

    Args:
        bnpl_list (List[Dict[str, Any]]): Danh sách khoản BNPL đầu vào.
        sort_by (str): Tiêu chí sắp xếp ("principal_amount", "late_fee_rate",
            hoặc "estimated_late_fee").

    Returns:
        List[Dict[str, Any]]: Danh sách bản sao mới đã sắp xếp giảm dần chuẩn JSON.

    Raises:
        ValueError: Nếu `sort_by` không nằm trong 3 tiêu chí hợp lệ.

    Độ phức tạp:
        - Thời gian: O(n log n) ở mọi trường hợp (Best = Average = Worst).
        - Không gian: O(n) để sao chép danh sách an toàn và cấp phát mảng trộn phụ.
    """
    if sort_by not in VALID_SORT_FIELDS:
        raise ValueError(
            f"Tiêu chí sắp xếp không hợp lệ: '{sort_by}'. "
            f"Chỉ chấp nhận một trong {VALID_SORT_FIELDS}."
        )

    if not isinstance(bnpl_list, list) or not bnpl_list:
        return []

    # Tạo bản sao sâu (deep copy) để bảo vệ tuyệt đối dữ liệu gốc khỏi mutation
    sanitized_copies: List[Dict[str, Any]] = []
    for item in bnpl_list:
        if not isinstance(item, dict):
            continue
        cloned = copy.deepcopy(item)
        cloned["estimated_late_fee"] = calculate_single_term_late_fee(cloned)
        sanitized_copies.append(cloned)

    if len(sanitized_copies) <= 1:
        return sanitized_copies

    return _merge_sort_recursive(
        sanitized_copies,
        key_fn=lambda loan: _build_bnpl_sort_key(loan, sort_by),
    )


def get_top_risk_loans(
    bnpl_list: List[Dict[str, Any]],
    sort_by: str = "principal_amount",
    top_n: int = 5,
) -> List[Dict[str, Any]]:
    """Lấy nhanh Top N khoản BNPL có dư nợ hoặc rủi ro phí phạt cao nhất.

    Mục đích:
        Phục vụ bảng cảnh báo ưu tiên trả nợ (Top Risk Loans).

    Args:
        bnpl_list (List[Dict[str, Any]]): Danh sách khoản BNPL đầu vào.
        sort_by (str): Tiêu chí xếp hạng ("principal_amount", "late_fee_rate",
            hoặc "estimated_late_fee").
        top_n (int): Số lượng khoản tối đa cần trả về (mặc định 5).

    Returns:
        List[Dict[str, Any]]: Danh sách tối đa `top_n` khoản rủi ro cao nhất.

    Độ phức tạp:
        - Thời gian: O(n log n) do gọi `merge_sort_bnpl`.
        - Không gian: O(n)
    """
    if not isinstance(top_n, int) or top_n <= 0:
        return []

    sorted_loans = merge_sort_bnpl(bnpl_list, sort_by=sort_by)
    return sorted_loans[:top_n]


# ==============================================================================
# 5. THỰC NGHIỆM, UNIT TEST QA & BENCHMARK (CHỈ CHẠY KHI GỌI TRỰC TIẾP FILE)
# ==============================================================================


if __name__ == "__main__":
    import os
    import random
    import time

    FALLBACK_SAMPLE_DATA = [
        {
            "id": "BNPL001",
            "item_name": "Laptop ASUS Vivobook 15",
            "platform": "Kredivo",
            "category": "Điện tử",
            "principal_amount": 9000000,
            "monthly_payment": 1500000,
            "total_terms": 12,
            "remaining_terms": 6,
            "due_date": "2027-01-10",
            "late_fee_fixed": 50000,
            "late_fee_rate": 0.06,
            "is_overdue": False,
        },
        {
            "id": "BNPL002",
            "item_name": "Tai nghe Sony WH-1000XM5",
            "platform": "SPayLater",
            "category": "Điện tử",
            "principal_amount": 6000000,
            "monthly_payment": 1000000,
            "total_terms": 6,
            "remaining_terms": 6,
            "due_date": "2026-12-20",
            "late_fee_fixed": 30000,
            "late_fee_rate": 0.05,
            "is_overdue": True,
        },
        {
            "id": "BNPL003",
            "item_name": "Máy lọc không khí Xiaomi 4",
            "platform": "MoMo",
            "category": "Gia dụng",
            "principal_amount": 4000000,
            "monthly_payment": 800000,
            "total_terms": 6,
            "remaining_terms": 5,
            "due_date": "2027-01-15",
            "late_fee_fixed": 40000,
            "late_fee_rate": 0.05,
            "is_overdue": False,
        },
        {
            "id": "BNPL004",
            "item_name": "Nồi chiên không dầu Philips",
            "platform": "SPayLater",
            "category": "Gia dụng",
            "principal_amount": 3000000,
            "monthly_payment": 750000,
            "total_terms": 6,
            "remaining_terms": 4,
            "due_date": "2027-01-18",
            "late_fee_fixed": 30000,
            "late_fee_rate": 0.05,
            "is_overdue": False,
        },
        {
            "id": "BNPL005",
            "item_name": "Giày chạy bộ Nike Pegasus",
            "platform": "Fundiin",
            "category": "Thời trang",
            "principal_amount": 3000000,
            "monthly_payment": 1000000,
            "total_terms": 3,
            "remaining_terms": 3,
            "due_date": "2026-12-22",
            "late_fee_fixed": 0,
            "late_fee_rate": 0.08,
            "is_overdue": True,
        },
        {
            "id": "BNPL006",
            "item_name": "Áo khoác Uniqlo Ultra Light",
            "platform": "SPayLater",
            "category": "Thời trang",
            "principal_amount": 3000000,
            "monthly_payment": 600000,
            "total_terms": 6,
            "remaining_terms": 5,
            "due_date": "2027-01-25",
            "late_fee_fixed": 30000,
            "late_fee_rate": 0.05,
            "is_overdue": False,
        },
        {
            "id": "BNPL007",
            "item_name": "Đồng hồ thông minh Garmin",
            "platform": "Kredivo",
            "category": "Điện tử",
            "principal_amount": 5000000,
            "monthly_payment": 1250000,
            "total_terms": 6,
            "remaining_terms": 4,
            "due_date": "2026-12-25",
            "late_fee_fixed": 50000,
            "late_fee_rate": 0.07,
            "is_overdue": True,
        },
        {
            "id": "BNPL008",
            "item_name": "Máy pha cà phê Delonghi",
            "platform": "MoMo",
            "category": "Gia dụng",
            "principal_amount": 2400000,
            "monthly_payment": 600000,
            "total_terms": 6,
            "remaining_terms": 4,
            "due_date": "2027-01-12",
            "late_fee_fixed": 40000,
            "late_fee_rate": 0.04,
            "is_overdue": False,
        },
        {
            "id": "BNPL009",
            "item_name": "Combo tiệc Buffet Hải Sản",
            "platform": "MoMo",
            "category": "Ăn uống",
            "principal_amount": 1600000,
            "monthly_payment": 400000,
            "total_terms": 4,
            "remaining_terms": 4,
            "due_date": "2026-12-26",
            "late_fee_fixed": 20000,
            "late_fee_rate": 0.06,
            "is_overdue": True,
        },
        {
            "id": "BNPL010",
            "item_name": "Túi xách da Charles & Keith",
            "platform": "Fundiin",
            "category": "Thời trang",
            "principal_amount": 1500000,
            "monthly_payment": 500000,
            "total_terms": 3,
            "remaining_terms": 3,
            "due_date": "2027-01-20",
            "late_fee_fixed": 0,
            "late_fee_rate": 0.05,
            "is_overdue": False,
        },
        {
            "id": "BNPL011",
            "item_name": "Gói EatClean dinh dưỡng 1 tháng",
            "platform": "Fundiin",
            "category": "Ăn uống",
            "principal_amount": 900000,
            "monthly_payment": 300000,
            "total_terms": 3,
            "remaining_terms": 3,
            "due_date": "2027-01-28",
            "late_fee_fixed": 0,
            "late_fee_rate": 0.04,
            "is_overdue": False,
        },
        {
            "id": "BNPL012",
            "item_name": "Voucher lẩu Haidilao nhóm",
            "platform": "SPayLater",
            "category": "Ăn uống",
            "principal_amount": 600000,
            "monthly_payment": 300000,
            "total_terms": 2,
            "remaining_terms": 2,
            "due_date": "2027-01-08",
            "late_fee_fixed": 30000,
            "late_fee_rate": 0.05,
            "is_overdue": False,
        },
    ]

    data_path = "sample_data.json"
    if os.path.exists(data_path):
        with open(data_path, "r", encoding="utf-8") as f:
            bnpl_data = json.load(f)
        print(f"Đã đọc '{data_path}' ({len(bnpl_data)} khoản BNPL).")
    else:
        bnpl_data = copy.deepcopy(FALLBACK_SAMPLE_DATA)
        print(f"Dùng dữ liệu mẫu dự phòng ({len(bnpl_data)} khoản BNPL).")

    # --- 1. Thống kê theo Nền tảng & Danh mục ---
    platform_stats = get_detailed_analytics(bnpl_data, group_by="platform")
    category_stats = get_detailed_analytics(bnpl_data, group_by="category")

    print("\n=== BẢNG 3.1: THỐNG KÊ THEO NỀN TẢNG ===")
    print(json.dumps(platform_stats, ensure_ascii=False, indent=2))

    print("\n=== BẢNG 3.2: THỐNG KÊ THEO DANH MỤC ===")
    print(json.dumps(category_stats, ensure_ascii=False, indent=2))

    # --- 2. Sắp xếp Top 5 theo 3 tiêu chí ---
    for criterion in VALID_SORT_FIELDS:
        top5 = get_top_risk_loans(bnpl_data, sort_by=criterion, top_n=5)
        print(f"\n=== TOP 5 THEO '{criterion}' ===")
        for idx, loan in enumerate(top5, start=1):
            print(
                f"{idx}. {loan['id']} | {loan['item_name']} | {loan['platform']} | "
                f"Gốc: {loan['principal_amount']:,.0f} | "
                f"Tỷ lệ: {loan['late_fee_rate']*100:.1f}% | "
                f"Phạt 1 kỳ: {loan['estimated_late_fee']:,.0f} | "
                f"Quá hạn: {loan['is_overdue']}"
            )

    # --- 3. Unit Test QA (Ca biên & đối chiếu sorted()) ---
    original_snapshot = copy.deepcopy(bnpl_data)

    # Danh sách rỗng
    empty_stats = get_detailed_analytics([], group_by="platform")
    assert empty_stats["total_debt"] == 0.0 and empty_stats["total_orders"] == 0
    assert merge_sort_bnpl([], sort_by="principal_amount") == []
    assert get_top_risk_loans([], top_n=5) == []

    # Danh sách 1 phần tử
    single_res = merge_sort_bnpl([copy.deepcopy(bnpl_data[0])], sort_by="estimated_late_fee")
    assert len(single_res) == 1 and single_res[0]["estimated_late_fee"] == 140000.0

    # Dữ liệu bẩn
    dirty_data = [
        {
            "id": "D1",
            "platform": "  MoMo  ",
            "category": "",
            "principal_amount": "2000000",
            "monthly_payment": "500000",
            "late_fee_fixed": None,
            "late_fee_rate": "0.05",
            "is_overdue": "true",
        },
        {
            "id": "D2",
            "platform": "MoMo",
            "category": None,
            "principal_amount": 1000000,
            "monthly_payment": 250000,
            "late_fee_fixed": 20000,
            "late_fee_rate": 0.04,
            "is_overdue": False,
        },
        {
            "id": "D3_NEG",
            "platform": "Kredivo",
            "category": "Điện tử",
            "principal_amount": -500000,
            "monthly_payment": "abc",
            "late_fee_fixed": -10000,
            "late_fee_rate": None,
            "is_overdue": False,
        },
        {"id": "D4_ZERO", "platform": "Fundiin", "principal_amount": 0},
    ]
    assert aggregate_debt_by_platform(dirty_data) == {"MoMo": 3000000.0}
    assert aggregate_debt_by_category(dirty_data) == {"Khác": 3000000.0}

    # Tie-breaking & Stable Sort nhóm 3,000,000 VND
    sorted_all = merge_sort_bnpl(bnpl_data, sort_by="principal_amount")
    tied_3m = [x["id"] for x in sorted_all if x["principal_amount"] == 3000000]
    assert tied_3m == ["BNPL005", "BNPL004", "BNPL006"]

    # Đối chiếu 100% với Python sorted()
    for criterion in VALID_SORT_FIELDS:
        custom_res = merge_sort_bnpl(bnpl_data, sort_by=criterion)
        ref = copy.deepcopy(bnpl_data)
        for item in ref:
            item["estimated_late_fee"] = calculate_single_term_late_fee(item)
        python_res = sorted(
            ref,
            key=lambda loan: _build_bnpl_sort_key(loan, criterion),
            reverse=True,
        )
        assert [x["id"] for x in custom_res] == [x["id"] for x in python_res]

    # No mutation
    assert bnpl_data == original_snapshot

    # Tham số không hợp lệ
    for fn, kwargs in (
        (merge_sort_bnpl, {"sort_by": "invalid"}),
        (get_detailed_analytics, {"group_by": "invalid"}),
    ):
        try:
            fn(bnpl_data, **kwargs)
            raise AssertionError("Phải báo ValueError với tham số sai!")
        except ValueError:
            pass

    print("\n[PASS] Toàn bộ Unit Test QA đều đạt 100%!")

    # --- 4. Benchmark hiệu năng ---
    def generate_synthetic(n: int, seed: int = 42) -> List[Dict[str, Any]]:
        rng = random.Random(seed)
        platforms = ["SPayLater", "Kredivo", "MoMo", "Fundiin"]
        categories = ["Điện tử", "Thời trang", "Ăn uống", "Gia dụng"]
        synthetic_rows: List[Dict[str, Any]] = []
        for i in range(n):
            principal = rng.randint(5, 100) * 100000
            terms = rng.choice([3, 6, 9, 12])
            synthetic_rows.append(
                {
                    "id": f"SIM{i:05d}",
                    "item_name": f"Sản phẩm #{i}",
                    "platform": rng.choice(platforms),
                    "category": rng.choice(categories),
                    "principal_amount": principal,
                    "monthly_payment": round(principal / terms, 2),
                    "total_terms": terms,
                    "remaining_terms": rng.randint(1, terms),
                    "due_date": "2027-01-15",
                    "late_fee_fixed": rng.choice([0, 20000, 30000, 50000]),
                    "late_fee_rate": rng.choice([0.04, 0.05, 0.06, 0.07, 0.08]),
                    "is_overdue": rng.choice([True, False]),
                }
            )
        return synthetic_rows

    def aggregate_nested_list(items: List[Dict[str, Any]]) -> Dict[str, float]:
        unique: List[str] = []
        for it in items:
            p = normalize_label(it.get("platform"))
            if p not in unique:
                unique.append(p)
        out: Dict[str, float] = {}
        for p in unique:
            s = 0.0
            for it in items:
                if normalize_label(it.get("platform")) == p:
                    val = safe_float(it.get("principal_amount"))
                    if val > 0:
                        s += val
            out[p] = round(s, 2)
        return out

    def bubble_sort_desc(
        items: List[Dict[str, Any]],
        sort_by: str = "principal_amount",
    ) -> List[Dict[str, Any]]:
        arr = [dict(x) for x in items]
        n = len(arr)
        for i in range(n):
            swapped = False
            for j in range(0, n - i - 1):
                if _build_bnpl_sort_key(arr[j], sort_by) < _build_bnpl_sort_key(
                    arr[j + 1], sort_by
                ):
                    arr[j], arr[j + 1] = arr[j + 1], arr[j]
                    swapped = True
            if not swapped:
                break
        return arr

    sizes = [100, 1000, 5000, 10000]
    print("\n=== BENCHMARK 1: DICTIONARY O(n) VS LIST DUYỆT LỒNG NHAU ===")
    for n in sizes:
        ds = generate_synthetic(n)
        t0 = time.perf_counter()
        r1 = aggregate_debt_by_platform(ds)
        t_dict = (time.perf_counter() - t0) * 1000

        t0 = time.perf_counter()
        r2 = aggregate_nested_list(ds)
        t_list = (time.perf_counter() - t0) * 1000
        assert r1 == r2
        print(f"n={n:>5,}: Dict={t_dict:>7.3f} ms | ListNested={t_list:>7.3f} ms | Speedup={t_list/t_dict:.2f}x")

    print("\n=== BENCHMARK 2: MERGE SORT VS BUBBLE SORT VS TIMSORT ===")
    for n in sizes:
        ds = generate_synthetic(n)
        t0 = time.perf_counter()
        _ = merge_sort_bnpl(ds, sort_by="principal_amount")
        t_merge = (time.perf_counter() - t0) * 1000

        if n <= 1000:
            t0 = time.perf_counter()
            _ = bubble_sort_desc(ds, sort_by="principal_amount")
            t_bubble = f"{(time.perf_counter() - t0) * 1000:>7.3f} ms"
        else:
            t_bubble = "Quá chậm (>15s)"

        t0 = time.perf_counter()
        _ = sorted(
            ds,
            key=lambda loan: _build_bnpl_sort_key(loan, "principal_amount"),
            reverse=True,
        )
        t_tim = (time.perf_counter() - t0) * 1000
        print(f"n={n:>5,}: MergeSort={t_merge:>7.3f} ms | Bubble={t_bubble} | Timsort={t_tim:>7.3f} ms")
