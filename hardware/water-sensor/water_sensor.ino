/*
 * LifeRoute water sensor — ESP32 + waterproof ultrasonic sensor (JSN-SR04T / AJ-SR04M,
 * or HC-SR04 for a bench demo), mounted above the road pointing down.
 *
 * Every 15 s it measures the distance to the water (or the dry road), turns it
 * into a water level in cm and sends it to LifeRoute over Wi-Fi:
 *
 *   POST https://<LifeRoute API>/sensor/reading
 *   {"id":"WS-01","key":"<sensor key>","level_cm":18.5,"battery":87}
 *
 * From 15 cm the road is marked flooded: emergency vehicles are re-routed when the
 * water is deeper than they can drive through, and drivers nearby are warned.
 *
 * Fill in WIFI_SSID, WIFI_PASS, SENSOR_ID and SENSOR_KEY (the key is given privately;
 * never commit it). Calibrate MOUNT_CM: the distance from the sensor to the dry road.
 *
 * Wiring (JSN-SR04T): VCC -> 5V, GND -> GND, TRIG -> GPIO 5, ECHO -> GPIO 18
 * (ECHO through a 1k/2k voltage divider: the ESP32 pins take 3.3 V).
 */
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ---------- settings ----------
const char* WIFI_SSID  = "YOUR_WIFI_NAME";
const char* WIFI_PASS  = "YOUR_WIFI_PASSWORD";
const char* SENSOR_ID  = "WS-01";
const char* SENSOR_KEY = "PASTE_THE_SENSOR_KEY_HERE";
const char* API_URL    = "https://ga0fb18922eafd0-spytrashdb.adb.uk-london-1.oraclecloudapps.com/ords/admin/liferoute/sensor/reading";

const float MOUNT_CM   = 100.0;   // distance from the sensor to the DRY road surface
const int   TRIG_PIN   = 5;
const int   ECHO_PIN   = 18;
const int   BATTERY_PIN = -1;     // ADC pin on a 1:2 divider from the battery, or -1 if mains powered
const unsigned long PERIOD_MS = 15000;   // one reading every 15 s (the server accepts up to 30 a minute)

// ---------- measuring ----------
float distanceCm() {
  digitalWrite(TRIG_PIN, LOW);  delayMicroseconds(4);
  digitalWrite(TRIG_PIN, HIGH); delayMicroseconds(12);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long us = pulseIn(ECHO_PIN, HIGH, 30000);   // time-out ~5 m
  if (us == 0) return -1;
  return us * 0.0343 / 2.0;
}

/** Median of 7 measurements: ignores ripples and odd echoes. */
float waterLevelCm() {
  float d[7]; int n = 0;
  for (int i = 0; i < 7; i++) { float x = distanceCm(); if (x > 0) d[n++] = x; delay(60); }
  if (n == 0) return -1;
  for (int i = 0; i < n; i++) for (int j = i + 1; j < n; j++) if (d[j] < d[i]) { float t = d[i]; d[i] = d[j]; d[j] = t; }
  float level = MOUNT_CM - d[n / 2];
  return level < 0 ? 0 : level;
}

int batteryPercent() {
  if (BATTERY_PIN < 0) return -1;
  float v = analogRead(BATTERY_PIN) / 4095.0 * 3.3 * 2;     // 1:2 divider
  int p = (int)((v - 3.3) / (4.2 - 3.3) * 100);             // 1-cell Li-ion
  return p < 0 ? 0 : p > 100 ? 100 : p;
}

// ---------- sending ----------
void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) delay(250);
  Serial.println(WiFi.status() == WL_CONNECTED ? "Wi-Fi connected" : "Wi-Fi not available, will retry");
}

void sendReading(float level, int battery) {
  WiFiClientSecure client;
  client.setInsecure();   // prototype: in service, pin the server's root certificate instead
  HTTPClient http;
  if (!http.begin(client, API_URL)) return;
  http.addHeader("Content-Type", "application/json");
  String body = String("{\"id\":\"") + SENSOR_ID + "\",\"key\":\"" + SENSOR_KEY + "\",\"level_cm\":" + String(level, 1);
  if (battery >= 0) body += ",\"battery\":" + String(battery);
  body += "}";
  int code = http.POST(body);
  Serial.printf("level %.1f cm -> HTTP %d\n", level, code);   // 200 ok, 401 wrong id/key
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  connectWifi();
}

void loop() {
  connectWifi();
  float level = waterLevelCm();
  if (level >= 0 && WiFi.status() == WL_CONNECTED) sendReading(level, batteryPercent());
  else Serial.println("no reading (sensor or Wi-Fi)");
  delay(PERIOD_MS);
}
