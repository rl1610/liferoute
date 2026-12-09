# LifeRoute
### Smart, AI-assisted emergency routing and traffic awareness for Mauritius

**WFEO / World Engineering Day Hackathon 2027 · Challenge 3: Smart, Digital and Data-Driven Transport**
Team: _[team name]_ · Members: _[names and roles]_ · Institution: _[institution]_

> **How to read this draft.** Sections marked _[to complete]_ or _[verify]_ need input from the team before submission. Figures labelled "estimate" are planning assumptions, not quotes, and must be presented as such (the hackathon rules ask that AI-assisted material does not overstate feasibility).

---

## 1. Introduction

Every minute counts in an emergency. In Mauritius, ambulances, fire engines and police vehicles share the same roads as a fast-growing private vehicle fleet, much of it concentrated on a few corridors such as the M1 motorway between the north, Port Louis and the Plaines Wilhems towns. At peak times these corridors slow to a crawl, junctions are controlled by fixed-time signals, and drivers often notice an emergency vehicle only when it is already behind them, with little room to move aside.

**LifeRoute** is a data-driven platform that connects three things that today work separately:

1. **Road cameras with on-device AI** that measure congestion and forecast where roads will become congested next, and that detect obstructed roads.
2. **Live GPS of emergency vehicles** (and, with consent, of civilian drivers using the app or the Google Maps extension).
3. **Two purpose-built interfaces**: an *Emergency Services* app that guides crews on the route with the lowest real ETA and requests green lights at junctions ahead, and a *Civilian Driver* experience that warns drivers early (with voice) about how many emergency vehicles are approaching and suggests a route that keeps the emergency path clear.

The result is a coordinated "clear path" for emergency vehicles, built from affordable components and open standards.

## 2. Problem statement

Emergency vehicles in Mauritius lose time in traffic because:

- **Routes are chosen without live traffic data.** Crews rely on experience or generic navigation apps that do not know about congestion forming *now* on a specific road, or about an accident blocking it.
- **Other drivers are warned too late.** Sirens are heard only at short range, inside modern well-insulated cars, often with music playing. Drivers then react suddenly, which is itself a safety risk.
- **Junctions do not know an emergency vehicle is coming.** Fixed-time signals force crews to cross on red, one of the most dangerous moments of an emergency run.
- **Several units can converge on the same roads** (for example an ambulance and a fire engine to the same incident) without seeing each other's routes.
- **Obstructions are not shared quickly** between road authorities, crews and the public.

**Problem in one sentence:** emergency vehicles in Mauritius lack a shared, real-time picture of the road network, and civilian drivers lack early, clear warnings, so critical minutes are lost and the risk of collisions rises during emergency runs.

## 3. Aim and objectives

**Aim.** Reduce emergency-vehicle travel times and the risks of emergency runs in Mauritius by giving crews the fastest real-time route and giving civilian drivers early, clear guidance to make way.

**Objectives (measurable in a pilot):**

| # | Objective | Indicator (pilot target, to validate) |
|---|---|---|
| O1 | Detect congestion and forecast short-term congestion from road cameras with on-device AI | Congestion level per camera every ≤ 30 s; forecast of congestion 30 min ahead |
| O2 | Track emergency vehicles by GPS in real time | Position updates every 1–5 s with ≥ 95 % availability |
| O3 | Authenticate emergency drivers securely | Two-factor sign-in (signed vehicle QR code + driver PIN), session per shift |
| O4 | Route emergency vehicles on the lowest-ETA path, avoiding obstructed roads | ETA computed from live camera data; automatic re-routing when an obstruction appears |
| O5 | Give emergency vehicles priority at signalised junctions | Green-light request sent to junctions ahead on the route |
| O6 | Warn civilian drivers early, with audio, including the number of vehicles approaching | Alert at ≥ 700 m (warning ≤ 2.5 km), spoken and visual |
| O7 | Suggest alternative routes to civilians that keep the emergency path clear | Reroute offered when a driver's route overlaps an active emergency corridor |
| O8 | Reach drivers who will not install an app | Alerts on Google Maps through a browser extension; SMS/cell broadcast fallback (future) |

## 4. Reasons and impact

**Why this matters in Mauritius (sources in §10; verify figures before submission):**

