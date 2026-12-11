# LifeRoute water sensor

A Wi-Fi water-level sensor for flood-prone roads. When the water gets too deep, LifeRoute marks the road as flooded, re-routes emergency vehicles that cannot drive through it, and warns drivers nearby.

## Firebase (the team's sensor)
The team's sensor writes its readings to the Firebase Realtime Database of project `ev-routing-optimization` at `/waterlevel`:
```json
{"level_percent": 15, "raw": 235, "status": "SAFE", "too_high": false, "updated": 1796933662429}
```
Every 5 s LifeRoute reads it (the database rules allow public reads of `/waterlevel` only), and each **new** reading (new `updated` time) updates sensor **WS-01 · M1 Pailles**:
- water depth = `level_percent` × 0.5 cm (100 % = 50 cm). Change it with `FIREBASE_CM_PER_PERCENT` in LifeRoute's settings once we know the sensor's real range;
- `too_high: true` counts as at least 30 cm, so ambulances and police cars are re-routed;
- readings older than 30 minutes are shown but never close a road (the device may be switched off).

Keep writing `updated` in milliseconds since 1970 (`Date.now()` / Firebase `ServerValue.TIMESTAMP`) with every reading.

The direct Wi-Fi option below (`water_sensor.ino`) is still available if you prefer to post readings straight to LifeRoute.

## Hardware
- ESP32 development board
- Waterproof ultrasonic distance sensor (JSN-SR04T / AJ-SR04M), mounted above the road and pointing down. An HC-SR04 works for a bench or bucket demo.
- 1 kΩ + 2 kΩ resistors as a divider on ECHO, because the ESP32 takes 3.3 V.
- Optional: a Li-ion battery with a 1:2 divider to an ADC pin for the battery level.

Wiring: VCC → 5V, GND → GND, TRIG → GPIO 5, ECHO → divider → GPIO 18.

## Setup
1. Open `water_sensor.ino` in the Arduino IDE (board: "ESP32 Dev Module").
2. Fill in `WIFI_SSID`, `WIFI_PASS`, `SENSOR_ID` and `SENSOR_KEY`. The key is given privately, so don't commit it.
3. Measure the distance from the sensor to the dry road (or the bottom of the bucket) and set `MOUNT_CM`.
4. Upload, then open the Serial Monitor at 115200 baud. Each reading prints `level … cm -> HTTP 200`. A 401 means a wrong ID or key.

## What LifeRoute does with the readings
| Water level | Road | Who is affected |
|---|---|---|
| under 12 cm | open | — |
| 15 cm and more | **flooded** (it reopens below 12 cm) | drivers within 1.5 km are warned (phone voice alert) |
| 25 cm and more | too deep for ambulances and police cars | they are re-routed |
| 45 cm and more | too deep for fire engines | they are re-routed |

LifeRoute also watches the trend. If the water keeps rising, the crew is warned *before* the road floods ("the road at M1 · Pailles is likely to flood in about 8 minutes").

## Demo
- **Real sensor:** put the sensor above a bucket and pour water in. Within about 15 s the sensor's marker on the crew map turns from green to orange to blue, and an ambulance navigating along that road is re-routed.
- **No sensor or no Wi-Fi:** on the crew map, tap a sensor marker and use **Demo: set the water level** (needs a crew sign-in).

## API
`POST /ords/admin/liferoute/sensor/reading` with `{"id","key","level_cm","battery"}`: 200 ok, 401 wrong key, 429 if more than 30 readings a minute.
`GET /ords/admin/liferoute/sensors` lists the sensors with their level, state, trend and flood prediction.
