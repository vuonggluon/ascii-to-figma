# 📐 ASCII to Figma: Decoupled UI Kit Assembly Engine

> **Giải pháp kiến trúc tránh lỗi sụp đổ bố cục (AutoLayout Collapse)** bằng cách tách lớp: Kết hợp **khung màn hình AutoLayout 2-pass an toàn** hoặc **tọa độ tuyệt đối** với việc **kế thừa toàn bộ AutoLayout chuẩn mực có sẵn bên trong Master Component của UI Kit**.

---

## 🌟 1. Vấn đề & Triết lý Thiết kế (Design Philosophy)

### Nỗi đau lớn nhất khi dùng AI sinh giao diện Figma:
Khi yêu cầu AI (LLM / Agent) sinh toàn bộ màn hình bằng AutoLayout thô từ đầu, mô hình luôn gặp lỗi:
1. **Lỗi lặp vòng tròn HUG & FILL:** Frame cha để `HUG` nhưng Frame con để `FILL`, khiến Figma Layout Engine ép kích thước về `0px` (sụp đổ toàn bộ giao diện).
2. **DOM rác khổng lồ:** Agent sinh hàng chục "khung đệm rỗng" (Spacer Frames) để giữ khoảng cách, làm hỏng Design System.
3. **Tốn token & thời gian:** Mỗi màn hình tốn >4,000 tokens và 25-35 giây để sinh hàng trăm dòng lệnh tạo hình chữ nhật, border, fill màu rất thô.

### Triết lý "Tách Lớp Bố Cục" (Decoupled Architecture):
* **Mode A (v2.0 - Responsive 2-Pass Bottom-Up AutoLayout):** Dùng schema phân cấp (`layout: { type: "SCREEN", children: [...] }`). Engine tạo cây DOM ngược từ con lên cha (Bottom-Up) với sizing an toàn (`HUG` / `FIXED`), neo màn hình ở kích thước cố định (ví dụ `1440px`), sau đó mới kích hoạt Pass 2 gán `FILL` từ trên xuống (cha trước, con sau). Các xung đột HUG/FILL do chính JSON khai báo được **validator và plugin cảnh báo** thay vì âm thầm làm sụp layout.
* **Mode B (v1.0 - Flat Absolute Coordinates):** Màn hình gốc có `layoutMode: "NONE"` với danh sách phẳng `instances: [{ x, y, width, height }]` dùng để dựng nhanh theo pixel cố định từ lưới ASCII.
* **Tầng Thành Phần (Component Level):** Sử dụng các Master Component từ **UI Kit / UI Library đã được index**. Các component này đã được Designer thiết kế sẵn AutoLayout nội tại, typography, states, và variants chuẩn mực.
* **Quy trình Human-in-the-Loop:** Thảo luận bằng **ASCII Wireframe** cực nhanh trong chat, sau đó Agent xuất ra **Declarative JSON** gọn nhẹ để lắp ráp lên Canvas qua Live Bridge. Plugin trả lại `screenId` + danh sách cảnh báo để Agent tự sửa JSON.

---

## 📁 2. Cấu trúc Thư mục Dự án