- **A growing vehicle fleet on limited roads.** Statistics Mauritius reports **746,961 registered vehicles at the end of December 2025**, up from 710,605 at the end of 2024 (+5.1 % in one year), for an island of about 2,040 km².
- **Congestion is costly.** Published estimates vary in date and method: congestion was estimated at about **Rs 1.2 bn (≈1.1 % of GDP) by 2002**; a 2013 study cited by the Road Safety Observatory put it at around **Rs 4 bn per year**. An IMF working paper estimated the marginal congestion cost at **Rs 12 per km for peak driving in Port Louis**.
- **Emergency outcomes are time-critical** for cardiac arrest, stroke, major trauma and fires. _[Literature review: add evidence on how response time affects survival, and any Mauritian SAMU / Fire and Rescue response-time data.]_

**Expected impact:**

- **Social / safety:** faster arrival of ambulances and fire crews; fewer dangerous red-light crossings; calmer, earlier reactions from civilian drivers; better coordination between services (SAMU, Mauritius Fire and Rescue Service, Mauritius Police Force).
- **Economic:** fewer minutes lost per emergency run; less secondary congestion caused by sudden manoeuvres; reuse of the same camera data for everyday traffic management.
- **Environmental:** smoother traffic around emergency corridors and less stop-start driving; the camera data also supports later adaptive signal control.
- **Inclusiveness:** works on any smartphone; alerts are spoken as well as shown; civilians can be reached without installing an app; the design system uses high contrast, large touch targets (≥ 48 px) and respects reduced-motion settings.

**SDGs:** SDG 9 (Industry, Innovation and Infrastructure) is the challenge's focus; LifeRoute also supports SDG 3 (Good Health and Well-being, through faster emergency care) and SDG 11 (Sustainable Cities and Communities, target 11.2 on safe transport systems).

## 5. Literature review _[to be written by Joandy]_

Suggested structure, so the review feeds directly into the design choices:

1. **Emergency response time and outcomes**: evidence linking minutes saved to survival (cardiac arrest, trauma, fires).
2. **Emergency vehicle routing**: shortest-path vs. live-traffic routing; dynamic re-routing.
3. **Signal pre-emption and transit/emergency priority**: how priority systems work and their measured effects; standards (e.g. NTCIP 1211 for signal control priority).
4. **Camera-based traffic sensing with AI**: vehicle detection and tracking at the edge; congestion estimation and short-term forecasting.
5. **Driver alerting**: in-vehicle and smartphone warnings about approaching emergency vehicles; connected-vehicle messages (e.g. ETSI C-ITS DENM/CAM, SAE J2735).
6. **Privacy, security and equity** in intelligent transport systems.
7. **Context in Mauritius**: traffic data, road network, current emergency services organisation, any Mauritian studies.
8. **Gap**: what existing systems do not do together, and how LifeRoute fills that gap.

## 6. Technical design

### 6.1 System overview

```
 ┌──────────────── Edge ────────────────┐        ┌──────────────────── LifeRoute cloud ────────────────────┐
 │ Road camera + AI unit                │ counts │  Ingest (MQTT over TLS)                                 │
 │  · vehicle detection & tracking      ├───────►│  Traffic state service ── congestion + 30-min forecast  │
 │  · speed, occupancy, obstruction     │ (no    │  Obstruction service  ── camera + crew + authority      │
 └──────────────────────────────────────┘ video) │  Routing engine (OSM road graph, live edge costs)       │
                                                 │  Signal-priority gateway ──► junction controllers        │
 ┌─ Emergency vehicle ──────────────────┐  GPS   │  Alert service (geofenced, anonymised)                  │
 │ Tablet / phone app + GPS             ├───────►│  Identity & access (vehicle keys, driver PIN, roles)    │
 │ (Emergency Services interface)       │◄───────┤  Audit log                                              │
 └──────────────────────────────────────┘ route  └──────────┬──────────────────────┬──────────────────────┘
                                                            │ alerts               │ alerts
                                          ┌─────────────────▼───┐     ┌────────────▼─────────────────────┐
                                          │ Civilian app        │     │ Google Maps browser extension    │
                                          │ (Civilian interface)│     │ (+ SMS / cell broadcast, future) │
                                          └─────────────────────┘     └──────────────────────────────────┘
```

### 6.2 Components

**A. AI road cameras (edge).** IP cameras at key junctions and motorway sections, each with a small edge-AI computer (for example an NVIDIA Jetson Orin Nano or a Google Coral-class accelerator) running a vehicle-detection and tracking model (YOLO-class detector + multi-object tracker). Every 10–30 s the unit sends only aggregated numbers: vehicle count per minute, average speed, lane occupancy, queue length, and an obstruction flag (vehicles stopped in a live lane). **No video leaves the camera**, which protects privacy and keeps bandwidth low (a few kB per message, workable on 4G).

