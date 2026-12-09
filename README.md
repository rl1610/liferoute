# LifeRoute

Smart, AI-assisted emergency routing and traffic awareness for Mauritius.
WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport.

- **Emergency services** (dark mode): secure sign-in with vehicle QR code + PIN, destination, route with the lowest ETA using live road-camera congestion, obstruction avoidance and re-routing, signal priority at junctions, other units' routes, camera AI forecasts.
- **Civilian drivers** (light mode): spoken alerts with the number of emergency vehicles approaching, distance and direction; rerouting suggestion that keeps the emergency path clear. Privacy: no exact emergency positions, destinations or police vehicles are shown.
- **Google Maps extension** (`extension/`): LifeRoute alerts on Google Maps without installing the app.

## Run the prototype
Open `index.html` through any local web server (or the published site), for example:

```
python -m http.server 8000
```

then go to http://localhost:8000. Needs an internet connection for map tiles (OpenStreetMap), routing (OSRM) and place search (Nominatim).

**Demo:** open two windows. In one choose *Emergency services*, sign in with a demo vehicle (e.g. `AMB-0147`, PIN `2468`, or scan its QR code), pick a hospital and start navigation. In the other choose *Civilian driver*: when an emergency vehicle comes towards you, the alert appears and is spoken.

## Load the extension (Chrome / Edge)
`chrome://extensions` → Developer mode → *Load unpacked* → select the `extension` folder. Open Google Maps, then use the extension pop-up's demo buttons.

## Documentation
`docs/LifeRoute_Documentation.md`: introduction, problem statement, aim and objectives, reasons and impact, literature review (to be written), technical design, feasibility study, prototype.

## Prototype limits
Road cameras and other emergency units are simulated; signal priority is shown but not connected to real controllers; the live link between windows uses a browser channel instead of a server; QR codes use a demo signature.

## Credits
Map data © OpenStreetMap contributors · routing by OSRM · place search by Nominatim · icons by Lucide · Leaflet.
