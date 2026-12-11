# 🐳 Hướng Dẫn Chạy AloT Backend Bằng Docker

Tài liệu hướng dẫn triển khai hệ thống **AloT Backend (API Server + MQTT Broker TCP/WS)** và **MongoDB** bằng Docker và Docker Compose.

---

## 📌 Các Cổng (Ports) Được Mở Trong Container

| Cổng (Port) | Giao thức | Mục đích |
| :--- | :--- | :--- |
| **`3000`** | HTTP / WebSocket | REST API Server (`/api`) & MQTT WebSockets (`/mqtt`) |
| **`1883`** | TCP | MQTT Broker TCP nội bộ (Dành cho ESP32, ESP8266) |
| **`8083`** | WebSocket | MQTT Broker WebSocket độc lập |
| **`27017`** | TCP | Cơ sở dữ liệu MongoDB |

---

## 🚀 Cách 1: Chạy Bằng Docker Compose (Khuyên Dùng - Tự Động 100%)

Cách này sẽ tự động khởi tạo **cả MongoDB và Backend** trong cùng mạng nội bộ.

### 1. Khởi động toàn bộ dịch vụ (chạy ngầm)
Mở terminal tại thư mục gốc của dự án (`aiot`):
```bash
docker compose up -d
```

### 2. Xem logs hoạt động thời gian thực
```bash
docker compose logs -f backend
```

### 3. Dừng hệ thống
```bash
docker compose down
```

### 4. Build lại image khi có thay đổi code
```bash
docker compose up -d --build
```

---

## 🛠️ Cách 2: Build & Chạy Container Backend Độc Lập

Nếu bạn đã có sẵn MongoDB chạy ở ngoài máy host hoặc trên Cloud (MongoDB Atlas):

### 1. Build Docker Image
```bash
docker build -t alot-backend:latest ./backend
```

### 2. Chạy Container Backend
```bash
docker run -d \
  --name alot-backend \
  -p 3000:3000 \
  -p 1883:1883 \
  -p 8083:8083 \
  --env-file ./backend/.env \
  --restart unless-stopped \
  alot-backend:latest
```

*(Lưu ý: Nếu kết nối tới MongoDB đang chạy trên máy tính Windows host, hãy đổi `MONGODB_URI` trong file `.env` thành `mongodb://host.docker.internal:27017/alot_db`).*

---

## 🔍 Kiểm Tra Trạng Thái Container

```bash
# Xem danh sách container đang chạy
docker ps

# Kiểm tra log container backend
docker logs -f alot-backend
```