```
ascii-to-figma/
├── figma-plugin/                      # Plugin Figma chính thức
│   ├── manifest.json                  # Manifest (documentAccess: dynamic-page, chỉ cho phép localhost:4848)
│   ├── code.js                        # Controller trong Plugin Sandbox (Scan, AutoLayout Engine, Color linking)
│   └── ui.html                        # Cửa sổ nhỏ chỉ đọc: trạng thái Live Bridge, tên file, vài thông báo gần nhất và cảnh báo từ agent (mọi thao tác chạy từ CLI)
├── packages/
│   ├── core/                          # Thư viện lõi (Node >= 18, không dependency)
│   │   ├── ascii-parser.js            # Đọc tag [Component#key: Prop: Value], text và khung lồng nhau từ ASCII
│   │   ├── ascii-renderer.js          # Vẽ ngược layout JSON thành ASCII (Figma → JSON → ASCII)
│   │   ├── keys.js                    # Quy tắc key của node (dùng chung với plugin) để cập nhật theo phần thay đổi
│   │   ├── component-matcher.js       # Ánh xạ tag vào UI Kit Registry (exact → synonym → khớp theo từ)
│   │   ├── generator.js               # Sinh Layout JSON v2.0 / v1.0 & script Figma Remote MCP
│   │   ├── validator.js               # Kiểm tra Layout JSON (lỗi chặn render, cảnh báo HUG/FILL...)
│   │   ├── registry-tools.js          # Rút gọn registry cho context Agent (bỏ icon/logo/private)
│   │   ├── bridge-server.js           # Live Bridge Server (SSE + REST, localhost:4848, có token)
│   │   ├── bridge-client.js           # Client đẩy layout & chờ kết quả render
│   │   ├── commands.js                # Lệnh cho Agent: push ASCII/JSON + overrides, update theo key, pull, search
│   │   ├── index.js                   # Public APIs
│   │   └── tests/                     # node:test — core, bridge và plugin chạy trên Figma API mock
│   └── cli/
│       └── bin/cli.js                 # `push | update | pull | screens | search | compile | preview | validate | spec`
├── examples/
│   ├── sample-ui-kit-registry.json    # File index mẫu các component UI Kit
│   ├── dashboard.ascii                # Wireframe mẫu Dashboard SaaS
│   ├── mobile-login.ascii             # Wireframe mẫu Màn hình Đăng nhập Mobile
│   └── layouts/                       # Layout mẫu: finance-dashboard.v2.json (AutoLayout), .v1.json (tuyệt đối)
├── docs/
│   ├── agent-reference.md             # Tài liệu cú pháp cho Agent, tải theo mục bằng `cli.js spec <mục>`
│   └── screenshots/                   # Ảnh chụp kết quả dựng trên Figma
├── package.json                       # Cấu hình dự án Node.js (ES Modules, Zero Dependencies)
├── AGENTS.md                          # Hướng dẫn Agent (ngắn, luôn nạp) — chi tiết nằm trong docs/agent-reference.md
├── GEMINI.md                          # Import AGENTS.md cho Gemini CLI
└── README.md                          # Tài liệu hướng dẫn toàn diện
```

> `ui-kit-registry.json`, `inspection-report.json` và `.bridge-token` là dữ liệu sinh ra theo từng máy/file Figma nên không commit (đã có trong `.gitignore`).

---

## ⚡ 3. Real-time Live Bridge (SSE Port 4848)

Hệ thống tích hợp **Live Bridge Server** giúp kết nối 2 chiều giữa Coding Agent (hoặc CLI) và Figma Plugin đang chạy trên Desktop qua giao thức Server-Sent Events (SSE):

```mermaid
flowchart LR
    A[AI Agent / CLI] -->|POST /render| B(Bridge Server :4848)
    B -->|SSE Stream| C[Figma Plugin]
    C -->|Render Canvas| D[(Figma Canvas)]
    C -->|POST /status| B
```

### Khởi động Bridge Server:
```bash
npm run bridge
# Live Bridge chạy tại http://localhost:4848, token lưu ở .bridge-token
```

### Đẩy lên Figma Canvas:
```bash
node packages/cli/bin/cli.js push examples/dashboard.ascii          # ASCII: tự biên dịch với ./ui-kit-registry.json
node packages/cli/bin/cli.js push examples/layouts/finance-dashboard.v2.json
npm run push -- screen.ascii                                        # tương đương
```
Lệnh `push` validate, gửi kèm token, rồi **chờ Figma dựng xong** và in ra key màn hình, số node tạo/cập nhật/xoá, số placeholder và cảnh báo (`--json` để in một dòng JSON). Nếu plugin chưa mở, layout được đưa vào hàng đợi và tự dựng khi plugin kết nối. `--no-wait` để không chờ, `--timeout <giây>` để đổi thời gian chờ.

### Bảo mật
Bridge có thể ghi đè frame trên canvas nên được khoá lại:
* Chỉ lắng nghe loopback `127.0.0.1` và `::1` (máy khác trong LAN không gọi được).
* Request từ trình duyệt chỉ được chấp nhận từ iframe của plugin (Origin `null`) hoặc figma.com — trang web khác nhận `403` (bridge log origin bị chặn; thêm origin hợp lệ qua `BRIDGE_ALLOWED_ORIGINS`).
* Endpoint cho Agent (`POST /render`, `POST /scan`, `GET /registry`, `GET /status`, `GET /result/:id`) cần header `Authorization: Bearer <token>` (token trong `.bridge-token` hoặc biến môi trường `BRIDGE_TOKEN`).
* Body bị giới hạn kích thước; layout không hợp lệ bị từ chối (`400` kèm danh sách lỗi) trước khi tới Figma.

