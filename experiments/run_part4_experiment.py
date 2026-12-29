from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date
import json
from pathlib import Path
import sys
from typing import Any

# Cho phép chạy trực tiếp từ thư mục gốc dự án hoặc thư mục experiments/
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from api.risk_simulator import (
    evaluate_risk_level,
    simulate_late_penalty,
    simulate_portfolio_late_risk,
)

DEFAULT_DATA_CANDIDATES = (
    ROOT_DIR / "sample_data.json",
    ROOT_DIR / "data" / "sample_data.json",
)
EXPECTED_BASELINE_COUNTS = {
    "An toàn": 32,
    "Cảnh báo": 8,
    "Báo động đỏ": 10,
    "Dữ liệu không hợp lệ": 2,
}


def load_records(path: Path) -> list[dict[str, Any]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return raw
    if isinstance(raw, dict):
        for key in ("data", "records", "customers", "loans", "items"):
            if isinstance(raw.get(key), list):
                return raw[key]
    raise ValueError(f"Không nhận diện được cấu trúc danh sách hồ sơ trong {path}")


def extract_record_fields(record: dict[str, Any], idx: int) -> tuple[str, Any, list[dict[str, Any]]]:
    rec_id = str(
        record.get("loan_id")
        or record.get("customer_id")
        or record.get("id")
        or f"REC_{idx + 1:03d}"
    )
    income = record.get("monthly_income_vnd")
    if income is None:
        income = record.get("monthly_income")
    if income is None:
        income = record.get("income")
    loans = record.get("bnpl_list") if isinstance(record.get("bnpl_list"), list) else [record]
    return rec_id, income, loans


def resolve_data_path(cli_arg: str | None) -> Path:
    if cli_arg:
        p = Path(cli_arg)
        if not p.exists():
            raise FileNotFoundError(f"Không tìm thấy tệp dữ liệu: {p}")
        return p
    for candidate in DEFAULT_DATA_CANDIDATES:
        if candidate.exists():
            return candidate
    raise FileNotFoundError(
        "Không tìm thấy 'sample_data.json'. Hãy truyền đường dẫn qua tham số dòng lệnh."
    )


def run_experiment(data_path: Path, as_of: date, output_path: Path) -> dict[str, Any]:
    records = load_records(data_path)

    baseline_counter: Counter[str] = Counter()
    date_aware_counter: Counter[str] = Counter()
    platform_counter: Counter[str] = Counter()
    due_date_flipped: list[dict[str, Any]] = []
    due_today_list: list[str] = []
    invalid_details: list[dict[str, Any]] = []
    per_record_results: list[dict[str, Any]] = []
    valid_active_loans: list[dict[str, Any]] = []

    for idx, rec in enumerate(records):
        rec_id, income, loans = extract_record_fields(rec, idx)
        baseline = evaluate_risk_level(loans, income, as_of_date=None)
        date_aware = evaluate_risk_level(loans, income, as_of_date=as_of)

        baseline_counter[baseline["risk_level"]] += 1
        date_aware_counter[date_aware["risk_level"]] += 1

        for loan in loans:
            platform = str(loan.get("platform") or loan.get("provider") or "Không xác định")
            platform_counter[platform] += 1

        if baseline["risk_level"] == "Dữ liệu không hợp lệ":
            invalid_details.append({"id": rec_id, "errors": baseline["errors"]})
        else:
            valid_active_loans.extend(loans)

        if not baseline["is_overdue"] and date_aware["is_overdue"]:
            due_date_flipped.append(
                {
                    "id": rec_id,
                    "due_date": rec.get("due_date"),
                    "baseline_level": baseline["risk_level"],
                    "date_aware_level": date_aware["risk_level"],
                    "reasons": date_aware["overdue_loans"],
                }
            )
        if date_aware["due_today_loans"]:
            due_today_list.extend(date_aware["due_today_loans"])

        per_record_results.append(
            {
                "id": rec_id,
                "platform": rec.get("platform") or rec.get("provider"),
                "due_date": rec.get("due_date"),
                "baseline": baseline,
                "date_aware": date_aware,
            }
        )

    # Mô phỏng danh mục 3 kỳ trên toàn bộ khoản hợp lệ
    sim_compound_raw = simulate_portfolio_late_risk(
        valid_active_loans, max_periods=3, compound=True, fallback_fixed_fee=0.0
    )
    sim_simple_raw = simulate_portfolio_late_risk(
        valid_active_loans, max_periods=3, compound=False, fallback_fixed_fee=0.0
    )
    sim_compound_stress = simulate_portfolio_late_risk(
        valid_active_loans,
        max_periods=3,
        compound=True,
        fallback_fixed_fee=30000,
        use_fallback_when_zero=True,
    )

    # Thống kê phạt kép 3 kỳ theo nền tảng (kịch bản áp phí cố định dự phòng 30.000 VNĐ)
    by_platform: dict[str, dict[str, float | int]] = defaultdict(
        lambda: {"count": 0, "cumulative_principal": 0.0, "cumulative_penalty": 0.0, "total_payable": 0.0}
    )
    for loan_sim in sim_compound_stress["loans"]:
        bucket = by_platform[loan_sim["platform"]]
        bucket["count"] += 1
        bucket["cumulative_principal"] = round(
            bucket["cumulative_principal"] + loan_sim["cumulative_principal"], 2
        )
        bucket["cumulative_penalty"] = round(
            bucket["cumulative_penalty"] + loan_sim["cumulative_penalty"], 2
        )
        bucket["total_payable"] = round(bucket["total_payable"] + loan_sim["total_payable"], 2)

    # Kịch bản đối chiếu nhanh 2 mốc chuẩn từ Phần 3
    benchmarks = {
        "P_1M_F_30k_compound": simulate_late_penalty(
            {"loan_id": "BM_1M", "monthly_payment": 1_000_000, "late_fee_rate": 0.05, "late_fee_fixed": 30_000},
            max_periods=3,
            compound=True,
        ),
        "P_500k_F_30k_compound": simulate_late_penalty(
            {"loan_id": "BM_500K", "monthly_payment": 500_000, "late_fee_rate": 0.05, "late_fee_fixed": 30_000},
            max_periods=3,
            compound=True,
        ),
    }

    payload = {
        "meta": {
            "project": "BNPL Risk Manager",
            "data_source": data_path.name,
            "total_records": len(records),
            "as_of_date": as_of.isoformat(),
        },
        "summary": {
            "baseline_distribution": dict(baseline_counter),
            "baseline_matches_expected": dict(baseline_counter) == EXPECTED_BASELINE_COUNTS,
            "date_aware_distribution": dict(date_aware_counter),
            "platform_counts": dict(platform_counter),
            "invalid_records": invalid_details,
        },
        "due_date_audit": {
            "flipped_to_overdue": due_date_flipped,
            "due_today": due_today_list,
        },
        "simulations": {
            "portfolio_compound_raw": {k: v for k, v in sim_compound_raw.items() if k != "loans"},
            "portfolio_simple_raw": {k: v for k, v in sim_simple_raw.items() if k != "loans"},
            "portfolio_compound_stress_30k": {k: v for k, v in sim_compound_stress.items() if k != "loans"},
            "platform_stress_30k_breakdown": dict(by_platform),
            "benchmarks": benchmarks,
        },
        "records": per_record_results,
    }

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    # In báo cáo nhanh ra terminal
    print(f"=== PHẦN 4: THỰC NGHIỆM TRÊN {len(records)} HỒ SƠ ({data_path.name}) ===")
    print("Phân bố nền tảng:", dict(platform_counter))
    print("Phân bố gốc (không xét due_date):", dict(baseline_counter))
    print("Khớp kỳ vọng 32/8/10/2:", payload["summary"]["baseline_matches_expected"])
    print(f"Phân bố có xét due_date ({as_of.isoformat()}):", dict(date_aware_counter))
    print(f"Hồ sơ chuyển quá hạn theo due_date ({len(due_date_flipped)}):", [x["id"] for x in due_date_flipped])
    print(f"Hồ sơ đến hạn đúng hôm nay ({len(due_today_list)}):", due_today_list)
    print("Hồ sơ lỗi dữ liệu:", invalid_details)
    print(
        f"Phạt kép 3 kỳ (giữ nguyên late_fee_fixed): "
        f"{sim_compound_raw['total_cumulative_penalty']:,.1f} VNĐ"
    )
    print(
        f"Phạt đơn 3 kỳ (giữ nguyên late_fee_fixed): "
        f"{sim_simple_raw['total_cumulative_penalty']:,.1f} VNĐ"
    )
    print(
        f"Phạt kép 3 kỳ (stress-test phí cố định dự phòng 30.000): "
        f"{sim_compound_stress['total_cumulative_penalty']:,.1f} VNĐ"
    )
    print(f"Đã xuất JSON API (Phần 5) tại: {output_path}")
    return payload


if __name__ == "__main__":
    data_file = resolve_data_path(sys.argv[1] if len(sys.argv) > 1 else None)
    as_of_arg = date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else date.today()
    out_file = ROOT_DIR / "output" / "risk_report_api.json"
    run_experiment(data_file, as_of_arg, out_file)
