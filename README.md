# BNPL Risk Manager

Hệ thống quản lý và cảnh báo rủi ro "Mua trước trả sau" (BNPL). Đây là **đồ án phục vụ học tập**: dữ liệu mẫu và công thức phí phạt chỉ để minh họa, không dùng làm tư vấn tài chính.

## Chức năng

- Thêm, sửa, xóa khoản trả góp trên SPayLater, Kredivo, MoMo, Fundiin; đánh dấu đã trả từng kỳ.
- Tổng hợp dư nợ theo nền tảng và nhóm mua sắm.
- Nhắc các kỳ thanh toán gần hạn và quá hạn.
- Sắp xếp theo tiền gốc, phí phạt, ngày đến hạn.
- Đánh giá rủi ro theo tỷ lệ nợ trên thu nhập.
- Mô phỏng phí phạt khi trễ 1–3 kỳ.
- Biểu đồ, xuất báo cáo CSV/JSON.

## Mức độ an toàn tài chính

| Mức | Điều kiện |
|---|---|
| An toàn | Tổng trả góp ≤ 30% thu nhập và không quá hạn |
| Cảnh báo bẫy tiêu dùng | Trên 30% đến 50% |
| Báo động đỏ | Trên 50% hoặc có khoản quá hạn |

## Cấu trúc dữ liệu và thuật toán

| Kỹ thuật | Dùng để | File |
|---|---|---|
| List, Dictionary | Lưu khoản nợ, tổng hợp dư nợ | `api/analytics_sort.py` |
| Heap (Priority Queue) | Xếp kỳ thanh toán gần nhất lên đầu | `api/debt_reminder.py` |
| Merge Sort | Sắp xếp theo tiền gốc, phí phạt | `api/analytics_sort.py` |
| Cấu trúc điều kiện | Phân loại rủi ro, mô phỏng phạt | `api/risk_simulator.py` |

## Công nghệ

HTML, CSS, JavaScript, Chart.js, Lucide (giao diện); Python, Flask (API); Vercel (triển khai).

Dữ liệu người dùng nhập được lưu trong trình duyệt (localStorage), không lưu trên máy chủ.

## Cấu trúc thư mục

```
api/       API Flask và các thuật toán
public/    Giao diện web
tests/     Unit test
```

## Chạy kiểm thử

```
pip install -r requirements.txt
python -m unittest discover -s tests
```