**B. Congestion forecasting.** On the server, a forecasting model (gradient-boosted trees or a small LSTM, trained on historical camera counts, time of day, day of week, weather and events) outputs, for each road section, the current level (free, moderate, heavy, severe) and the **probability of congestion in the next 30 minutes**. In the prototype this is represented by a logistic model with the same inputs (occupancy, trend, time-of-day demand).

**C. GPS tracking.** Emergency vehicles report position, speed and heading every 1–5 s from the crew tablet/phone (or a fixed GNSS tracker). Civilian positions are used only on the driver's own device or, for the alert service, as coarse, short-lived locations that are not stored.

**D. Routing engine.** Built on the open OpenStreetMap road graph for Mauritius (e.g. OSRM or Valhalla, both open source). Each road edge's travel time is adjusted with live congestion from the nearest cameras. Obstructed edges are removed. For emergency vehicles, congestion delay is reduced to reflect yielding traffic and signal priority (prototype: 55 % of the delay removed, to be calibrated with pilot GPS data). The engine returns the route with the **lowest ETA** plus alternatives, and re-routes automatically when an obstruction appears on the remaining route.

**E. Signal priority.** For each junction on the route, the gateway sends a priority request about 300–400 m before arrival, and a release after the vehicle has passed. Integration depends on the existing controllers (to be surveyed with the traffic authority): a standards-based interface (e.g. NTCIP 1211 signal control and prioritisation) where controllers support it, or a retrofitted priority input on the controller cabinet. Safety rule: priority never overrides the controller's own safety logic (minimum greens, all-red clearance, pedestrian phases).

**F. Alert service (civilians).** For each active emergency route the server computes a moving geofence ahead of the vehicle. Drivers whose position or upcoming route falls inside it receive: the **number of emergency vehicles approaching**, a rough distance band and direction (behind/ahead/left/right), and advice ("keep left and give way", Mauritius drives on the left). Alerts are visual and **spoken**. If a driver's route overlaps an emergency corridor, the routing engine proposes an **alternative route** that avoids it.

**G. Two interfaces** (see the LifeRoute Design System):
- *Emergency Services* (dark mode, Midnight Navy / Teal): secure sign-in, destination, lowest-ETA route drawn as an outlined teal priority corridor, alternatives, other units' routes, junctions with priority, road-camera forecasts, obstruction reporting, turn-by-turn guidance.
- *Civilian Driver* (light mode, Off-white / Royal Blue): destination and route, emergency alerts with count and voice, rerouting suggestion, obstruction warnings.

**H. Google Maps extension.** A browser extension that overlays LifeRoute alerts on Google Maps, so drivers who use Google Maps do not need to install another app. _Feasibility note:_ an extension works for Google Maps in a desktop browser; Google does not allow third parties to inject content into the Google Maps mobile app, so for phones the realistic routes are (1) a partnership/data feed to Google or Waze (Waze for Cities programme), (2) SMS or cell broadcast from mobile operators, and (3) the light LifeRoute web app (no install needed).

### 6.3 Security and privacy (data governance)

- **Driver authentication (two factors):** each vehicle carries a QR code signed by the dispatch centre (ECDSA in production; the prototype uses a demo signature), plus a personal driver PIN checked on the server. Wrong PINs lock sign-in temporarily; sessions last one shift; all access is logged.
- **Transport security:** TLS for all links; MQTT with client certificates for cameras; role-based access (dispatch, crew, authority, public).
- **Privacy by design:** no video leaves cameras; civilians never see exact emergency-vehicle positions, destinations, or any police vehicle (only count, distance band and direction); civilian locations are not stored; data retention limits; compliance with the **Mauritius Data Protection Act 2017** _[verify]_.
- **Resilience:** cameras keep working offline and buffer data; the app keeps the last route and switches to on-device routing if the network drops; signal priority fails safe (normal operation).
- **Human oversight and fairness:** dispatchers can see and override routes; the forecast model is checked for bias across regions (urban and rural roads) so that rural areas are not under-served.

### 6.4 Interoperability and standards

OpenStreetMap road data; ISO 14813 ITS reference architecture concepts; NTCIP 1211 for signal priority; ETSI C-ITS (CAM/DENM) and SAE J2735 message sets as the path to connected vehicles; open APIs (REST/WebSocket, MQTT) so that dispatch systems, the traffic authority and map providers can connect without creating a new silo.

## 7. Feasibility study

### 7.1 Technical feasibility

