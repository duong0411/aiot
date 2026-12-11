const express = require('express');
const http = require('http');
const mongoose = require('mongoose');
const cors = require('cors');
require('dotenv').config();

const authRoutes = require('./routes/auth.routes');
const nodeRoutes = require('./routes/node.routes');
const faceRoutes = require('./routes/face.routes');
const pushRoutes = require('./routes/push.routes');
const brokerService = require('./services/broker.service');
const mqttService = require('./services/mqtt.service');
const XiaoZhiService = require('./services/xiaozhi.service');

const app = express();
const server = http.createServer(app);

// Middleware
app.use(cors());
// Embedding 128-d JSON có thể lớn hơn mặc định
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// 1. Khởi chạy Broker MQTT & WebSockets nội bộ
const MQTT_TCP_PORT = process.env.MQTT_TCP_PORT || 1883;
const MQTT_WS_PORT = process.env.MQTT_WS_PORT || 8083;
brokerService.start(MQTT_TCP_PORT, MQTT_WS_PORT);
brokerService.attachToExpress(server);

// 2. Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/alot_db')
  .then(() => {
    console.log('✅ Kết nối MongoDB thành công!');
    
    // Khởi tạo MQTT Backend Client sau khi broker sẵn sàng
    setTimeout(() => {
      mqttService.connect();
      XiaoZhiService.connect();
    }, 1000);
  })
  .catch((err) => {
    console.error('❌ Lỗi kết nối MongoDB:', err.message);
  });

// 3. API Routes
app.use('/api/auth', authRoutes);
app.use('/api/nodes', nodeRoutes);
app.use('/api/faces', faceRoutes);
app.use('/api/push', pushRoutes);

// Health check
app.get('/', (req, res) => {
  res.json({
    message: '🏠 AloT Smart Home API & MQTT Broker đang chạy!',
    version: '3.0.0',
    services: {
      api: `http://localhost:${process.env.PORT || 3000}/api`,
      mqtt_tcp: `mqtt://localhost:${MQTT_TCP_PORT}`,
      mqtt_ws: `ws://localhost:${MQTT_WS_PORT}`,
      mqtt_ws_express: `ws://localhost:${process.env.PORT || 3000}/mqtt`,
    },
    endpoints: {
      auth: {
        register: 'POST /api/auth/register',
        login: 'POST /api/auth/login',
        resetPassword: 'POST /api/auth/reset-password',
        profile: 'GET /api/auth/profile (Bearer token)',
        chipId: 'PUT /api/auth/chip-id (Bearer token) — lưu Chip ID nhà',
      },
      faces: {
        list: 'GET /api/faces (Bearer)',
        register: 'POST /api/faces/register (Bearer) — lưu embedding MongoDB',
        sample: 'POST /api/faces/sample (Bearer)',
        identify: 'POST /api/faces/identify (Bearer) — 1:N matching từ xa',
        remove: 'DELETE /api/faces/:personId (Bearer)',
      },
    },
  });
});

app.get('/health', (req, res) => {
  const g = mqttService.greenhouseCache || {};
  res.json({
    ok: true,
    service: 'alot-backend',
    version: '3.0.0',
    chipNhakinh: process.env.CHIP_NHAKINH || 'nhakinh',
    mqtt: !!(mqttService.client && mqttService.client.connected),
    xiaozhi: !!XiaoZhiService.connected,
    greenhouse: {
      mode: g.mode,
      online: g.online,
      temp: g.temp,
      humi: g.humi,
      gasAlert: g.gasAlert,
      co2Alert: g.co2Alert,
      soilDry: g.soilDry,
      flame: g.flame,
      fan: g.fan,
      light: g.light,
      pump: g.pump,
      door: g.door,
      cacheAgeSec: g.updatedAt ? Math.round((Date.now() - g.updatedAt) / 1000) : null,
    },
    tools: typeof XiaoZhiService.tools === 'function' ? XiaoZhiService.tools().map((t) => t.name) : [],
  });
});

/** Smoke-test read-only MCP tools trên process đang chạy (không điều khiển actuator). */
app.get('/health/tool/:name', (req, res) => {
  const allowed = new Set([
    'read_greenhouse_status',
    'read_temperature',
    'read_humidity',
    'read_air_quality',
    'read_home_status',
  ]);
  const name = String(req.params.name || '');
  if (!allowed.has(name)) {
    res.status(400).json({
      ok: false,
      message: 'Chỉ cho phép tool đọc: ' + [...allowed].join(', '),
    });
    return;
  }
  try {
    const text = XiaoZhiService.handleTool(name, {});
    res.json({
      ok: true,
      tool: name,
      xiaozhi: !!XiaoZhiService.connected,
      mqtt: !!(mqttService.client && mqttService.client.connected),
      result: text,
    });
  } catch (e) {
    res.status(500).json({ ok: false, tool: name, error: e.message });
  }
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Endpoint không tồn tại' });
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ success: false, message: 'Lỗi server nội bộ' });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 AloT Localhost Server đang chạy tại port: ${PORT}`);
  console.log(`🌐 Domain Public API:  https://duynguyen.io.vn/api`);
  console.log(`⚡ Domain Public MQTT: wss://mqtt.duynguyen.io.vn`);
  console.log(`📡 Localhost MQTT TCP: 1883`);
  console.log(`====================================================`);
});
