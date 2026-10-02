/*
 * ══════════════════════════════════════════════════════════════
 *   ĐOẠN CODE TEST SERVO CỬA (CHÂN D13) — ESP32
 * ══════════════════════════════════════════════════════════════
 * 
 * 📌 SƠ ĐỒ ĐẤU DÂY:
 *    - Dây NÂU (hoặc ĐEN)  -> Nối chân GND của ESP32
 *    - Dây ĐỎ             -> Nối nguồn 5V (hoặc chân VIN)
 *    - Dây VÀNG (hoặc CAM) -> Nối chân D13 (GPIO 13) của ESP32
 * 
 * ⚠️ LƯU Ý: Nếu dùng nguồn 5V ngoài, nhớ NỐI CHUNG CHÂN GND!
 */

#include "soc/soc.h"
#include "soc/rtc_cntl_reg.h"

#define PIN_SERVO  13   // Chân tín hiệu điều khiển Servo (D13)
#define PWM_CHAN   0    // Kênh PWM LEDC

void setServoAngle(int angle) {
  angle = constrain(angle, 0, 90); // Giới hạn dải hoạt động 0 - 90 độ
  
  // Chuẩn xung an toàn cho SG90/MG90S: 600µs (0°) đến 2400µs (180°)
  // Chu kỳ 50Hz = 20.000µs, Timer 16-bit (0 - 65535):
  // 600µs  = 1966
  // 2400µs = 7864
  uint32_t duty = (uint32_t)(1966 + ((float)angle / 180.0f) * (7864 - 1966));

#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION_MAJOR >= 3)
  ledcWrite(PIN_SERVO, duty);
#else
  ledcWrite(PWM_CHAN, duty);
#endif

  Serial.printf("👉 Servo quay đến góc: %d° (Duty: %u)\n", angle, duty);
}

void setup() {
  // 1. Tắt Brownout Detector chống sụt áp nguồn tức thời gây reset
  WRITE_PERI_REG(RTC_CNTL_BROWN_OUT_REG, 0);

  Serial.begin(115200);
  delay(500);

  Serial.println("\n╔═══════════════════════════════════════╗");
  Serial.println("║   🚀 BẮT ĐẦU TEST SERVO CHÂN D13     ║");
  Serial.println("╚═══════════════════════════════════════╝");

  // 2. Khởi tạo PWM LEDC 50Hz, độ phân giải 16-bit
#if defined(ESP_ARDUINO_VERSION_MAJOR) && (ESP_ARDUINO_VERSION_MAJOR >= 3)
  ledcAttach(PIN_SERVO, 50, 16);
#else
  ledcSetup(PWM_CHAN, 50, 16);
  ledcAttachPin(PIN_SERVO, PWM_CHAN);
#endif

  // 3. Khởi tạo vị trí ban đầu: 0 độ (Đóng cửa)
  Serial.println("⚙️ Đặt góc ban đầu: 0 độ (Đóng cửa)...");
  setServoAngle(0);
  delay(1500);
}

void loop() {
  Serial.println("\n--- [Chu kỳ test cửa] ---");

  // Bước 1: Mở góc 45 độ (Mở vừa)
  Serial.println("▶️ 1. Mở vừa (45°)...");
  setServoAngle(45);
  delay(2000);

  // Bước 2: Mở góc 90 độ (Mở hết)
  Serial.println("▶️ 2. Mở toàn bộ (90°)...");
  setServoAngle(90);
  delay(2000);

  // Bước 3: Đóng cửa về 0 độ
  Serial.println("▶️ 3. Đóng cửa (0°)...");
  setServoAngle(0);
  delay(2000);
}
