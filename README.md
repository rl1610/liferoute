# LifeRoute

Smart, AI-assisted emergency routing and traffic awareness for Mauritius.
WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport.

- **Emergency services** (dark mode): secure sign-in with vehicle QR code + PIN, destination, route with the lowest ETA using live road-camera congestion, obstruction avoidance and re-routing, signal priority at junctions, other units' routes, camera AI forecasts.
- **Civilian drivers: no app needed.** The Google Maps extension (`extension/`, download `liferoute-google-maps-extension.zip`) shows and speaks alerts on Google Maps: the number of emergency vehicles approaching, distance and direction, with advice to keep left, give way or take another road. Privacy: no exact emergency positions, destinations or police vehicles are shown.

## Run the prototype
Open `index.html` through any local web server (or the published site), for example:

```
python -m http.server 8000
```

then go to http://localhost:8000. Needs an internet connection for map tiles (OpenStreetMap), routing (OSRM) and place search (Nominatim).

**Demo:** choose *Emergency services* and press *Sign in* (demo vehicle `AMB-0147` and PIN `2468` are pre-filled), pick a hospital and start navigation. For civilians, add the extension, keep the LifeRoute tab open and press *Test it on Google Maps* (or, during navigation, *Test driver alert in Google Maps*): Google Maps opens where an emergency vehicle is heading and the alert appears and is spoken.

## Load the extension (Chrome / Edge)
Download and unzip `liferoute-google-maps-extension.zip` → `chrome://extensions` → Developer mode → *Load unpacked* → select the unzipped folder. Live alerts need the LifeRoute site open in another tab (prototype); the pop-up also has demo buttons.

## Prototype limits
Road cameras and other emergency units are simulated; signal priority is shown but not connected to real controllers; the live feed passes from the LifeRoute tab to Google Maps through the extension instead of a server; QR codes use a demo signature.

## Credits
Map data © OpenStreetMap contributors · routing by OSRM · place search by Nominatim · icons by Lucide · Leaflet.
