const WebSocket = require('ws');
const mqttService = require('./mqtt.service');

const XIAOZHI_URL = process.env.XIAOZHI_URL || '';
/** Chip nhà kính — khớp firmware NhaKinh_ESP32 (#define CHIP_ID "nhakinh") */
const CHIP_NHAKINH = process.env.CHIP_NHAKINH || 'nhakinh';
/** Đèn học ESP8266 (tùy chọn, giữ tương thích cũ) */
const LED_DEV = process.env.LED_MQTT_DEVICE || 'classroom_led';

function pub(topic, payload) {
  if (!mqttService.client) {
    console.warn('[XiaoZhi] MQTT chưa sẵn sàng:', topic, payload);
    return false;
  }
  const msg = typeof payload === 'string' ? payload : JSON.stringify(payload);
  mqttService.client.publish(topic, msg);
  console.log(`[XiaoZhi -> MQTT] ${topic} = ${msg}`);
  return true;
}

function cmnd(device, payload, suffix = 'POWER') {
  return pub(`cmnd/${device}/${suffix}`, payload);
}

function clampAdc(n, fallback) {
  if (n === undefined || n === null || Number.isNaN(Number(n))) return fallback;
  let v = Math.round(Number(n));
  if (v < 0) v = 0;
  if (v > 1023) v = 1023;
  return v;
}

class XiaoZhiService {
  constructor() {
    this.ws = null;
    this.reconnectTimeout = null;
    this.pingInterval = null;
  }

  get connected() {
    return !!(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  /** Device map NhaKinh — tên topic lịch sử: quạt=led1, đèn=fan_livingroom */
  get DEV() {
    const c = CHIP_NHAKINH;
    return {
      fan: `${c}_led1`,
      light: `${c}_fan_livingroom`,
      pump: `${c}_pump_garden`,
      buzzerLiving: `${c}_buzzer_livingroom`,
      buzzerBedroom: `${c}_buzzer_bedroom`,
      door: `${c}_door_livingroom1`,
      face: `${c}_face_livingroom`,
      mode: `${c}_mode`,
      rules: `${c}_rules`,
    };
  }

  connect() {
    if (!XIAOZHI_URL || !XIAOZHI_URL.includes('token=')) {
      console.warn('⚠️ XIAOZHI_URL chưa cấu hình — bỏ qua MCP Xiaozhi');
      return;
    }
    if (/YOUR_TOKEN|YOUR_JWT|REPLACE_ME/i.test(XIAOZHI_URL)) {
      console.warn('⚠️ XIAOZHI_URL còn placeholder — bỏ qua MCP');
      return;
    }
    console.log('🤖 Đang kết nối XiaoZhi MCP (nhà kính)...');
    this.ws = new WebSocket(XIAOZHI_URL);

    this.ws.on('open', () => {
      console.log('✅ XiaoZhi MCP đã kết nối! chip=', CHIP_NHAKINH);
      this.pingInterval = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.ping();
      }, 25000);
    });

    this.ws.on('message', (data) => this.handleJsonRpc(data.toString()));

    this.ws.on('close', () => {
      if (this.pingInterval) clearInterval(this.pingInterval);
      console.log('❌ XiaoZhi MCP ngắt. Thử lại sau 5s...');
      this.scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      console.error('❌ Lỗi XiaoZhi WS:', err.message);
    });
  }

