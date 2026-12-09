/*
 * LifeRoute prototype data for Mauritius.
 * Coordinates are approximate (prototype only). Routing snaps them to the
 * nearest road, so small offsets do not matter.
 */
window.LR = window.LR || {};

LR.data = {
  // Default view: central Mauritius (Port Louis - Plaines Wilhems corridor)
  centre: [-20.215, 57.52],
  zoom: 11,

  // Destinations offered to emergency crews (public hospitals + a few incident points)
  hospitals: [
    { id: 'jeetoo', name: 'Dr A. G. Jeetoo Hospital', area: 'Port Louis', lat: -20.1626, lng: 57.5030 },
    { id: 'victoria', name: 'Victoria Hospital', area: 'Candos, Quatre Bornes', lat: -20.2617, lng: 57.4846 },
    { id: 'ssrn', name: 'SSRN Hospital', area: 'Pamplemousses', lat: -20.1060, lng: 57.5730 },
    { id: 'flacq', name: 'Flacq Hospital', area: 'Centre de Flacq', lat: -20.1893, lng: 57.7177 },
    { id: 'jnh', name: 'Jawaharlal Nehru Hospital', area: 'Rose Belle', lat: -20.3995, lng: 57.5960 },
  ],

  incidents: [
    { id: 'inc-ebene', name: 'Road traffic collision', area: 'Ebène, Cybercity', lat: -20.2440, lng: 57.4885 },
    { id: 'inc-curepipe', name: 'Medical emergency', area: 'Curepipe town centre', lat: -20.3163, lng: 57.5256 },
    { id: 'inc-grandbaie', name: 'Fire alarm', area: 'Grand Baie', lat: -20.0127, lng: 57.5806 },
  ],

  // Where an emergency vehicle can start from (approximate town centres)
  starts: [
    { id: 'portlouis', name: 'Port Louis', lat: -20.1650, lng: 57.5050 },
    { id: 'rosehill', name: 'Rose Hill', lat: -20.2390, lng: 57.4690 },
    { id: 'quatrebornes', name: 'Quatre Bornes', lat: -20.2650, lng: 57.4790 },
    { id: 'curepipe', name: 'Curepipe', lat: -20.3163, lng: 57.5256 },
    { id: 'pamplemousses', name: 'Pamplemousses', lat: -20.1060, lng: 57.5730 },
    { id: 'grandbaie', name: 'Grand Baie', lat: -20.0127, lng: 57.5806 },
    { id: 'flacq', name: 'Centre de Flacq', lat: -20.1893, lng: 57.7177 },
    { id: 'mahebourg', name: 'Mahébourg', lat: -20.4081, lng: 57.7000 },
  ],

  // Civilian quick destinations
  places: [
    { id: 'caudan', name: 'Caudan Waterfront', area: 'Port Louis', lat: -20.1615, lng: 57.4975 },
    { id: 'bagatelle', name: 'Bagatelle Mall', area: 'Moka', lat: -20.2245, lng: 57.4990 },
    { id: 'uom', name: 'University of Mauritius', area: 'Réduit', lat: -20.2338, lng: 57.4975 },
    { id: 'curepipe', name: 'Curepipe', area: 'Plaines Wilhems', lat: -20.3163, lng: 57.5256 },
    { id: 'grandbaie', name: 'Grand Baie', area: 'Rivière du Rempart', lat: -20.0127, lng: 57.5806 },
  ],

  // Road cameras with on-device AI (simulated feed). base = typical peak load 0..1
  cameras: [
    { id: 'CAM-01', name: 'M1 · Port Louis entrance', lat: -20.1700, lng: 57.4985, base: 0.85 },
    { id: 'CAM-02', name: 'M1 · Pailles roundabout', lat: -20.1905, lng: 57.4925, base: 0.80 },
    { id: 'CAM-03', name: 'M1 · Bell Village', lat: -20.1775, lng: 57.4960, base: 0.75 },
    { id: 'CAM-04', name: 'M1 · Réduit / Ebène', lat: -20.2395, lng: 57.4890, base: 0.70 },
    { id: 'CAM-05', name: 'Royal Road · Rose Hill', lat: -20.2385, lng: 57.4700, base: 0.72 },
    { id: 'CAM-06', name: 'St Jean Road · Quatre Bornes', lat: -20.2580, lng: 57.4790, base: 0.68 },
    { id: 'CAM-07', name: 'Phoenix roundabout', lat: -20.2835, lng: 57.5085, base: 0.65 },
    { id: 'CAM-08', name: 'Curepipe · Royal Road', lat: -20.3150, lng: 57.5230, base: 0.55 },
    { id: 'CAM-09', name: 'M2 · Terre Rouge', lat: -20.1250, lng: 57.5330, base: 0.62 },
    { id: 'CAM-10', name: 'M2 · Pamplemousses', lat: -20.1080, lng: 57.5650, base: 0.45 },
    { id: 'CAM-11', name: 'A1 · Moka / Saint Pierre', lat: -20.2290, lng: 57.5300, base: 0.50 },
    { id: 'CAM-12', name: 'B28 · Flacq approach', lat: -20.1880, lng: 57.7050, base: 0.35 },
  ],

  // Obstructions: detected by cameras (AI) or reported by crews
  obstructions: [
    { id: 'OBS-1', type: 'accident', label: 'Collision blocking 2 lanes', lat: -20.1775, lng: 57.4962, source: 'CAM-03 (AI)' },
    { id: 'OBS-2', type: 'roadworks', label: 'Roadworks · lane closed', lat: -20.2270, lng: 57.4655, source: 'Road Development Authority' },
    { id: 'OBS-3', type: 'flooding', label: 'Flooded road', lat: -20.2905, lng: 57.4990, source: 'Crew report' },
  ],

  // Demo emergency vehicles (credentials are for the prototype only)
  fleet: [
    { id: 'AMB-0147', service: 'SAMU ambulance', kind: 'ambulance', pinHash: '', start: [-20.1650, 57.5050], dest: null },
    { id: 'AMB-0210', service: 'SAMU ambulance', kind: 'ambulance', pinHash: '', start: [-20.3050, 57.5150], dest: 'jeetoo' },
    { id: 'FIRE-0032', service: 'Fire and Rescue Service', kind: 'fire', pinHash: '', start: [-20.2420, 57.4710], dest: 'inc-ebene' },
    { id: 'POL-0581', service: 'Police', kind: 'police', pinHash: '', start: [-20.1300, 57.5300], dest: 'victoria' },
  ],

  // Demo sign-in: every demo vehicle uses PIN 2468 (hashed in auth.js)
  demoPin: '2468',
};