| Endpoint | Ai gọi | Mô tả |
| :--- | :--- | :--- |
| `GET /events` | Plugin | SSE stream nhận layout / lệnh scan |
| `POST /status` | Plugin | Báo kết quả dựng (kèm `requestId`, `screenId`, `warnings`) |
| `POST /registry` | Plugin | Lưu `ui-kit-registry.json` sau khi quét |
| `POST /render` | Agent (token) | Gửi layout, trả về `requestId` |
| `GET /result/:id?wait=30` | Agent (token) | Chờ & lấy kết quả dựng của một layout |
| `POST /scan` | Agent (token) | Yêu cầu plugin quét UI Kit, trả về `requestId` (`409` khi chưa có plugin kết nối); kết quả ở `GET /result/:id` |
| `GET /registry`, `GET /status` | Agent (token) | Đọc registry / trạng thái bridge |
| `GET /health` | Bất kỳ | Kiểm tra bridge đang chạy |

---

## 🚀 4. Hướng dẫn Cài đặt & Sử dụng Figma Plugin

### Bước 1: Nạp Plugin vào Figma Desktop
1. Mở ứng dụng **Figma Desktop**.
2. Chọn menu: **Plugins** $\to$ **Development** $\to$ **Import plugin from manifest...**
3. Trỏ tới tệp `manifest.json` trong thư mục `figma-plugin/`.
4. Plugin **ASCII to Figma - UI Kit Assembler** sẽ xuất hiện trong danh sách plugin phát triển của bạn.

> Đã import plugin từ trước? Hãy import lại `manifest.json` (hoặc chạy lại plugin) để Figma nhận quyền mạng mới (`localhost:4848`) và chế độ `documentAccess: dynamic-page`.

### Bước 2: Quét & Xuất UI Kit Registry (Tab 1: Scan UI Kit)
1. Mở file Figma chứa UI Kit / Design System của bạn.
2. Chạy Plugin $\to$ Chọn phạm vi: *Trang hiện tại (Current Page)* hoặc *Tất cả các trang*.
3. Bấm **🔍 Quét & Cập Nhật Registry** — hoặc để Agent chạy `a2f scan` (quét file đang mở trong plugin và chờ tới khi registry được lưu).
4. Plugin tự động đồng bộ `ui-kit-registry.json` qua Live Bridge (banner báo đã lưu hay chưa), hoặc bấm **📋 Copy Rút Gọn** (danh sách component đã bỏ icon/logo/private — gọn để dán cho Agent) / **💾 Tải JSON**.
5. Component private (tên bắt đầu bằng `_` hoặc `.`) không được đưa vào registry; component trùng tên được ghi trong `duplicates` để Agent dùng `nodeId`.

### Bước 3: Lắp ráp Giao diện lên Canvas (Tab 2: Live Bridge / Assemble)
1. Plugin sẽ tự động lắng nghe Live Bridge khi mở.
2. Bạn cũng có thể dán thủ công chuỗi **Declarative Layout JSON** (Schema v2.0 hoặc v1.0) vào khung nhập liệu.
3. Bấm **⚡ Lắp Ráp Lên Canvas**.
4. Giao diện được dựng tự động, gắn đúng Master Component (tìm theo tên trên **mọi page** của file), bind màu vào Variables / Paint Styles khi khớp gần như tuyệt đối (không bao giờ sửa màu bên trong component instance) và co giãn theo AutoLayout.
5. Nếu có vấn đề (component không tìm thấy, property sai, variant không tồn tại, thiếu font, xung đột HUG/FILL...), plugin hiện danh sách **⚠️ cảnh báo** ngay dưới banner và gửi kèm về Live Bridge.

**Cập nhật màn hình đã có:** xem mục 5 bên dưới — mỗi màn hình có `screen.key`, đẩy lại cùng key thì plugin chỉ cập nhật phần thay đổi.

