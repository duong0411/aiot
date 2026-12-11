const mqtt = require('mqtt');
const Node = require('../models/node.model');
const User = require('../models/user.model');
const { getApps, initializeApp, getApp, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const path = require('path');
const fs = require('fs');

const phoneKeyPath = path.join(__dirname, '../serviceAccountKey.json');
const faceKeyPath = path.join(__dirname, '../faceServiceAccountKey.json');
const FACE_APP = 'faceAlot';
const gasPushCooldown = new Map(); // chipId → ts
const GAS_COOLDOWN_MS = Number(process.env.GAS_PUSH_COOLDOWN_SEC || 45) * 1000;

// Firebase mặc định (phone OTP / legacy topic push)
if (fs.existsSync(phoneKeyPath) && getApps().length === 0) {
  try {
    initializeApp({ credential: cert(require(phoneKeyPath)) });
    console.log('🔥 Firebase Admin (default/phone) OK');
  } catch (e) {
    console.warn('⚠️ Firebase Admin default thất bại:', e.message);
  }
}

// Firebase Face AIoT FCM (project face-e7576) — cảnh báo gas app tắt
if (fs.existsSync(faceKeyPath)) {
  try {
    const already = getApps().some((a) => a.name === FACE_APP);
    if (!already) {
      initializeApp({ credential: cert(require(faceKeyPath)) }, FACE_APP);
      console.log('🔥 Firebase Admin (faceAlot / FCM gas) OK');
    }
  } catch (e) {
    console.warn('⚠️ Firebase faceAlot thất bại:', e.message);
  }
}

function faceMessaging() {
  try {
    return getMessaging(getApp(FACE_APP));
  } catch {
    return null;
  }
}

const CHIP_LIVING = process.env.CHIP_LIVING || '123';
const CHIP_NHAKINH = process.env.CHIP_NHAKINH || 'nhakinh';

class MqttService {
  constructor() {
    this.client = null;
    this.subscribedTopics = new Set();
    // legacy cache (Xiaozhi cũ)
    this.envCache = { T: 0, H: 0, Gas: '0', Fire: '0' };
    // cache nhà thông minh chip 123 (face_alot / ESP8266)
    this.homeCache = {
      mode: 'MANUAL',
      temp: 0,
      humi: 0,
      gas: 0,
      gasAlert: false,
      dark: false,
      light: 'OFF',
      fan: 'OFF',
      door: 0,
      rules: {
        tempFanOn: 30,
        tempFanOff: 28,
        darkLightOn: 1,
        gasThreshold: 512,
        gasOpenDoor: 1,
        gasFanOn: 1,
        doorHoldSec: 5,
        buzzerOnGas: 1,
      },
    };
    // cache nhà kính CHIP_ID=nhakinh (NhaKinh_ESP32) — không swap fan/light
    this.greenhouseCache = {
      mode: 'MANUAL',
      online: null,
      temp: null,
      humi: null,
      gas: null,
      gasAlert: false,
      co2: null,
      co2Alert: false,
      soilDry: false,
      flame: false,
      dark: false,
      light: 'OFF',
      fan: 'OFF',
      pump: 'OFF',
      buzzerLiving: 'OFF',
      buzzerBedroom: 'OFF',
      door: 0,
      rules: {
        darkLightOn: 1,
        gasThreshold: 512,
        co2Threshold: 512,
        doorHoldSec: 5,
      },
      updatedAt: 0,
    };
  }

  async connect() {
    const mqttUrl = process.env.MQTT_URL || 'mqtt://127.0.0.1:1883';
    console.log(`🔌 Backend đang kết nối tới MQTT Broker nội bộ: ${mqttUrl}`);

    this.client = mqtt.connect(mqttUrl, {
      clientId: `backend_server_${Math.random().toString(16).slice(2, 8)}`,
      protocolVersion: 4,
      keepalive: 60,
      clean: true,
    });

    this.client.on('connect', async () => {
      console.log('✅ Backend đã kết nối MQTT thành công!');
      await this.subscribeAllNodes();
      this.subscribeSmartHome(CHIP_LIVING);
      this.subscribeGreenhouse(CHIP_NHAKINH);
    });

    this.client.on('error', (err) => {
      console.error('❌ Lỗi kết nối MQTT:', err);
    });

    this.client.on('message', this.handleMessage.bind(this));
  }

  sub(topic) {
    if (!this.client || this.subscribedTopics.has(topic)) return;
    this.client.subscribe(topic);
    this.subscribedTopics.add(topic);
  }

  subscribeSmartHome(chipId) {
    const topics = [
      `tele/${chipId}_vitals/status`,
      `tele/${chipId}_mode/status`,
      `tele/${chipId}_rules/status`,
      `tele/${chipId}_temp_livingroom/status`,
      `tele/${chipId}_humi_living_room/status`,
      `tele/${chipId}_gas_livingroom/status`,
      `tele/${chipId}_led1/status`,
      `tele/${chipId}_fan_livingroom/status`,
      `tele/${chipId}_door_livingroom1/status`,
      `tele/${chipId}_ldr_livingroom/status`,
    ];
    topics.forEach((t) => this.sub(t));
    console.log(`📡 Đã subscribe SmartHome chip ${chipId} (vitals/mode/rules)`);
  }

  subscribeGreenhouse(chipId) {
    const topics = [
      `tele/${chipId}/status`,
      `tele/${chipId}_vitals/status`,
      `tele/${chipId}_mode/status`,
      `tele/${chipId}_rules/status`,
      `tele/${chipId}_temp_livingroom/status`,
      `tele/${chipId}_humi_living_room/status`,
      `tele/${chipId}_gas_livingroom/status`,
      `tele/${chipId}_co2_bedroom/status`,
      `tele/${chipId}_soil_garden/status`,
      `tele/${chipId}_flame_livingroom/status`,
      `tele/${chipId}_ldr_livingroom/status`,
      `tele/${chipId}_led1/status`,
      `tele/${chipId}_fan_livingroom/status`,
      `tele/${chipId}_pump_garden/status`,
      `tele/${chipId}_buzzer_livingroom/status`,
      `tele/${chipId}_buzzer_bedroom/status`,
      `tele/${chipId}_door_livingroom1/status`,
    ];
    topics.forEach((t) => this.sub(t));
    // Xin rules hiện tại (không ghi đè)
    if (this.client) {
      this.client.publish(`cmnd/${chipId}_rules/GET`, 'GET');
    }
    console.log(`📡 Đã subscribe Nhà kính chip ${chipId} (${topics.length} topics)`);
  }

  async subscribeAllNodes() {
    try {
      const nodes = await Node.find({});
      nodes.forEach((node) => this.subscribeNode(node));
    } catch (err) {
      console.error('Lỗi khi lấy danh sách Node để subscribe:', err.message);
    }
  }

  subscribeNode(node) {
    if (!this.client || !node.chipId) return;
    const chipId = node.chipId;

    if (node.templateType === 'kitchen_living') {
      [
        `tele/${chipId}_gas_livingroom/status`,
        `tele/${chipId}_fire_livingroom/status`,
        `tele/${chipId}_temp_livingroom/status`,
        `tele/${chipId}_humi_living_room/status`,
      ].forEach((t) => this.sub(t));
      this.subscribeSmartHome(chipId);
      console.log(`📡 Backend đã subscribe cảnh báo & môi trường cho Node: ${chipId}`);
    }
  }

  async handleMessage(topic, message) {
    const payloadStr = message.toString();
    let value;
    let json = null;

    try {
      json = JSON.parse(payloadStr);
      value = json.value;
    } catch (e) {
      value = payloadStr.trim();
    }

    const topicParts = topic.split('/');
    if (topicParts.length < 3) return;
    const identifier = topicParts[1];

    // --- Online status chip gốc (tele/nhakinh/status) ---
    if (identifier === CHIP_NHAKINH) {
      this.greenhouseCache.online = String(value || payloadStr).replace(/"/g, '').toLowerCase();
      this.greenhouseCache.updatedAt = Date.now();
      return;
    }

    // --- Nhà kính nhakinh vitals (fan/light đúng nghĩa firmware, không swap) ---
    if (identifier.endsWith('_vitals') && json) {
      const chipId = identifier.replace(/_vitals$/, '');
      if (chipId === CHIP_NHAKINH) {
        const g = this.greenhouseCache;
        if (json.temp != null) g.temp = Number(json.temp);
        if (json.humi != null) g.humi = Number(json.humi);
        if (json.gas != null) g.gas = Number(json.gas);
        g.gasAlert = json.gasAlert == 1 || json.gasAlert === true || json.gasAlert === '1';
        if (json.co2 != null) g.co2 = Number(json.co2);
        g.co2Alert = json.co2Alert == 1 || json.co2Alert === true || json.co2Alert === '1';
        g.soilDry = json.soilDry == 1 || json.soilDry === true;
        g.flame = json.flame == 1 || json.flame === true;
        g.dark = json.dark == 1 || json.dark === true;
        if (json.fan) g.fan = String(json.fan).toUpperCase();
        if (json.light) g.light = String(json.light).toUpperCase();
        if (json.pump) g.pump = String(json.pump).toUpperCase();
        if (json.buzzerLiving) g.buzzerLiving = String(json.buzzerLiving).toUpperCase();
        if (json.buzzerBedroom) g.buzzerBedroom = String(json.buzzerBedroom).toUpperCase();
        if (json.door != null) g.door = Number(json.door);
        if (json.mode) g.mode = String(json.mode).toUpperCase();
        g.updatedAt = Date.now();
        if (g.gasAlert || g.flame) {
          this.sendPushNotification(chipId, g.flame ? 'fire' : 'gas', Number(json.gas) || 0).catch(
            () => {},
          );
        }
        return;
      }
      this.homeCache.temp = Number(json.temp) || 0;
      this.homeCache.humi = Number(json.humi) || 0;
      this.homeCache.gas = Number(json.gas) || 0;
      const gasAlert = json.gasAlert == 1 || json.gasAlert === true || json.gasAlert === '1';
      this.homeCache.gasAlert = gasAlert;
      this.homeCache.dark = json.dark == 1 || json.dark === true;
      // Relay phòng khách đấu ngược (chip 123): ESP light=relay1(quạt thật), fan=relay2(đèn thật)
      this.homeCache.fan = json.light || this.homeCache.fan;
      this.homeCache.light = json.fan || this.homeCache.light;
      this.homeCache.door = Number(json.door) || 0;
      if (json.mode) this.homeCache.mode = String(json.mode);
      this.envCache.T = this.homeCache.temp;
      this.envCache.H = this.homeCache.humi;
      this.envCache.Gas = gasAlert ? '1' : '0';
      if (gasAlert && chipId) {
        this.sendPushNotification(chipId, 'gas', Number(json.gas) || 0).catch(() => {});
      }
      return;
    }
    if (identifier.endsWith('_mode') && json) {
      const chipId = identifier.replace(/_mode$/, '');
      const mode = String(json.value || json.mode || '').toUpperCase();
      if (chipId === CHIP_NHAKINH) {
        this.greenhouseCache.mode = mode || this.greenhouseCache.mode;
        this.greenhouseCache.updatedAt = Date.now();
      } else {
        this.homeCache.mode = mode || this.homeCache.mode;
      }
      return;
    }
    if (identifier.endsWith('_rules') && json) {
      const chipId = identifier.replace(/_rules$/, '');
      if (chipId === CHIP_NHAKINH) {
        this.greenhouseCache.rules = { ...this.greenhouseCache.rules, ...json };
        if (json.mode) this.greenhouseCache.mode = String(json.mode).toUpperCase();
        this.greenhouseCache.updatedAt = Date.now();
      } else {
        this.homeCache.rules = {
          ...this.homeCache.rules,
          ...json,
        };
        if (json.mode) this.homeCache.mode = String(json.mode);
      }
      return;
    }

    let chipId = '';
    let updateField = null;
    let updateVal = null;

    if (identifier.includes('_temp_')) {
      const val = parseFloat(value);
      this.envCache.T = val;
      this.homeCache.temp = val;
      chipId = identifier.split('_temp_')[0];
      updateField = 'state.temperature';
      updateVal = val;
    } else if (identifier.includes('_humi_')) {
      const val = parseFloat(value);
      this.envCache.H = val;
      this.homeCache.humi = val;
      chipId = identifier.split('_humi_')[0];
      updateField = 'state.humidity';
      updateVal = val;
    } else if (identifier.includes('_gas_')) {
      const isGas =
        value?.toString().toUpperCase() === 'ON' ||
        value == 1 ||
        value === true ||
        value?.toString() === '1';
      this.envCache.Gas = isGas ? '1' : '0';
      this.homeCache.gasAlert = isGas;
      chipId = identifier.split('_gas_')[0];
      updateField = 'state.gasDetector';
      updateVal = isGas;
      if (isGas) this.sendPushNotification(chipId, 'gas');
    } else if (identifier.includes('_fire_')) {
      const isFire =
        value?.toString().toUpperCase() === 'ON' ||
        value == 1 ||
        value === true ||
        value?.toString() === '1';
      this.envCache.Fire = isFire ? '1' : '0';
      chipId = identifier.split('_fire_')[0];
      updateField = 'state.fireDetector';
      updateVal = isFire;
      if (isFire) this.sendPushNotification(chipId, 'fire');
    } else if (identifier.includes('_led1')) {
      const id = identifier.split('_led1')[0];
      const onOff = String(value || '').toUpperCase();
      if (id === CHIP_NHAKINH) {
        // NhaKinh: led1 = quạt hút
        this.greenhouseCache.fan = onOff;
        this.greenhouseCache.updatedAt = Date.now();
      } else {
        // chip 123: led1 → quạt thật (đấu ngược phòng khách)
        this.homeCache.fan = onOff;
      }
    } else if (identifier.includes('_led_')) {
      this.homeCache.light = String(value || '').toUpperCase();
    } else if (identifier.includes('_fan_livingroom')) {
      const id = identifier.split('_fan_livingroom')[0];
      const onOff = String(value || '').toUpperCase();
      if (id === CHIP_NHAKINH) {
        // NhaKinh: fan_livingroom = đèn
        this.greenhouseCache.light = onOff;
        this.greenhouseCache.updatedAt = Date.now();
      } else {
        this.homeCache.light = onOff;
      }
    } else if (identifier.includes('_pump_garden')) {
      this.greenhouseCache.pump = String(value || '').toUpperCase();
      this.greenhouseCache.updatedAt = Date.now();
    } else if (identifier.includes('_buzzer_livingroom')) {
      this.greenhouseCache.buzzerLiving = String(value || '').toUpperCase();
      this.greenhouseCache.updatedAt = Date.now();
    } else if (identifier.includes('_buzzer_bedroom')) {
      this.greenhouseCache.buzzerBedroom = String(value || '').toUpperCase();
      this.greenhouseCache.updatedAt = Date.now();
    } else if (identifier.includes('_co2_')) {
      const on =
        String(value || '')
          .toUpperCase()
          .replace(/"/g, '') === 'ON' ||
        value == 1 ||
        value === true;
      this.greenhouseCache.co2Alert = on;
      this.greenhouseCache.updatedAt = Date.now();
    } else if (identifier.includes('_soil_')) {
      const v = String(value || '')
        .toUpperCase()
        .replace(/"/g, '');
      this.greenhouseCache.soilDry = v === 'DRY' || v === 'ON' || v === '1';
      this.greenhouseCache.updatedAt = Date.now();
    } else if (identifier.includes('_flame_')) {
      const on =
        String(value || '')
          .toUpperCase()
          .replace(/"/g, '') === 'ON' ||
        value == 1 ||
        value === true;
      this.greenhouseCache.flame = on;
      this.greenhouseCache.updatedAt = Date.now();
      if (on) {
        const id = identifier.split('_flame_')[0];
        this.sendPushNotification(id, 'fire').catch(() => {});
      }
    } else if (identifier.includes('_fan_')) {
      this.homeCache.fan = String(value || '').toUpperCase();
    } else if (identifier.includes('_ldr_')) {
      const dark = String(value || '').toUpperCase() === 'DARK';
      const id = identifier.split('_ldr_')[0];
      if (id === CHIP_NHAKINH) {
        this.greenhouseCache.dark = dark;
        this.greenhouseCache.updatedAt = Date.now();
      } else {
        this.homeCache.dark = dark;
      }
    } else if (identifier.includes('_door_')) {
      const angle = typeof value === 'number' ? value : parseFloat(value) || 0;
      chipId = identifier.split('_door_')[0];
      if (chipId === CHIP_NHAKINH) {
        this.greenhouseCache.door = angle;
        this.greenhouseCache.updatedAt = Date.now();
      } else {
        this.homeCache.door = angle;
      }
      if (chipId) {
        await Node.updateMany(
          { chipId },
          { $set: { 'state.doorAngle': angle, 'state.door': angle > 0 } },
        ).catch(() => {});
      }
    }

    if (chipId && updateField) {
      try {
        await Node.updateMany({ chipId }, { $set: { [updateField]: updateVal } });
      } catch (_) {}
    }
  }

  async sendPushNotification(chipId, alertType, gasLevel = 0) {
    try {
      const now = Date.now();
      const prev = gasPushCooldown.get(String(chipId)) || 0;
      if (now - prev < GAS_COOLDOWN_MS) return;
      gasPushCooldown.set(String(chipId), now);

      const node = await Node.findOne({ chipId });
      const roomName = node ? node.name : chipId;

      const title =
        alertType === 'fire'
          ? '🔥 Báo cháy khẩn cấp!'
          : `⚠ Cảnh báo gas — nhà ${chipId}`;
      const body =
        alertType === 'fire'
          ? `Phát hiện có lửa tại ${roomName}! Hãy sơ tán ngay!`
          : `Phát hiện khí gas vượt ngưỡng (mức ${gasLevel}/1023). Kiểm tra ngay!`;

      // 1) Face AIoT: gửi tới FCM token đã đăng ký (user.chipId)
      const messaging = faceMessaging();
      if (messaging) {
        const users = await User.find({ chipId: String(chipId) }).select('fcmTokens');
        const tokens = [
          ...new Set(
            users.flatMap((u) => (u.fcmTokens || []).map((t) => t.token).filter(Boolean)),
          ),
        ];
        for (const token of tokens) {
          try {
            await messaging.send({
              token,
              notification: { title, body },
              data: {
                type: 'gas_alert',
                gasAlert: '1',
                gas: String(gasLevel),
                chipId: String(chipId),
                alertType: String(alertType),
                title,
                body,
              },
              android: {
                priority: 'high',
                notification: {
                  channelId: 'gas_alert',
                  priority: 'max',
                  defaultSound: true,
                  defaultVibrateTimings: true,
                },
              },
            });
            console.log(`🔔 FCM device ok chip=${chipId}`);
          } catch (e) {
            const code = e?.code || '';
            console.error(`❌ FCM device fail:`, code || e.message);
            if (
              String(code).includes('registration-token-not-registered') ||
              String(code).includes('invalid-registration-token')
            ) {
              await User.updateMany(
                {},
                { $pull: { fcmTokens: { token } } },
              ).catch(() => {});
            }
          }
        }
        if (!tokens.length) {
          console.log(`🔔 FCM: chưa có token cho chip=${chipId}`);
        }
      }

      // 2) Legacy: topic push (app AloT cũ) — dùng app default nếu có
      if (getApps().some((a) => a.name === '[DEFAULT]')) {
        const topic = `alert_${chipId}`;
        await getMessaging().send({
          data: { title, body, alertType },
          android: { priority: 'high', directBootOk: true },
          topic,
        });
        console.log(`🔔 FCM topic ${topic}`);
      }
    } catch (error) {
      console.error('❌ Lỗi khi gửi FCM:', error.message);
    }
  }
}

module.exports = new MqttService();
