# scripts/migrate_from_excel.py
from __future__ import annotations

import json
from pathlib import Path
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
EXCEL_PATH = ROOT / "Bang_Cong_Thuc_Phi_Phat_4_Nen_Tang.xlsx"
OLD_SAMPLE_PATH = ROOT / "sample_data.json"
OUT_ROOT_PATH = ROOT / "sample_data.json"
OUT_PUBLIC_PATH = ROOT / "public" / "sample_data.json"

PLATFORM_COLS = {
    "SPayLater": "SPayLater (VNĐ)",
    "Kredivo": "Kredivo (VNĐ)",
    "MoMo": "MoMo (VNĐ)",
    "Fundiin": "Fundiin (VNĐ)",
}

# Gán nhóm mua sắm minh họa cố định (deterministic) theo nền tảng & mã số
CATEGORIES_BY_PLATFORM = {
    "SPayLater": ["Thời trang", "Điện tử", "Gia dụng", "Mỹ phẩm"],
    "Kredivo": ["Điện tử", "Giáo dục", "Gia dụng", "Sức khỏe"],
    "MoMo": ["Ăn uống", "Di chuyển", "Thời trang", "Sức khỏe"],
    "Fundiin": ["Thời trang", "Giáo dục", "Mỹ phẩm", "Gia dụng"],
}

DEFAULT_FIXED_FEE = {
    "SPayLater": 30000,
    "Kredivo": 0,
    "MoMo": 0,
    "Fundiin": 0,
}


def pick_category(customer_id: str, platform: str) -> str:
    idx = int(customer_id.replace("CN", ""))
    pool = CATEGORIES_BY_PLATFORM[platform]
    return pool[idx % len(pool)]


def main() -> None:
    # Giữ lại due_date, total_terms, remaining_terms, late_fee từ sample_data.json cũ
    with OLD_SAMPLE_PATH.open("r", encoding="utf-8") as f:
        old_rows = json.load(f)
    old_map = {row["id"]: row for row in old_rows}

    df = pd.read_excel(EXCEL_PATH, sheet_name="4_Du_Lieu_52_KH", header=3)
    df = df[df["Mã KH"].astype(str).str.startswith("CN")].copy()

    records: list[dict] = []
    for _, row in df.iterrows():
        cid = str(row["Mã KH"]).strip()
        full_name = str(row["Họ và tên"]).strip()
        job = str(row["Nghề nghiệp"]).strip()
        income = int(pd.to_numeric(row["Thu nhập/tháng (VNĐ)"], errors="coerce") or 0)
        overdue_periods = int(pd.to_numeric(row["Số kỳ trễ"], errors="coerce") or 0)
        meta = old_map.get(cid, {})

        due_date = meta.get("due_date", "2027-01-10")
        total_terms = int(meta.get("total_terms", 6))
        remaining_terms = int(meta.get("remaining_terms", 3))
        is_overdue_flag = overdue_periods > 0

        # Giữ nguyên CN052 (dòng kiểm thử dữ liệu lỗi/âm) thành 1 bản ghi riêng
        if cid == "CN052":
            records.append(
                {
                    "id": "CN052",
                    "customer_id": "CN052",
                    "item_name": f"Khoản BNPL - {full_name} (Test lỗi/0) ({job})",
                    "platform": meta.get("platform", "Kredivo"),
                    "category": "Khác",
                    "category_is_synthetic": True,
                    "principal_amount": int(meta.get("principal_amount", -4500000)),
                    "monthly_payment": int(meta.get("monthly_payment", -1500000)),
                    "total_terms": total_terms,
                    "remaining_terms": remaining_terms,
                    "due_date": due_date,
                    "late_fee_fixed": 0,
                    "late_fee_rate": 0.05,
                    "is_overdue": False,
                    "monthly_income_vnd": income,
                    "overdue_periods": overdue_periods,
                }
            )
            continue

        # Tách mỗi nền tảng có số tiền > 0 thành 1 dòng riêng
        active_splits = []
        for platform, col in PLATFORM_COLS.items():
            pay = int(pd.to_numeric(row[col], errors="coerce") or 0)
            if pay > 0:
                active_splits.append((platform, pay))

        for platform, pay in active_splits:
            rec_id = cid if len(active_splits) == 1 else f"{cid}-{platform[:2].upper()}"
            # Ưu tiên giữ nguyên phí cố định 30.000 của SPayLater hoặc hồ sơ đang trễ hạn cũ
            fixed_fee = int(meta.get("late_fee_fixed", 0)) if is_overdue_flag else DEFAULT_FIXED_FEE[platform]
            records.append(
                {
                    "id": rec_id,
                    "customer_id": cid,
                    "item_name": f"{platform} - {full_name} ({job})",
                    "platform": platform,
                    "category": pick_category(cid, platform),
                    "category_is_synthetic": True,
                    "principal_amount": pay * remaining_terms,
                    "monthly_payment": pay,
                    "total_terms": total_terms,
                    "remaining_terms": remaining_terms,
                    "due_date": due_date,
                    "late_fee_fixed": fixed_fee,
                    "late_fee_rate": 0.05,
                    "is_overdue": is_overdue_flag,
                    "monthly_income_vnd": income,
                    "overdue_periods": overdue_periods,
                }
            )

    text = json.dumps(records, ensure_ascii=False, indent=2)
    OUT_ROOT_PATH.write_text(text, encoding="utf-8")
    OUT_PUBLIC_PATH.write_text(text, encoding="utf-8")
    print(f"Đã xuất {len(records)} dòng chuẩn hóa (từ {len(df)} KH) vào root & public/sample_data.json.")


if __name__ == "__main__":
    main()
