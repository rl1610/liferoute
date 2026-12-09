# LifeRoute

Smart, AI-assisted emergency routing and traffic awareness for Mauritius.
WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport.

- **Emergency services** (dark mode): secure sign-in with vehicle QR code + PIN, destination, route with the lowest ETA using road-camera congestion, obstruction avoidance, signal priority at junctions, other units' routes. During navigation, if a camera ahead sees heavy traffic, LifeRoute looks for a bypass and re-routes when it is faster.
- **Road-camera AI** (`js/vision.js`, `oracle/liferoute_api.sql`): each camera image or video is read by two AIs. COCO-SSD (TensorFlow.js, in the browser) detects and counts the vehicles; Oracle AI (OCI Generative AI, Meta Llama 4 Scout vision, called through an Oracle Autonomous Database REST endpoint) rates the congestion (free / moderate / heavy / severe), spots blocked roads and explains in one line. Results are cached by image hash and rate-limited. Crews can switch a camera's footage or upload their own photo or video.
- **Civilian drivers: Google Maps extension** (`extension/`): no app to install. Spoken alerts (Chrome text-to-speech) on Google Maps with the number of emergency vehicles approaching, distance and direction. Privacy: no exact emergency positions, destinations or police vehicles are shown. A browser preview of the driver alerts is also available on the site.

## Run the prototype
Open `index.html` through any local web server (or the published site), for example:

```
python -m http.server 8000
```

then go to http://localhost:8000. Needs an internet connection for map tiles (OpenStreetMap), routing (OSRM) and place search (Nominatim).

**Demo:** choose *Emergency services* and press *Sign in* (demo vehicle `AMB-0147` and PIN `2468` are pre-filled). Open the camera panel (camera icon) to see the footage, detected vehicles and the Oracle AI verdict. Pick *Flacq Hospital*, start navigation and press *Demo: camera sees a jam ahead*: the camera switches to jam footage, both AIs analyse it, and the ambulance is re-routed around it. For civilians, install the extension and press *Test it on Google Maps* (or *Test driver alert in Google Maps* during navigation): the alert appears on Google Maps and is spoken.

## Load the extension (Chrome / Edge)
Download and unzip `liferoute-google-maps-extension.zip` → `chrome://extensions` → Developer mode → *Load unpacked* → select the unzipped folder. Live alerts need the LifeRoute site open in another tab (prototype). The pop-up has *Test the voice* and demo alert buttons.

## Prototype limits
Camera footage is a fixed set of real road photos (peak / off-peak) rather than live streams; other emergency units are simulated; signal priority is shown but not connected to real controllers; the live feed passes from the LifeRoute tab to Google Maps through the extension instead of a server; QR codes use a demo signature.

## Credits
Map data © OpenStreetMap contributors · routing by OSRM · place search by Nominatim · icons by Lucide · Leaflet · TensorFlow.js COCO-SSD · Oracle Cloud Infrastructure Generative AI.
Camera footage from Wikimedia Commons, see `images/cams/credits.json` (CC BY / CC BY-SA, authors: pyraniton, Z thomas, Countryball mys123, Chris Heaton, Pauline Eccles, Stephen Craven).
