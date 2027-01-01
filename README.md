<div align="center">

<img src="public/logo.png" alt="Logo BNPL Risk Manager" width="120">

# BNPL Risk Manager

**Biết mình đang nợ bao nhiêu trước khi mua thêm.**

### 🌐 [Xem demo trực tiếp →](https://bnpl-risk-manager.vercel.app/)

Hệ thống quản lý và cảnh báo rủi ro “Mua trước trả sau” (BNPL)<br>
Đồ án môn Cấu trúc dữ liệu & Giải thuật

![Python](https://img.shields.io/badge/Python-3.8+-3776AB?logo=python&logoColor=white)
![Flask](https://img.shields.io/badge/Flask-3.0.0-000000?logo=flask&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E?logo=javascript&logoColor=black)
![Chart.js](https://img.shields.io/badge/Chart.js-4.4.7-FF6384?logo=chartdotjs&logoColor=white)
![Vercel](https://img.shields.io/badge/Deploy-Vercel-000000?logo=vercel&logoColor=white)

[Tính năng](#-tính-năng) • [Thuật toán](#-cấu-trúc-dữ-liệu--giải-thuật) • [Cài đặt](#-cài-đặt--chạy) • [API](#-api) • [Nhóm](#-nhóm-thực-hiện)

</div>

> [!IMPORTANT]
> Dự án phục vụ **học tập**. Dữ liệu mẫu và công thức phí phạt chỉ để minh họa, không phải tư vấn tài chính và không phản ánh biểu phí thật của các nền tảng.

---

## 🎯 Bài toán

Một người có thể cùng lúc trả góp trên nhiều ví và sàn, nên khó biết tổng số tiền phải trả mỗi tháng. BNPL Risk Manager gom các khoản từ **SPayLater, Kredivo, MoMo, Fundiin** vào một chỗ, nhắc kỳ đến hạn và cảnh báo khi tiền trả góp chiếm quá nhiều thu nhập.

## ✨ Tính năng

| | Tính năng | Mô tả |
|---|---|---|
| 📊 | **Tổng quan** | Dư nợ, số khoản quá hạn, biểu đồ phân bổ theo nền tảng |
| 🗂️ | **Quản lý khoản nợ** | Thêm, sửa, xóa, tìm kiếm, lọc, sắp xếp, đánh dấu đã trả từng kỳ |
| ⏰ | **Nhắc nợ** | Ưu tiên khoản quá hạn và sắp đến hạn |
| 🚦 | **Phân tích rủi ro** | Đánh giá theo tỷ lệ trả nợ trên thu nhập (DTI) |
| 🧮 | **Mô phỏng phí phạt** | Phạt đơn hoặc lũy kế, API hỗ trợ 1–36 kỳ |
| 📤 | **Báo cáo** | Xuất CSV, JSON, in / xuất PDF |
| 🔌 | **Chế độ dự phòng** | Không kết nối được API thì tính ngay trên trình duyệt với `sample_data.json` |

## 🚦 Mức độ rủi ro

`DTI = tổng tiền trả góp mỗi tháng / thu nhập mỗi tháng`

Xét theo thứ tự ưu tiên từ trên xuống:

| Mức | Điều kiện |
|---|---|
| ⚪ **Dữ liệu không hợp lệ** | Thiếu hoặc sai dữ liệu, thu nhập ≤ 0 |
| 🔴 **Báo động đỏ** | Có khoản quá hạn, hoặc DTI > 50% |
| 🟠 **Cảnh báo** | 30% < DTI ≤ 50% |
| 🟢 **An toàn** | DTI ≤ 30% và không quá hạn |

Các khoản cùng `customer_id` được cộng gộp để tính DTI đa nền tảng.

## 🧠 Cấu trúc dữ liệu & Giải thuật

| Kỹ thuật | Ứng dụng | Độ phức tạp | File |
|---|---|---|---|
| **Min-Heap** (`heapq`) | Xếp thứ tự nhắc nợ | Dựng `O(n)`, thêm `O(log n)` | `api/debt_reminder.py` |
| **Lazy deletion** | Xóa khoản nợ khỏi hàng đợi | `O(1)` | `api/debt_reminder.py` |
| **Merge Sort** (ổn định, giảm dần) | Sắp theo tiền gốc, tỷ lệ phạt, phí phạt | `O(n log n)` | `api/analytics_sort.py` |
| **Hash Table** (`dict`) | Tổng hợp theo nền tảng, nhóm sản phẩm | `O(n)` trung bình | `api/analytics_sort.py` |
| **Rẽ nhánh theo ưu tiên** | Phân loại rủi ro | `O(n)` | `api/risk_simulator.py` |

Lớp `DebtReminder` dùng khóa heap `(nhóm quá hạn, ngày đến hạn, -số tiền, thứ tự thêm, id)`: khoản quá hạn lên trước; cùng ngày thì khoản lớn hơn được ưu tiên.

## 🧮 Công thức phí phạt

**Ước tính trễ 1 kỳ:**

```text
phí = late_fee_fixed + monthly_payment × late_fee_rate
```

**Mô phỏng nhiều kỳ** (`P` tiền trả mỗi kỳ, `r` tỷ lệ phạt, `F` phí cố định, `Bₖ` số phải trả sau kỳ `k`):

| Chế độ | Phí phạt kỳ `k` |
|---|---|
| Đơn | `(k × P) × r + F` |
| Lũy kế | `(Bₖ₋₁ + P) × r + F`, với `Bₖ = (Bₖ₋₁ + P) × (1 + r) + F` và `B₀ = 0` |

Ví dụ `P = 1.000.000đ`, `r = 5%`, `F = 0`, trễ 3 kỳ: phạt đơn tổng **300.000đ**, phạt lũy kế tổng **310.125đ**.

## 🏗️ Kiến trúc

```mermaid
flowchart LR
    U[Người dùng] --> FE[Giao diện<br>HTML / CSS / JS]
    FE <--> LS[(localStorage)]
    FE -->|/api/*| API[Flask API<br>index.py]
    API --> H[debt_reminder.py]
    API --> S[analytics_sort.py]
    API --> R[risk_simulator.py]
    API --> D[(sample_data.json)]
    FE -.->|dự phòng| D
```

```text
BNPL_Risk_Manager/
├── api/
│   ├── index.py              # Định tuyến Flask
│   ├── analytics_sort.py     # Dictionary + Merge Sort
│   ├── debt_reminder.py      # Min-Heap nhắc nợ
│   └── risk_simulator.py     # DTI và mô phỏng phạt
├── public/                   # Giao diện, logo, ảnh nhóm
├── tests/                    # Unit test
├── sample_data.json          # 52 bản ghi mẫu (50 hợp lệ, 2 lỗi)
├── requirements.txt
└── vercel.json
```

## 🚀 Cài đặt & chạy

```bash
git clone https://github.com/Adonis1898/BNPL_Risk_Manager.git
cd BNPL_Risk_Manager
```

**Cách 1: Đầy đủ giao diện và API** (cần Node.js và [Vercel CLI](https://vercel.com/docs/cli))

```bash
npm i -g vercel
vercel dev
```

**Cách 2: Chỉ giao diện** (chạy ở chế độ dự phòng)

```bash
python -m http.server 8000 --directory public
# mở http://localhost:8000
```

**Cách 3: Chỉ API**

```bash
pip install -r requirements.txt
flask --app api/index.py run
# thử: http://127.0.0.1:5000/api/health
```

**Triển khai:** import repo vào [Vercel](https://vercel.com/new); `vercel.json` đã cấu hình sẵn định tuyến.

## 🔌 API

| Phương thức | Đường dẫn | Chức năng |
|---|---|---|
| `GET` | `/api/health` | Kiểm tra trạng thái |
| `GET` | `/api/dashboard` | Tổng quan dữ liệu mẫu (`sort_by`, `include_invalid`, `use_due_date`, `as_of_date`) |
| `POST` | `/api/simulate` | Mô phỏng phạt và đánh giá rủi ro |
| `POST` | `/api/risk/portfolio` | Đánh giá một danh mục, hoặc nhiều khách hàng (`mode: "dataset"`) |
| `POST` | `/api/reminders` | Danh sách nhắc nợ theo ưu tiên |
| `POST` | `/api/mark-paid` | Đánh dấu đã trả một kỳ |
| `POST` | `/api/analyze` | Thứ tự heap, kết quả sắp xếp và thống kê |

```bash
curl -X POST http://127.0.0.1:5000/api/simulate \
  -H "Content-Type: application/json" \
  -d '{"monthly_payment": 1000000, "late_fee_rate": 0.05, "periods": 3, "monthly_income": 10000000}'
```

## 📦 Cấu trúc một khoản nợ

```json
{
  "id": "DEMO01",
  "item_name": "Tai nghe",
  "platform": "MoMo",
  "category": "Điện tử",
  "principal_amount": 2700000,
  "monthly_payment": 900000,
  "total_terms": 6,
  "remaining_terms": 3,
  "due_date": "2027-01-10",
  "late_fee_fixed": 0,
  "late_fee_rate": 0.05,
  "is_overdue": false,
  "monthly_income_vnd": 13000000,
  "overdue_periods": 0
}
```

## 🧪 Kiểm thử

```bash
python -m unittest discover -s tests
```

## 🔒 Dữ liệu người dùng

Dữ liệu thêm, sửa, xóa được lưu trong `localStorage` của trình duyệt. Xóa dữ liệu trình duyệt sẽ mất các thay đổi, hãy sao lưu file JSON thường xuyên.

## 👥 Nhóm thực hiện

<div align="center">

<table>
<tr>
<td align="center"><img src="public/team/anh-quan.jpg" width="90"><br><b>Nguyễn Đình Anh Quân</b><br><sub>Trưởng nhóm</sub></td>
<td align="center"><img src="public/team/thanh-dieu.jpg" width="90"><br><b>Trần Nguyễn Thanh Diệu</b><br><sub>Thành viên</sub></td>
<td align="center"><img src="public/team/ngoc-anh.jpg" width="90"><br><b>Nghiêm Huỳnh Ngọc Anh</b><br><sub>Thành viên</sub></td>
</tr>
<tr>
<td align="center"><img src="public/team/quang-minh.jpg" width="90"><br><b>Hồ Lê Quang Minh</b><br><sub>Thành viên</sub></td>
<td align="center"><img src="public/team/phuong-vy.jpg" width="90"><br><b>Nguyễn Hoàng Phương Vy</b><br><sub>Thành viên</sub></td>
<td align="center"><img src="public/team/minh-anh.jpg" width="90"><br><b>Nguyễn Minh Anh</b><br><sub>Thành viên</sub></td>
</tr>
</table>

</div>
