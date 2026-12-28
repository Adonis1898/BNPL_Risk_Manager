from __future__ import annotations

from datetime import date
import math
from pathlib import Path
import sys
import unittest

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from api.risk_simulator import (
    evaluate_risk_level,
    simulate_late_penalty,
    simulate_portfolio_late_risk,
)


class TestRiskSimulator(unittest.TestCase):
    def test_safe_and_ieee754_boundary_cn013(self) -> None:
        # 5.4 / 18.0 trong float IEEE 754 là 0.30000000000000004 nhưng Decimal cho đúng 0.30
        res = evaluate_risk_level(
            [{"loan_id": "CN013", "monthly_payment": 5.4, "remaining_terms": 3, "is_overdue": False}],
            monthly_income=18.0,
        )
        self.assertEqual(res["risk_level"], "An toàn")
        self.assertEqual(res["color"], "green")
        self.assertEqual(res["dti_percent"], 30.0)

    def test_warning_cn002(self) -> None:
        res = evaluate_risk_level(
            [{"loan_id": "CN002", "monthly_payment": 8_000_000, "remaining_terms": 3, "is_overdue": False}],
            monthly_income=21_000_000,
        )
        self.assertEqual(res["risk_level"], "Cảnh báo")
        self.assertEqual(res["color"], "orange")
        self.assertAlmostEqual(res["dti_percent"], 38.10, places=2)

    def test_red_high_dti_and_red_overdue(self) -> None:
        high_dti = evaluate_risk_level(
            [{"loan_id": "CN011", "monthly_payment": 10_400_000, "remaining_terms": 3, "is_overdue": False}],
            monthly_income=14_000_000,
        )
        self.assertEqual(high_dti["risk_level"], "Báo động đỏ")
        self.assertEqual(high_dti["color"], "red")

        overdue_low_dti = evaluate_risk_level(
            [{"loan_id": "CN006", "monthly_payment": 1_000_000, "remaining_terms": 3, "is_overdue": True}],
            monthly_income=20_000_000,
        )
        self.assertEqual(overdue_low_dti["risk_level"], "Báo động đỏ")
        self.assertTrue(overdue_low_dti["is_overdue"])

    def test_empty_and_paid_off_filter(self) -> None:
        empty = evaluate_risk_level([], monthly_income=10_000_000)
        self.assertEqual(empty["risk_level"], "An toàn")
        self.assertEqual(empty["dti_percent"], 0.0)

        paid = evaluate_risk_level(
            [{"loan_id": "PAID1", "monthly_payment": 9_000_000, "remaining_terms": 0, "is_overdue": True}],
            monthly_income=10_000_000,
        )
        self.assertEqual(paid["risk_level"], "An toàn")
        self.assertEqual(paid["active_loan_count"], 0)
        self.assertEqual(paid["paid_off_loan_count"], 1)

    def test_invalid_cn051_and_cn052(self) -> None:
        cn051 = evaluate_risk_level(
            [{"loan_id": "CN051", "monthly_payment": 1_000_000, "remaining_terms": 3}],
            monthly_income=-5_000_000,
        )
        self.assertEqual(cn051["color"], "gray")
        self.assertEqual(len(cn051["errors"]), 1)

        cn052 = evaluate_risk_level(
            [
                {
                    "loan_id": "CN052",
                    "principal": -4_500_000,
                    "monthly_payment": -1_500_000,
                    "overdue_periods": -1,
                    "remaining_terms": 3,
                }
            ],
            monthly_income=0,
        )
        self.assertEqual(cn052["color"], "gray")
        self.assertEqual(len(cn052["errors"]), 4)

    def test_guardrails_nan_inf_bool_negative_terms(self) -> None:
        for bad_income in (math.nan, math.inf, -math.inf, True, False):
            res = evaluate_risk_level([{"loan_id": "X", "monthly_payment": 1_000_000}], bad_income)
            self.assertEqual(res["color"], "gray")

        neg_terms = evaluate_risk_level(
            [{"loan_id": "X", "monthly_payment": 1_000_000, "remaining_terms": -2}],
            monthly_income=10_000_000,
        )
        self.assertEqual(neg_terms["color"], "gray")

    def test_late_penalty_benchmarks(self) -> None:
        loan_1m = {"loan_id": "L1", "monthly_payment": 1_000_000, "late_fee_rate": 0.05, "late_fee_fixed": 30_000}
        c1 = simulate_late_penalty(loan_1m, max_periods=3, compound=True)
        s1 = simulate_late_penalty(loan_1m, max_periods=3, compound=False)
        self.assertEqual(c1["cumulative_principal"], 3_000_000.0)
        self.assertEqual(c1["cumulative_penalty"], 404_700.0)
        self.assertEqual(c1["total_payable"], 3_404_700.0)
        self.assertEqual(s1["cumulative_penalty"], 390_000.0)

        loan_500k = {"loan_id": "L2", "monthly_payment": 500_000, "late_fee_rate": 0.05, "late_fee_fixed": 30_000}
        c2 = simulate_late_penalty(loan_500k, max_periods=3, compound=True)
        s2 = simulate_late_penalty(loan_500k, max_periods=3, compound=False)
        self.assertEqual(c2["cumulative_penalty"], 249_637.5)
        self.assertEqual(c2["total_payable"], 1_749_637.5)
        self.assertEqual(s2["cumulative_penalty"], 240_000.0)

        portfolio_cn002 = simulate_portfolio_late_risk(
            [
                {"loan_id": "SP", "platform": "SPayLater", "monthly_payment": 3_400_000, "late_fee_rate": 0.05, "fixed_fee": 0},
                {"loan_id": "MM", "platform": "MoMo", "monthly_payment": 4_600_000, "late_fee_rate": 0.05, "fixed_fee": 0},
            ],
            max_periods=3,
            compound=True,
        )
        self.assertEqual(portfolio_cn002["total_cumulative_principal"], 24_000_000.0)
        self.assertEqual(portfolio_cn002["total_cumulative_penalty"], 2_481_000.0)
        self.assertEqual(portfolio_cn002["total_payable"], 26_481_000.0)

    def test_edge_case_string_bool_overdue(self) -> None:
        safe = evaluate_risk_level(
            [{"loan_id": "S1", "monthly_payment": 1_000_000, "is_overdue": "false"}],
            monthly_income=10_000_000,
        )
        self.assertEqual(safe["risk_level"], "An toàn")
        self.assertFalse(safe["is_overdue"])

        bad = evaluate_risk_level(
            [{"loan_id": "S2", "monthly_payment": 1_000_000, "is_overdue": "maybe"}],
            monthly_income=10_000_000,
        )
        self.assertEqual(bad["color"], "gray")

    def test_edge_case_fallback_fixed_fee_when_zero(self) -> None:
        loan_zero_fee = {"loan_id": "F0", "monthly_payment": 1_000_000, "late_fee_rate": 0.05, "late_fee_fixed": 0}
        default_sim = simulate_late_penalty(loan_zero_fee, max_periods=3, compound=True, fallback_fixed_fee=30_000)
        self.assertEqual(default_sim["fixed_fee_applied"], 0.0)

        override_sim = simulate_late_penalty(
            loan_zero_fee,
            max_periods=3,
            compound=True,
            fallback_fixed_fee=30_000,
            use_fallback_when_zero=True,
        )
        self.assertEqual(override_sim["fixed_fee_applied"], 30_000.0)
        self.assertEqual(override_sim["cumulative_penalty"], 404_700.0)

    def test_edge_case_due_date_check(self) -> None:
        loan_past = {
            "loan_id": "CN035",
            "monthly_payment": 1_000_000,
            "is_overdue": False,
            "due_date": "2026-12-27",
            "remaining_terms": 3,
        }
        without_date = evaluate_risk_level([loan_past], monthly_income=10_000_000, as_of_date=None)
        with_date = evaluate_risk_level([loan_past], monthly_income=10_000_000, as_of_date=date(2026, 12, 29))
        self.assertEqual(without_date["risk_level"], "An toàn")
        self.assertEqual(with_date["risk_level"], "Báo động đỏ")

        loan_today = {
            "loan_id": "CN012",
            "monthly_payment": 1_000_000,
            "is_overdue": False,
            "due_date": "2026-12-29",
            "remaining_terms": 3,
        }
        today_res = evaluate_risk_level([loan_today], monthly_income=10_000_000, as_of_date="2026-12-29")
        self.assertFalse(today_res["is_overdue"])
        self.assertEqual(today_res["due_today_loans"], ["CN012"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
