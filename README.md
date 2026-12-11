# LifeRoute

Smart, AI-assisted emergency routing and traffic awareness for Mauritius.
WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport.

- **Emergency services** (dark mode): secure sign-in (vehicle QR + PIN, checked on the server), destination, route with the lowest ETA, live traffic shown on the route (from the road cameras), obstruction avoidance, signal priority at junctions, other units' routes. While driving, if traffic ahead gets worse (a camera sees a jam, or traffic changes), LifeRoute suggests a faster route; the crew taps *Take faster route* or *Keep my route*.
- **Road-camera AI** (`js/vision.js`, `oracle/liferoute_api.sql`): each camera image or video is read by two AIs. COCO-SSD (TensorFlow.js, in the browser) detects and counts the vehicles; Oracle AI (OCI Generative AI, Meta Llama 4 Scout vision, called through an Oracle Autonomous Database REST endpoint) rates the congestion (free / moderate / heavy / severe), spots blocked roads and explains in one line. Results are cached by image hash and rate-limited. Crews can switch a camera's footage or upload their own photo or video.
- **Civilian drivers: Google Maps extension** (`extension/`, download `liferoute-google-maps-extension.zip`): no app. Drivers get directions on Google Maps as usual (the extension also uses their location). From the LifeRoute live service it knows each emergency vehicle's route for the next ~30 minutes, its average speed (traffic included) and the camera traffic along it. It predicts where the vehicle and the driver will each be (the driver moving at Google's expected speed, or their real speed) and alerts only if they will meet: catching up, coming the other way, or reaching them where they are. Drivers are warned up to 30 minutes ahead (40 in heavy traffic, with "start making a clear lane"); the alert counts down (voice at 30, 20, 15, 10, 5, 3, 2 and 1 minutes, then "very close"). Only vehicles that will meet the driver are shown on their Google Maps map: an ambulance icon moving along its route with its minutes, pinned to the map edge if off-screen, until it has gone past ("The ambulance has passed"). Police vehicles, unit IDs and destinations are never sent to drivers.
- **Android phones: free spoken alerts, no app** (`phone.html`, `sw.js`, `oracle/liferoute_phone.sql`): the driver opens the phone page in Chrome and turns alerts on (web push). Every 10 s the Oracle database checks the live emergency vehicles against the driver's live position with the same meeting prediction as the extension, and sends a free push through the browser's push service. With Chrome closed the phone rings, vibrates and shows the alert. With **voice alerts** on (tapped before driving), the page keeps a near-silent audio loop playing so Android keeps it running with the screen locked or Google Maps in front, and speaks every alert with recorded voice clips (`audio/voice/`, joined into one sentence: "Attention. Ambulance. Coming your way, it will reach you in about 3 minutes. Keep left, and give way…"); the notification is then silent so the voice is heard clearly. (Android Chrome no longer lets users pick a notification sound per website, so the voice cannot come from the notification itself.) Push messages carry no content (the phone fetches the text), so no encryption keys are needed; the sender (VAPID) tokens are signed in advance on the developer's computer (`oracle/tools/`), the private key never leaves it.
- **Demo ambulance for presentations** (phone page, "Demo: send an ambulance to me"): with a single phone, the presenter chooses 2, 3, 5 or 10 minutes and the server sends a demo ambulance along a real road route (OSRM) from a few km away, through the phone's position and on past it. A 2-second Oracle job moves it and publishes it like a real crew, so the phone gets every alert (minutes, very close, passed) and the ambulance also appears on the LifeRoute website and in the Google Maps extension. The demo unit cannot be signed in to.
- **Live service** (`oracle/liferoute_live.sql`, Oracle Autonomous Database + ORDS REST): crew sign-in (PIN checked on the server as a salted SHA-256 hash, lockout, 8-hour token), emergency vehicles send position + route ahead every 2 s, every phone polls the live list, shared obstruction reports. This is what lets an ambulance on one phone warn a driver on another phone.

## Run the prototype
Open `index.html` through any local web server (or the published site), for example:

```
python -m http.server 8000
```

then go to http://localhost:8000. Needs an internet connection for map tiles (OpenStreetMap), routing (OSRM) and place search (Nominatim).

**Demo:** load the extension (unzip → `chrome://extensions` → Developer mode → *Load unpacked*). Start an ambulance on the site (*Emergency services* → *Sign in* → *Victoria Hospital* → *Start Emergency Navigation*). Then on Google Maps get directions from Pailles to Bagatelle Mall (or press *Open Google Maps* on the start screen): the alert and radar appear and are read out as the ambulance comes down the M1.

**Faster-route suggestion:** sign in, choose *Flacq Hospital*, start navigation and press *Demo: camera sees a jam ahead*. The camera's footage switches to a real jam photo, both AIs analyse it, and a faster route is suggested.

## In production: nothing for drivers to install or open

The prototype reaches drivers through the LifeRoute phone page (Android, Chrome: no app, but opened once) and a Google Maps extension (desktop). Only Google can show content inside the Google Maps app, and only the mobile operators can alert a phone that has nothing installed, so in service LifeRoute would use those channels:

- **Cell Broadcast emergency alerts** (agreement with Mauritius Telecom, Emtel and the authorities): LifeRoute already computes where an emergency vehicle will meet traffic; it would send a geo-targeted alert ("Ambulance approaching on Royal Road: keep left and give way") to phones along that corridor. Cell Broadcast needs no app, phone number or sign-up, sounds with the screen locked and Google Maps closed, and Android can read it aloud.
- **Safe City traffic cameras** (agreement with the Mauritius Police Force and Mauritius Telecom): the AI traffic recognition would analyse the Safe City road cameras (about 300 traffic cameras planned) instead of the prototype's sample photos, so congestion and blocked roads on the emergency route are detected live.
- **Waze for Cities** (Google's data-sharing programme for public agencies): LifeRoute would report the emergency route and lane closures as live incidents, so drivers see them in Waze.

None of these can be demonstrated without those agreements; the phone page shows the same alerts today.

## Prototype limits
Camera footage is a fixed set of real road photos (peak / off-peak) rather than live streams; other emergency units are simulated; signal priority is shown but not connected to real controllers; phones poll the live service every 2 s (production would push over WebSocket); the extension runs in desktop Chrome/Edge (mobile browsers and the Google Maps app do not support extensions); on a computer the driver's position is the start of their directions (or their location if Google Maps already has it); the driver's route is recomputed with OSRM from the Google Maps waypoints; QR codes use a demo signature.

## Credits
Map data © OpenStreetMap contributors · routing by OSRM · place search by Nominatim · icons by Lucide · Leaflet · TensorFlow.js COCO-SSD · Oracle Cloud Infrastructure Generative AI.
Camera footage from Wikimedia Commons, see `images/cams/credits.json` (CC BY / CC BY-SA, authors: pyraniton, Z thomas, Countryball mys123, Chris Heaton, Pauline Eccles, Stephen Craven).
