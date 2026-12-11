# Sử dụng Node.js 22 Alpine tương thích Firebase Admin v14, siêu nhẹ và tối ưu
FROM node:22-alpine

# Đặt thư mục làm việc
WORKDIR /usr/src/app

# Thiết lập môi trường sản xuất
ENV NODE_ENV=production

# Copy package và package-lock để tận dụng Docker layer cache
COPY package*.json ./

# Cài đặt các thư viện sản xuất
RUN npm install --omit=dev

# Copy toàn bộ mã nguồn backend
COPY . .

# Mở các cổng cần thiết cho Backend & MQTT Broker
# 3000: REST API & WebSocket Express endpoint (/mqtt)
# 1883: MQTT Broker qua TCP (cho ESP32, ESP8266)
# 8083: MQTT Broker qua WebSocket riêng biệt
EXPOSE 3000 1883 8083

# Lệnh khởi động server
CMD ["node", "server.js"]