- **Proven building blocks:** edge vehicle detection, GPS tracking, open-source routing on OpenStreetMap, push notifications and text-to-speech are mature and widely deployed.
- **Prototype evidence:** the LifeRoute prototype already computes real routes on the Mauritius road network, adjusts them with (simulated) camera data, re-routes around obstructions, shares live positions between units, and delivers spoken alerts with vehicle counts to civilians (§8).
- **Main technical risks:** integration with existing signal controllers (survey needed); GPS accuracy in dense areas (mitigated by map-matching); camera placement and lighting/weather robustness (mitigated by model training on local footage, infrared cameras); connectivity (edge processing, offline modes).

### 7.2 Estimated costs (planning estimates, to validate with suppliers and authorities)

Pilot: **M1 corridor Port Louis – Réduit – Plaines Wilhems**, ~12 camera sites, ~20 emergency vehicles, ~10 priority junctions, 12 months.

| Item | Unit estimate (USD) | Qty | Pilot estimate (USD) |
|---|---|---|---|
| Camera + edge-AI unit + enclosure + 4G (per site) | 1,500 – 3,000 | 12 | 18,000 – 36,000 |
| Installation, power, mounting (per site) | 500 – 1,500 | 12 | 6,000 – 18,000 |
| Tablet / rugged phone + mount for emergency vehicles | 300 – 600 | 20 | 6,000 – 12,000 |
| Signal-priority integration (per junction, depends on controller) | 1,000 – 5,000 | 10 | 10,000 – 50,000 |
| Cloud hosting, maps, notifications (per month) | 300 – 800 | 12 | 3,600 – 9,600 |
| Mobile data (cameras + vehicles, per month) | 150 – 300 | 12 | 1,800 – 3,600 |
| Software development, model training, testing (team) | — | — | _[estimate with team]_ |
| **Total hardware + services (excl. development)** | | | **≈ 45,000 – 130,000** |

Affordability levers: open-source software (OSRM/Valhalla, OpenStreetMap, open AI models), reuse of existing cameras where possible, smartphones instead of dedicated in-vehicle hardware, edge processing to keep data costs low.

### 7.3 Maintenance

