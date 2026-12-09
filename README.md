# LifeRoute

Smart, AI-assisted emergency routing and traffic awareness for Mauritius.
WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport.

- **Emergency services** (dark mode): secure sign-in with vehicle QR code + PIN, destination, route with the lowest ETA using road-camera congestion, obstruction avoidance, signal priority at junctions, other units' routes. During navigation, if a camera ahead sees heavy traffic, LifeRoute looks for a bypass and re-routes when it is faster.
- **Road-camera AI** (`js/vision.js`, `oracle/liferoute_api.sql`): each camera image or video is read by two AIs. COCO-SSD (TensorFlow.js, in the browser) detects and counts the vehicles; Oracle AI (OCI Generative AI, Meta Llama 4 Scout vision, called through an Oracle Autonomous Database REST endpoint) rates the congestion (free / moderate / heavy / severe), spots blocked roads and explains in one line. Results are cached by image hash and rate-limited. Crews can switch a camera's footage or upload their own photo or video.
- **Civilian drivers: Google Maps extension** (`extension/`, download `liferoute-google-maps-extension.zip`): no app to install. Drivers get directions on Google Maps as usual; the extension reads their route, fetches the live emergency vehicles from the LifeRoute live service every 2 s, and alerts (banner + Chrome text-to-speech) when an emergency vehicle is approaching on their route or will use part of it, with the count, distance, direction and advice. Privacy: no police vehicles, unit IDs, destinations or full routes are ever sent to drivers. A browser preview of the driver view is also on the site (prototype).
- **Live service** (`oracle/liferoute_live.sql`, Oracle Autonomous Database + ORDS REST): crew sign-in (PIN checked on the server as a salted SHA-256 hash, lockout, 8-hour token), emergency vehicles send position + route ahead every 2 s, every phone polls the live list, shared obstruction reports. This is what lets an ambulance on one phone warn a driver on another phone.

## Run the prototype
Open `index.html` through any local web server (or the published site), for example:

```
python -m http.server 8000
```

then go to http://localhost:8000. Needs an internet connection for map tiles (OpenStreetMap), routing (OSRM) and place search (Nominatim).

**Demo:** choose *Emergency services* and press *Sign in* (demo vehicle `AMB-0147` and PIN `2468` are pre-filled). Open the camera panel (camera icon) to see the footage, detected vehicles and the Oracle AI verdict. Pick *Flacq Hospital*, start navigation and press *Demo: camera sees a jam ahead*: the camera switches to jam footage, both AIs analyse it, and the ambulance is re-routed around it. 

**Driver alert on Google Maps:** load the extension (unzip → `chrome://extensions` → Developer mode → *Load unpacked*). Start an ambulance on the site (any device), then press *Test driver alert on Google Maps*, or *Send link to a driver* for a friend who has the extension: Google Maps opens directions along the ambulance's route and the alert is shown and read out as it approaches. Directions elsewhere on the island give no alert.

## Prototype limits
Camera footage is a fixed set of real road photos (peak / off-peak) rather than live streams; other emergency units are simulated; signal priority is shown but not connected to real controllers; phones poll the live service every 2 s (production would push over WebSocket); the extension runs in desktop Chrome/Edge (mobile Chrome does not support extensions); the driver's route is recomputed with OSRM from the Google Maps waypoints, so it can differ slightly from Google's; QR codes use a demo signature.

## Credits
Map data © OpenStreetMap contributors · routing by OSRM · place search by Nominatim · icons by Lucide · Leaflet · TensorFlow.js COCO-SSD · Oracle Cloud Infrastructure Generative AI.
Camera footage from Wikimedia Commons, see `images/cams/credits.json` (CC BY / CC BY-SA, authors: pyraniton, Z thomas, Countryball mys123, Chris Heaton, Pauline Eccles, Stephen Craven).