---

## 🔁 5. Chỉnh sửa lặp lại: key, cập nhật theo phần thay đổi, đọc ngược

Mỗi node do công cụ tạo mang một **key** (lưu trong pluginData của Figma):

* **`screen.key`** định danh màn hình (vd `"order-management"`). Chưa có thì plugin tự tạo từ tên màn hình và trả về sau khi dựng.
* **Key của node** duy nhất giữa các node cùng cấp: ghi tường minh (`"key": "o1001"` trong JSON, `[Card#o1001: ...]` hoặc `+-- Tiêu đề #pending ---+` trong ASCII) hoặc được suy ra từ loại + tên + thứ tự.

Đẩy lại layout có cùng `screen.key`, plugin **so khớp theo key** thay vì dựng lại cả màn hình:

| Trường hợp | Kết quả trên Figma |
| :--- | :--- |
| Node có trong JSON và đã tồn tại | Cập nhật tại chỗ — giữ id, comment, prototype link, override tay không nằm trong JSON |
| Node mới trong JSON | Tạo mới, chèn đúng vị trí |
| Node do công cụ tạo nhưng không còn trong JSON | Xoá (hoặc giữ lại nếu `"mode": "patch"`) |
| Đổi `componentName` cho cùng key | `swapComponent` — vẫn là node cũ |
| Property bị bỏ khỏi JSON | Trả về giá trị mặc định của component |
| Layer designer tự thêm vào màn hình | Luôn giữ nguyên (có cảnh báo) |

Frame **vẽ tay** không bao giờ bị lấy theo tên; chỉ bị thay khi chỉ rõ `screen.targetNodeId` hoặc `screen.target: "selection"` (lần đầu thay toàn bộ nội dung trong frame tạm rồi mới đổi, từ lần sau cập nhật theo key).

**Đọc ngược màn hình để sửa tiếp** (kể cả những gì designer đã chỉnh trên Figma):

```bash
a2f pull order-management --keys -o screen.ascii      # ASCII kèm mọi key (a2f = node packages/cli/bin/cli.js)
a2f update order-management o1001 Title="Đơn 1001 (gấp)"   # sửa nhỏ: chỉ node đó
# sửa cấu trúc: chỉnh screen.ascii rồi đẩy lại
a2f push screen.ascii                                 # → "OK order-management — tạo 1 · cập nhật 12 · xoá 0"

a2f pull order-management --format json -o screen.json  # bản JSON đầy đủ (kích thước, màu...)
a2f screens                                           # liệt kê màn hình + key; `screens delete <key>` để xoá
a2f preview layout.json                               # vẽ JSON thành ASCII, không cần Figma
```

`update` áp thay đổi lên **trạng thái hiện tại** của node trên Figma, nên những gì designer chỉnh ở các property khác vẫn được giữ.

ASCII giữ được cấu trúc (khung, hàng, thứ tự), tên component, property dạng chuỗi/số/boolean và key tường minh; kích thước, màu, khoảng cách và property dạng mảng/object chỉ nằm trong JSON (`pull`/`preview` liệt kê những gì bản ASCII bỏ qua). ASCII → JSON → ASCII cho ra đúng bản vẽ cũ, nên có thể sửa ASCII nhiều vòng mà không bị trôi.

---

## 💻 6. Hướng dẫn Sử dụng CLI

`a2f` dưới đây là viết tắt của `node packages/cli/bin/cli.js`. Thêm `--json` vào lệnh bất kỳ để nhận một dòng JSON (mã thoát 1 khi `ok` là false) — dạng Agent đọc tốn ít token nhất.