  scheduleReconnect() {
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout);
    this.reconnectTimeout = setTimeout(() => this.connect(), 5000);
  }

  send(msgObj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msgObj));
    }
  }

  /** Firmware chỉ nhận relay/còi khi MANUAL */
  ensureManual() {
    const cache = mqttService.greenhouseCache;
    if (cache.mode === 'MANUAL') return;
    cmnd(this.DEV.mode, 'MANUAL');
    cache.mode = 'MANUAL';
  }

  tools() {
    return [
      {
        name: 'set_control_mode',
        description:
          'Chuyển chế độ nhà kính: MANUAL (tay) hoặc AUTO (gas→quạt hút, tối→đèn, đất khô→bơm, CO2→còi ngủ). Lửa luôn kêu cả hai còi.',
        inputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['MANUAL', 'AUTO'] },
          },
          required: ['mode'],
        },
      },
      {
        name: 'set_auto_rules',
        description:
          'Rule AUTO nhà kính: darkLightOn, gasThreshold (0-1023 MQ5→quạt), co2Threshold (0-1023 MQ135→còi ngủ), doorHoldSec (1-60). Chỉ gửi field được chỉ định.',
        inputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['MANUAL', 'AUTO'] },
            darkLightOn: { type: 'boolean', description: 'Tối → bật đèn' },
            gasThreshold: { type: 'number', description: 'MQ5 0..1023' },
            co2Threshold: { type: 'number', description: 'MQ135 0..1023' },
            doorHoldSec: { type: 'integer', description: 'Giữ cửa mở (giây) 1-60' },
          },
        },
      },
      {
        name: 'control_fan',
        description: 'Bật/tắt quạt hút nhà kính (topic led1). Ép MANUAL nếu cần.',
        inputSchema: {
          type: 'object',
          properties: { state: { type: 'string', enum: ['ON', 'OFF'] } },
          required: ['state'],
        },
      },
      {
        name: 'control_light',
        description: 'Bật/tắt đèn phòng khách nhà kính (topic fan_livingroom). Ép MANUAL nếu cần.',
        inputSchema: {
          type: 'object',
          properties: { state: { type: 'string', enum: ['ON', 'OFF'] } },
          required: ['state'],
        },
      },
      {
        name: 'control_pump',
        description: 'Bật/tắt máy bơm tưới (pump_garden). Ép MANUAL nếu cần.',
        inputSchema: {
          type: 'object',
          properties: { state: { type: 'string', enum: ['ON', 'OFF'] } },
          required: ['state'],
        },
      },
      {
        name: 'control_buzzer',
        description: 'Bật/tắt còi livingroom / bedroom / both. Ép MANUAL. Có lửa thì firmware vẫn ép cả hai còi.',
        inputSchema: {
          type: 'object',
          properties: {
            which: { type: 'string', enum: ['livingroom', 'bedroom', 'both'] },
            state: { type: 'string', enum: ['ON', 'OFF'] },
          },
          required: ['which', 'state'],
        },
      },
      {
        name: 'control_door',
        description: 'Mở hoặc đóng cửa servo nhà kính.',
        inputSchema: {
          type: 'object',
          properties: { action: { type: 'string', enum: ['open', 'close'] } },
          required: ['action'],
        },
      },
      {
        name: 'control_all_devices',
        description: 'Bật/tắt cùng lúc quạt hút + đèn + bơm (MANUAL).',
        inputSchema: {
          type: 'object',
          properties: { state: { type: 'string', enum: ['ON', 'OFF'] } },
          required: ['state'],
        },
      },
      {
        name: 'read_greenhouse_status',
        description:
          'Đọc trạng thái nhà kính: mode, nhiệt/ẩm, gas/CO2, đất, lửa, sáng/tối, quạt/đèn/bơm/còi/cửa, rule.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'read_temperature',
        description: 'Đọc nhiệt độ (°C) DHT11 nhà kính.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'read_humidity',
        description: 'Đọc độ ẩm không khí (%) và đất khô/ẩm.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'read_air_quality',
        description: 'Đọc gas MQ5, CO2 MQ135, lửa, LDR.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'control_study_light',
        description: 'Bật/tắt đèn học classroom_led (ESP8266 L298) — thiết bị phụ, không phải nhà kính.',
        inputSchema: {
          type: 'object',
          properties: { state: { type: 'string', enum: ['ON', 'OFF'] } },
          required: ['state'],
        },
      },
      {
        name: 'set_light_brightness',
        description: 'Chỉnh độ sáng đèn học 0–100% (classroom_led).',
        inputSchema: {
          type: 'object',
          properties: {
            brightness: { type: 'integer', minimum: 0, maximum: 100 },
          },
          required: ['brightness'],
        },
      },
    ];
  }

  handleTool(name, args) {
    const DEV = this.DEV;
    const cache = mqttService.greenhouseCache;

    if (name === 'set_control_mode') {
      const mode = String(args.mode || '').toUpperCase() === 'AUTO' ? 'AUTO' : 'MANUAL';
      const ok = cmnd(DEV.mode, mode);
      cache.mode = mode;
      if (!ok) return 'Chưa gửi được — MQTT backend chưa sẵn sàng.';
      return `Đã chuyển nhà kính sang chế độ ${mode === 'AUTO' ? 'TỰ ĐỘNG' : 'THỦ CÔNG'}.`;
    }

    if (name === 'set_auto_rules') {
      const cur = cache.rules || {};
      const body = {};
      if (args.mode !== undefined) {
        body.mode = String(args.mode).toUpperCase() === 'AUTO' ? 'AUTO' : 'MANUAL';
      } else if (cur.mode) {
        body.mode = String(cur.mode).toUpperCase();
      }
      if (args.darkLightOn !== undefined) body.darkLightOn = args.darkLightOn ? 1 : 0;
      else if (cur.darkLightOn !== undefined) body.darkLightOn = cur.darkLightOn ? 1 : 0;
      if (args.gasThreshold !== undefined) {
        body.gasThreshold = clampAdc(args.gasThreshold, cur.gasThreshold ?? 512);
      } else if (cur.gasThreshold !== undefined) {
        body.gasThreshold = clampAdc(cur.gasThreshold, 512);
      }
      if (args.co2Threshold !== undefined) {
        body.co2Threshold = clampAdc(args.co2Threshold, cur.co2Threshold ?? 512);
      } else if (cur.co2Threshold !== undefined) {
        body.co2Threshold = clampAdc(cur.co2Threshold, 512);
      }
      if (args.doorHoldSec !== undefined) {
        let s = Math.round(Number(args.doorHoldSec));
        if (s < 1) s = 1;
        if (s > 60) s = 60;
        body.doorHoldSec = s;
      } else if (cur.doorHoldSec !== undefined) {
        body.doorHoldSec = cur.doorHoldSec;
      }
      if (Object.keys(body).length === 0) {
        return 'Không có field rule. Chỉ định darkLightOn / gasThreshold / co2Threshold / doorHoldSec / mode.';
      }
      const ok = cmnd(DEV.rules, body, 'SET');
      cache.rules = { ...cur, ...body };
      if (body.mode) cache.mode = body.mode;
      if (!ok) return 'Chưa gửi được rules — MQTT chưa sẵn sàng.';
      return (
        `Đã lưu rule nhà kính: mode=${body.mode || cur.mode || '?'}, ` +
        `gasThreshold=${body.gasThreshold ?? cur.gasThreshold ?? '?'}, ` +
        `co2Threshold=${body.co2Threshold ?? cur.co2Threshold ?? '?'}, ` +
        `doorHoldSec=${body.doorHoldSec ?? cur.doorHoldSec ?? '?'}.`
      );
    }

    if (name === 'control_fan') {
      this.ensureManual();
      const state = args.state === 'ON' ? 'ON' : 'OFF';
      const ok = cmnd(DEV.fan, state);
      cache.fan = state;
      if (!ok) return 'Chưa gửi được lệnh quạt hút.';
      return `Đã ${state === 'ON' ? 'bật' : 'tắt'} quạt hút (MANUAL).`;
    }

    if (name === 'control_light') {
      this.ensureManual();
      const state = args.state === 'ON' ? 'ON' : 'OFF';
      const ok = cmnd(DEV.light, state);
      cache.light = state;
      if (!ok) return 'Chưa gửi được lệnh đèn.';
      return `Đã ${state === 'ON' ? 'bật' : 'tắt'} đèn phòng khách (MANUAL).`;
    }

    if (name === 'control_pump') {
      this.ensureManual();
      const state = args.state === 'ON' ? 'ON' : 'OFF';
      const ok = cmnd(DEV.pump, state);
      cache.pump = state;
      if (!ok) return 'Chưa gửi được lệnh bơm.';
      return `Đã ${state === 'ON' ? 'bật' : 'tắt'} máy bơm tưới (MANUAL).`;
    }

    if (name === 'control_buzzer') {
      this.ensureManual();
      const state = args.state === 'ON' ? 'ON' : 'OFF';
      const which = String(args.which || 'both').toLowerCase();
      let ok = true;
      if (which === 'livingroom' || which === 'both') {
        ok = cmnd(DEV.buzzerLiving, state) && ok;
        cache.buzzerLiving = state;
      }
      if (which === 'bedroom' || which === 'both') {
        ok = cmnd(DEV.buzzerBedroom, state) && ok;
        cache.buzzerBedroom = state;
      }
      if (!ok) return 'Chưa gửi được lệnh còi.';
      return `Đã ${state === 'ON' ? 'bật' : 'tắt'} còi (${which}). Có lửa thì cả hai còi vẫn kêu.`;
    }

    if (name === 'control_door') {
      const open = args.action !== 'close';
      const ok = cmnd(DEV.door, open ? 'OPEN' : 'CLOSE');
      if (open) cmnd(DEV.face, JSON.stringify({ name: 'Xiaozhi', action: 'OPEN' }));
      if (!ok) return 'Chưa gửi được lệnh cửa.';
      return open ? 'Đã gửi lệnh mở cửa nhà kính.' : 'Đã gửi lệnh đóng cửa nhà kính.';
    }

    if (name === 'control_all_devices') {
      this.ensureManual();
      const state = args.state === 'ON' ? 'ON' : 'OFF';
      const ok = cmnd(DEV.fan, state) && cmnd(DEV.light, state) && cmnd(DEV.pump, state);
      cache.fan = cache.light = cache.pump = state;
      if (!ok) return 'Một phần lệnh có thể chưa gửi — MQTT chưa sẵn sàng.';
      return `Đã gửi ${state} cho quạt hút, đèn và bơm (MANUAL).`;
    }

    if (name === 'read_greenhouse_status' || name === 'read_home_status') {
      const age = cache.updatedAt ? Math.round((Date.now() - cache.updatedAt) / 1000) : null;
      return JSON.stringify(
        {
          chip: CHIP_NHAKINH,
          online: cache.online,
          che_do: cache.mode,
          nhiet_do_C: cache.temp,
          do_am_khong_khi_pct: cache.humi,
          gas_adc: cache.gas,
          gas_canh_bao: cache.gasAlert ? 'CÓ' : 'Không',
          co2_adc: cache.co2,
          co2_canh_bao: cache.co2Alert ? 'CÓ' : 'Không',
          dat_kho: cache.soilDry ? 'Có (DRY)' : 'Không (WET)',
          lua: cache.flame ? 'CÓ LỬA' : 'Không',
          anh_sang: cache.dark ? 'Tối' : 'Sáng',
          quat_hut: cache.fan,
          den: cache.light,
          bom: cache.pump,
          coi_khach: cache.buzzerLiving,
          coi_ngu: cache.buzzerBedroom,
          cua_goc: cache.door,
          rule: cache.rules,
          du_lieu_cu_giay: age,
        },
        null,
        2,
      );
    }

    if (name === 'read_temperature') {
      if (cache.temp == null || Number.isNaN(Number(cache.temp))) {
        return JSON.stringify({
          loi: 'Chưa có nhiệt độ từ ESP32 nhà kính (MQTT tele). Kiểm tra board online.',
          chip: CHIP_NHAKINH,
        });
      }
      return JSON.stringify(
        {
          nhiet_do_C: cache.temp,
          do_am_khong_khi_pct: cache.humi,
          chip: CHIP_NHAKINH,
        },
        null,
        2,
      );
    }

    if (name === 'read_humidity') {
      return JSON.stringify(
        {
          do_am_khong_khi_pct: cache.humi,
          nhiet_do_C: cache.temp,
          dat_kho: cache.soilDry ? 'Có — AUTO sẽ bật bơm' : 'Không (ẩm)',
          bom: cache.pump,
          goi_y: cache.soilDry
            ? 'Đất đang khô. Có thể bật bơm hoặc chuyển AUTO.'
            : 'Đất ẩm ổn định.',
        },
        null,
        2,
      );
    }

    if (name === 'read_air_quality') {
      return JSON.stringify(
        {
          gas_mq5_adc: cache.gas,
          gas_canh_bao: cache.gasAlert ? 'CÓ → AUTO bật quạt hút' : 'Không',
          co2_mq135_adc: cache.co2,
          co2_canh_bao: cache.co2Alert ? 'CÓ → AUTO kêu còi ngủ' : 'Không',
          lua: cache.flame ? 'CÓ — cả hai còi ưu tiên kêu' : 'Không',
          anh_sang: cache.dark ? 'Tối' : 'Sáng',
          nguong: {
            gasThreshold: cache.rules?.gasThreshold ?? null,
            co2Threshold: cache.rules?.co2Threshold ?? null,
          },
          che_do: cache.mode,
        },
        null,
        2,
      );
    }

    if (name === 'control_study_light') {
      const state = args.state === 'ON' ? 'ON' : 'OFF';
      const ok = pub(`cmnd/${LED_DEV}/POWER`, state);
      if (!ok) return 'Chưa gửi được lệnh đèn học.';
      return `Đã ${state === 'ON' ? 'bật' : 'tắt'} đèn học.`;
    }

    if (name === 'set_light_brightness') {
      let pct = parseInt(args.brightness, 10);
      if (Number.isNaN(pct)) pct = 80;
      if (pct < 0) pct = 0;
      if (pct > 100) pct = 100;
      const ok = pub(`cmnd/${LED_DEV}/DIMMER`, String(pct));
      if (!ok) return 'Chưa gửi được độ sáng đèn học.';
      if (pct === 0) return 'Đã tắt đèn học (độ sáng 0%).';
      return `Đã chỉnh độ sáng đèn học còn ${pct}%.`;
    }

    return 'Tool không tồn tại.';
  }

  handleJsonRpc(messageStr) {
    let doc;
    try {
      doc = JSON.parse(messageStr);
    } catch (_) {
      return;
    }

    if (doc.method === 'ping') {
      this.send({ jsonrpc: '2.0', id: doc.id, result: {} });
      return;
    }

    if (doc.method === 'initialize') {
      this.send({
        jsonrpc: '2.0',
        id: doc.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            experimental: {},
            prompts: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            tools: { listChanged: false },
          },
          serverInfo: { name: 'AloT-NhaKinh', version: '3.0.0' },
        },
      });
      this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      console.log('[XiaoZhi] Initialize OK — AloT Nhà kính', CHIP_NHAKINH);
      return;
    }

    if (doc.method === 'tools/list') {
      this.send({
        jsonrpc: '2.0',
        id: doc.id,
        result: { tools: this.tools() },
      });
      console.log('[XiaoZhi] tools/list →', this.tools().length, 'tools (nhakinh)');
      return;
    }

    if (doc.method === 'tools/call') {
      const toolName = doc.params?.name;
      const toolArgs = doc.params?.arguments || {};
      console.log(`[XiaoZhi] Tool call: ${toolName}`, toolArgs);
      let text = 'Lỗi xử lý tool';
      let isError = false;
      try {
        text = this.handleTool(toolName, toolArgs);
      } catch (e) {
        text = `Lỗi: ${e.message}`;
        isError = true;
      }
      this.send({
        jsonrpc: '2.0',
        id: doc.id,
        result: {
          content: [{ type: 'text', text }],
          isError,
        },
      });
    }
  }
}

module.exports = new XiaoZhiService();
