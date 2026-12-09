# LifeRoute

Smart, AI-assisted emergency routing and traffic awareness for Mauritius.
WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport.

- **Emergency services** (dark mode): secure sign-in (vehicle QR + PIN, checked on the server), destination, route with the lowest ETA, live traffic shown on the route (from the road cameras), obstruction avoidance, signal priority at junctions, other units' routes. While driving, if traffic ahead gets worse (a camera sees a jam, or traffic changes), LifeRoute suggests a faster route; the crew taps *Take faster route* or *Keep my route*.
- **Road-camera AI** (`js/vision.js`, `oracle/liferoute_api.sql`): each camera image or video is read by two AIs. COCO-SSD (TensorFlow.js, in the browser) detects and counts the vehicles; Oracle AI (OCI Generative AI, Meta Llama 4 Scout vision, called through an Oracle Autonomous Database REST endpoint) rates the congestion (free / moderate / heavy / severe), spots blocked roads and explains in one line. Results are cached by image hash and rate-limited. Crews can switch a camera's footage or upload their own photo or video.
- **Civilian drivers** (light mode, in the browser, nothing to install): turn-by-turn navigation on OpenStreetMap with spoken directions, real GPS or a demo drive. As soon as an emergency vehicle sets off on a route that will use theirs, drivers get a banner and voice alert (count, distance, direction, advice), see it approaching on the map with the road to keep clear, and get a route that keeps the way clear. Police vehicles are never shown; drivers never receive destinations or unit IDs.
- **Live service** (`oracle/liferoute_live.sql`, Oracle Autonomous Database + ORDS REST): crew sign-in (PIN checked on the server as a salted SHA-256 hash, lockout, 8-hour token), emergency vehicles send position + route ahead every 2 s, every phone polls the live list, shared obstruction reports. This is what lets an ambulance on one phone warn a driver on another phone.

## Run the prototype
Open `index.html` through any local web server (or the published site), for example:

```
python -m http.server 8000
```

then go to http://localhost:8000. Needs an internet connection for map tiles (OpenStreetMap), routing (OSRM) and place search (Nominatim).

**Demo (two devices):**
1. Device 1 (ambulance): *Emergency services* → *Sign in* (AMB-0147 / 2468 pre-filled) → *Victoria Hospital* → *Start Emergency Navigation*.
2. Device 2 (driver): *Civilian driver* → *Turn on voice alerts* → *Bagatelle Mall* → *Continue to Navigation* (the car starts at Pailles, on the ambulance's way).
3. The driver is told an emergency vehicle will use their route, sees it coming on the map and is offered a clear route; the alert is counted down as it gets close.

**Faster-route suggestion:** sign in, choose *Flacq Hospital*, start navigation and press *Demo: camera sees a jam ahead*. The camera's footage switches to a real jam photo, both AIs analyse it, and a faster route is suggested.

## Prototype limits
Camera footage is a fixed set of real road photos (peak / off-peak) rather than live streams; other emergency units are simulated; signal priority is shown but not connected to real controllers; phones poll the live service every 2 s (production would push over WebSocket); the driver view must stay open (screen on) to give alerts; QR codes use a demo signature.

## Credits
Map data © OpenStreetMap contributors · routing by OSRM · place search by Nominatim · icons by Lucide · Leaflet · TensorFlow.js COCO-SSD · Oracle Cloud Infrastructure Generative AI.
Camera footage from Wikimedia Commons, see `images/cams/credits.json` (CC BY / CC BY-SA, authors: pyraniton, Z thomas, Countryball mys123, Chris Heaton, Pauline Eccles, Stephen Craven).