```bash
npm test                                   # toàn bộ test (Node.js >= 18, không dependency)
npm run demo                               # biên dịch wireframe mẫu với UI Kit mẫu

# Làm việc với Figma (cần `npm run bridge` + plugin đang mở)
a2f scan                                                      # quét UI Kit của file đang mở → ./ui-kit-registry.json (làm đầu tiên)
a2f push screen.ascii --overrides '{"o1001":{"sizing":{"horizontal":"FILL"}},"@screen":{"width":1280}}'
a2f update orders save Label="Lưu nháp"                       # sửa 1 node theo key, không gửi lại màn hình
a2f update orders --set '[{"key":"t.0","text":"Tiêu đề mới"},{"key":"pending","gap":24}]'
a2f pull orders --keys                                        # ASCII kèm mọi key (để biết key mà update)
a2f pull orders --format json -o orders.json                  # JSON đầy đủ
a2f screens                                                   # liệt kê màn hình; `screens delete <key>` để xoá

# Offline
a2f search button --limit 5                                   # tìm component thay vì đọc cả registry
a2f compile examples/dashboard.ascii -r examples/sample-ui-kit-registry.json -o layout.json
a2f compile examples/dashboard.ascii --schema v1              # tọa độ tuyệt đối
a2f compile examples/dashboard.ascii --mcp                    # script cho Figma Remote MCP (use_figma)
a2f preview examples/layouts/finance-dashboard.v2.json --keys # JSON → ASCII
a2f validate examples/layouts/finance-dashboard.v2.json
a2f registry compact ui-kit-registry.json -o ui-kit-compact.md
a2f spec ascii                                                # tài liệu cú pháp cho Agent (ascii|json|sizing|edit|commands)
```

`search`, `compile` và `push` file ASCII cần `./ui-kit-registry.json` (hoặc `-r <file>`): chưa có thì CLI báo lỗi và nhắc chạy `a2f scan`, thay vì dựng toàn placeholder. Overrides nhắm node theo key, theo đường dẫn key (`pending/o1001`) hoặc `@screen`; `null` xoá một trường.

### Token cho Agent
Mỗi lượt Agent chỉ gửi và nhận phần cần thiết. Số đo chạy thật qua CLI với màn hình finance dashboard (35 node), dùng tokenizer o200k làm thước đo gần đúng:

| Việc | Cách cũ | Cách mới |
| :--- | ---: | ---: |
| Viết màn hình mới | ~3.700 (JSON thụt lề) | ~1.300 (chính bản ASCII đã vẽ) |
| Sửa 1 label | ~5.600 (đọc lại JSON) + ~50 | ~55 (`update`: lệnh + kết quả) |
| Kết quả mỗi lần push | ~330 | ~25 khi không có cảnh báo (`--json`), ~20 mỗi cảnh báo |
| Đọc lại màn hình để sửa | ~6.000 (JSON + Read) | ~1.600 (`pull --keys --json`) |
| Tìm component | ~8.100 (registry rút gọn) | ~390 (`search`, 5 kết quả) |
| Hướng dẫn luôn nạp | ~2.700 (`AGENTS.md`) | ~380 (+ ~420 cho `spec ascii` khi vẽ) |

Màn hình cần chỉnh rất nhiều kích thước/màu (vd finance dashboard với mọi `sizing` được ghi rõ) thì overrides có thể tốn ~1.800 token; khi đó đẩy thẳng layout JSON thu gọn (~2.200) rẻ hơn ASCII + overrides.

## 🤖 7. Quy trình Phối hợp Chuẩn với AI Agent

Coding Agent (Claude Code, Codex, Gemini CLI, Cursor...) đọc `AGENTS.md` (ngắn, ~380 token) và chỉ tải thêm từng mục cú pháp bằng `a2f spec <mục>` khi cần. Agent tìm component bằng `a2f search` thay vì nạp cả `ui-kit-registry.json` (với một Design System lớn, file đầy đủ có thể lên tới hàng trăm nghìn token). Tài liệu cho Agent viết bằng tiếng Anh vì tiếng Việt có dấu tốn nhiều token hơn. Quy trình:

### Bước 1: Thảo luận Bố cục bằng ASCII Wireframe
> **User Prompt:**  
> *"Dựa vào các component trong `ui-kit-registry.json`, hãy phác thảo wireframe dạng ASCII cho màn hình Quản lý Đơn hàng (Order Management)."*