- **Cameras:** quarterly cleaning/inspection; remote health monitoring (heartbeat, image-quality checks); model updates over the air; spare units (~10 %).
- **Software:** security patches; monthly map updates from OpenStreetMap; quarterly re-training/validation of the forecasting model with new data.
- **Operations:** a small operations team (or the traffic authority's control room) to monitor alerts, obstructions and system health; annual security audit.

### 7.4 Practical implementation

| Phase | Duration | Content |
|---|---|---|
| 0. Partnerships | 2–3 months | MoU with the traffic authority, SAMU, Fire and Rescue, Police; data-protection assessment; junction survey |
| 1. Pilot | 6–12 months | M1 corridor cameras, 20 vehicles, emergency app, civilian app + extension; measure travel-time savings vs. baseline |
| 2. Scale-up | 12–24 months | Main towns and A-roads; dispatch-system integration; SMS / cell broadcast alerts; Waze/Google data partnership |
| 3. National | 24+ months | Island-wide coverage incl. Rodrigues; adaptive signal control using the same camera data |

**Stakeholders:** Ministry of Land Transport / Traffic Management and Road Safety Unit _[verify names]_, Road Development Authority, Ministry of Health (SAMU), Mauritius Fire and Rescue Service, Mauritius Police Force, mobile operators, municipal and district councils, the public.

### 7.5 Risks and mitigations

| Risk | Mitigation |
|---|---|
| Signal controllers cannot accept priority requests | Start with alerts + routing (value without signals); retrofit priority inputs at key junctions |
| Low civilian adoption | No-install options: extension, web app, SMS/cell broadcast; public awareness campaign |
| Misuse of emergency mode | Signed vehicle codes + PIN + audit logs; dispatch must activate a run |
| Privacy concerns | No video upload, anonymised alerts, no storage of civilian locations, Data Protection Act compliance |
| Model errors / bias | Human oversight in dispatch; monitoring of forecast accuracy per region; conservative defaults |

## 8. Small prototype

**What it is:** a working, mobile-first web app (runs in any browser, no install) plus a Google Maps browser-extension prototype.

**What it demonstrates (requirement → prototype):**

| Requirement | In the prototype |
|---|---|
| Road cameras + AI congestion level and probability of congestion | 12 simulated AI cameras on real Mauritius roads; live level, speed, vehicles/min and **probability of congestion in 30 min** (camera panel; demo time-of-day slider) |
| GPS tracking of emergency and other vehicles | Live positions of the crew's vehicle, other emergency units and the civilian car (device GPS when in Mauritius, otherwise simulated drive) |
| Secure authentication of emergency drivers | Vehicle ID by **QR code scan** (camera) or typed, plus driver PIN; hashed PIN check, lock-out after 5 wrong attempts, shift-length session |
| Route with the lowest ETA | Real road routes from OSRM (OpenStreetMap), re-scored with live camera congestion and emergency priority; alternatives shown |
| Identification of obstructed roads | Obstructions from cameras, authority and crews; blocked routes are avoided; crews can **report** an obstruction, shared instantly with all units and drivers; automatic re-routing |
| Audio notifications with number of vehicles | Civilian alerts **spoken** and shown: "Two emergency vehicles approaching, about 800 metres behind you…" |
| Signal priority at intersections | Junctions on the route request priority green ~400 m ahead (shown on the map and counted) |
| Two different interfaces | Emergency (dark) and Civilian (light) interfaces following the LifeRoute Design System |
| Emergency: ID with QR, destination, see each other's routes | Yes: QR sign-in, destination search/quick picks (hospitals, incidents), other units' routes on the map |
| Civilian: alerts + number, rerouting suggestion | Yes: alert banner + voice with count; **Accept Alternative Route** |
| Google Maps extension | Chrome extension showing LifeRoute alerts (with voice) on Google Maps (demo trigger) |

**Honest limits of the prototype:** camera data and other units are simulated; signal priority is shown, not connected to real controllers; the live link between windows uses a browser channel instead of a server; the QR signature uses a demo secret.

**Demo script for the 5-minute video:**
1. Open the app in two windows: one *Emergency services*, one *Civilian driver*.
2. Emergency: scan a demo QR code, enter PIN 2468, choose Victoria Hospital; show the teal priority corridor, ETA, alternatives, junctions, camera forecasts.
3. Report an obstruction; show the automatic re-route.
4. Start Emergency Navigation; switch to the civilian window placed on the route: the alert appears and is spoken with the number of vehicles; accept the alternative route.
5. Show the Google Maps extension alert.
6. Close with the impact and the pilot plan.

## 9. How LifeRoute meets the judging criteria

| Criterion (weight) | Where it is addressed |
|---|---|
| Innovation and creativity (15 %) | One platform joining edge-AI cameras, priority routing, signal priority and anonymised civilian alerts with vehicle counts; no-install Google Maps extension |
| Engineering design and technical quality (20 %) | §6 architecture, components, security, standards |
| Technical feasibility and practical implementation (20 %) | §7.1, §7.4, §7.5; working prototype |
| Affordability and sustainability (15 %) | §7.2–7.3; open-source stack; edge processing; reuse of cameras |
| Inclusiveness, scalability and societal impact (20 %) | §4, accessibility, no-install options, phased national scale-up incl. Rodrigues |
| Prototype functionality and demonstration (10 %) | §8 |

## 10. References _[check each before submission; add the literature review sources]_

- Statistics Mauritius (2026). *Economic and Social Indicators: Road Transport and Road Traffic Accidents, Year 2025.* https://statsmauritius.govmu.org/Documents/Statistics/ESI/2026/EI1917/RT_RTA_Yr25_270326.pdf
- Road Safety Observatory (Mauritius). *Road traffic death and injuries: the shadow to GDP and welfare in Mauritius* (cites Dorsamy & Puchooa, 2013). https://landtransport.govmu.org/Lists/DocumentsLinks/Attachments/52/K530%20Report%20-%20Road%20Traffic%20Death%20and%20Injuries%20The%20Shadow%20to%20GDP%20and%20Welfare%20in%20Mauritius.pdf
- *Transport practice and policy in Mauritius*, Journal of Transport Geography. https://www.sciencedirect.com/science/article/abs/pii/S0966692303000218
- IMF Working Paper WP/11/124, *Reforming the Tax System to Promote Environmental Objectives: An Application to Mauritius.* http://ledsgp.org/app/uploads/2016/05/Reforming-the-tax-system-to-promote-environmental-objectives-An-application-to-Mauritius.pdf
- WFEO / World Engineering Day Hackathon 2027, Challenge 3. https://worldengineeringday.net/hackathon/2027-challenge-3/
- OpenStreetMap contributors; OSRM (Open Source Routing Machine). https://project-osrm.org
- NTCIP 1211 (Signal Control and Prioritization); ISO 14813 (ITS reference architecture); ETSI C-ITS; SAE J2735. _[add exact editions]_