Agent trả về wireframe ASCII trong chat để bạn quan sát và chỉnh sửa nhanh (khung `+-- Tên #key --+` thành container, khung ngoài cùng đặt tên/key cho màn hình):
```text
+---------------------------------------------------------------------------------+
|  [Navbar: BrandName: ShopAdmin | UserEmail: admin@shop.com]                     |
+---------------------------------------------------------------------------------+
|                                                                                 |
|  [StatCard: Title: Tổng đơn hàng | Value: 1,420 | Subtitle: Hôm nay]            |
|  [StatCard: Title: Doanh thu | Value: 85.4M VNĐ | Subtitle: +8% so với hôm qua] |
|                                                                                 |
|  [SearchBar: Placeholder: Tìm mã đơn hàng, tên khách...] [Button: Label: Lọc]   |
|                                                                                 |
|  [DataTable: TableTitle: Danh sách đơn hàng chờ xử lý]                          |
+---------------------------------------------------------------------------------+
```

### Bước 2: Chốt bố cục — không cần sinh JSON
> **User Prompt:**  
> *"Bố cục chuẩn rồi! Dựng lên Figma đi."*

Agent lưu chính bản ASCII vừa duyệt thành file và đẩy thẳng (bước 3) — ASCII đã đủ cấu trúc, tên component và property. Chỉ khi màn hình cần chỉnh rất nhiều kích thước/màu, Agent mới viết layout JSON (Schema v2.0, gửi dạng thu gọn), ví dụ:
```json
{
  "version": "2.0",
  "engine": "bottom-up-autolayout",
  "screen": {
    "name": "Order Management",
    "width": 1440,
    "height": 960,
    "bg": "#F8FAFC",
    "layoutMode": "HORIZONTAL"
  },
  "layout": {
    "type": "SCREEN",
    "direction": "HORIZONTAL",
    "children": [
      {
        "componentName": "Sidebar",
        "sizing": { "horizontal": "FIXED", "width": 240, "vertical": "FILL" }
      },
      {
        "type": "CONTAINER",
        "name": "Main Content",
        "direction": "VERTICAL",
        "gap": 20,
        "padding": [24, 32, 32, 32],
        "sizing": { "horizontal": "FILL", "vertical": "FILL" },
        "children": [
          {
            "type": "ROW",
            "name": "StatCards Grid",
            "gap": 16,
            "sizing": { "horizontal": "FILL", "vertical": "HUG" },
            "children": [
              {
                "componentName": "StatCard",
                "sizing": { "horizontal": "FILL", "vertical": "HUG" },
                "properties": { "Title": "Tổng đơn hàng", "Value": "1,420" }
              }
            ]
          }
        ]
      }
    ]
  }
}
```

### Bước 3: Đẩy lên Figma & sửa theo phản hồi
Agent lưu chính bản ASCII đã duyệt thành file rồi chạy `a2f push <file>.ascii --json` (thêm `--overrides` cho kích thước/màu mà ASCII không diễn tả được). Nó đọc key màn hình, phần thay đổi và cảnh báo, rồi sửa nhỏ bằng `a2f update <screen> <key> ...` hoặc sửa file ASCII và push lại — plugin chỉ cập nhật phần khác biệt. Khi designer đã chỉnh trên Figma, Agent `pull <screen> --keys` về trước rồi mới sửa. Không cần tự viết JSON cho những việc này.

---

## 📊 8. Bảng So sánh Hiệu Quả (ước tính nội bộ, chưa có benchmark)

| Tiêu chuẩn Kỹ thuật | Cách Làm Cũ (Agent sinh AutoLayout thô) | Workflow Mới Với ASCII-to-Figma |
| :--- | :--- | :--- |
| **Sụp đổ Bố cục (Layout Collapse)** | Thường gặp (Xung đột HUG & FILL) | Hiếm (2-Pass Bottom-Up; xung đột còn lại được cảnh báo) |
| **Độ thẩm mỹ & Design System** | Thô, không đồng nhất, font nhảy lung tung | Theo Master Component (phần không có trong UI Kit dùng placeholder) |
| **Lượng Token tiêu thụ** | ~4,100 tokens / màn hình | **~600 – 900 tokens** (Tiết kiệm > 75%) |
| **Thời gian phản hồi** | 20 – 35 giây | **2 – 4 giây** |
| **Bàn giao Designer** | Designer phải đập đi vẽ lại từ đầu | Designer tái sử dụng trực tiếp instances |

---

## 📄 License

MIT © [Nhân Vượng](https://github.com/vuonggluon)
