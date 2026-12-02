// WireClaude cockpit: review what Claude Code sends to Claude from a flight-simulator cockpit.
// The game shares no code with the swipe page; both read the same server data.
import * as THREE from "three";
import {C, loadFonts} from "./display.js";
import {kindOf, isError, target, KINDS} from "./doc.js";
import {ReviewDisplay} from "./review.js";
import {Eicas, NavDisplay, Standby, messages} from "./instruments.js";
import {Fms, FMS_KEYS} from "./fms.js";
import {SideDisplay, AccessStrip} from "./side.js";
import {MapDisplay, loadAtlas, loadShapes, capitals} from "./map.js";
import {World, ROUTES, directRoute, destPoint, bearingOf, distanceOf, FINAL, ROLLOUT} from "./world.js";
import {Cabin, cabinEnvironment} from "./cabin.js";
import {Hud} from "./hud.js";

const post = async (path, body) => {
  const r = await fetch(path, {method: "POST", body: JSON.stringify(body)});
  if (!r.ok) throw new Error("server answered " + r.status);
  return r.json();
};
const get = async path => (await fetch(path)).json();

await loadFonts();

// ---- renderer, scene, aircraft ----
const renderer = new THREE.WebGLRenderer({antialias: true, logarithmicDepthBuffer: true});
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.autoClear = false;
document.body.append(renderer.domElement);
renderer.domElement.tabIndex = 0;

const scene = new THREE.Scene(), aircraft = new THREE.Group();
scene.add(aircraft);
const camera = new THREE.PerspectiveCamera(66, 1, 0.02, 1.5e6);  // shows the overhead strip and the yoke from the seat  // far enough for the map to the horizon at cruise
aircraft.add(camera);
const world = new World(scene, aircraft);
const hud = new Hud();
// Cabin lighting: reflections and soft light from a small room model, plus a warm dome light overhead.
scene.environment = cabinEnvironment(renderer);
const dome = new THREE.PointLight("#ffe2b8", 1.6, 4, 2);
dome.position.set(0, 1.75, 0.3);
aircraft.add(dome);
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---- displays and cabin ----
const displays = {
  review: new ReviewDisplay(), eicas: new Eicas(), nd: new NavDisplay(), standby: new Standby(), side: new SideDisplay(), map: new MapDisplay(), strip: new AccessStrip(),
  fms: new Fms(async (page, text) => page === "explain"
    ? (await post("/style", {style: text})).style
    : (await post("/watchlist", {watchlist: text})).watchlist),
};
const review = displays.review;
const cabin = new Cabin(aircraft, displays, {
  reviewKeys: [0, 1, 2, 3, 4].map(i => () => review.softKey(i, toggleZoom)),
  sideKeys: [0, 1, 2, 3, 4].map(i => () => displays.side.softKey(i)),
  fmsKeys: FMS_KEYS,
  checks: () => post("/pause", {paused: !state.paused}).then(poll),
  hold: () => post("/bash-before", {on: !state.bash_before}).then(poll),
  block: () => decide(false),
  trust: () => decide(true, true),
  send: () => decide(true),
  original: () => decide(true, false, true),
  fms: () => setView(view === "fms" ? "panel" : "fms"),
  side: () => setView(view === "side" ? "panel" : "side"),
  zoom: () => toggleZoom(),
  restart: () => restartFlight(),
  ovhd: () => setView(view === "overhead" ? "panel" : "overhead"),
  classic:() => { location.href = "/"; },
});
const B = cabin.b;

// ---- camera views: the pilot's seat, or close in front of a display ----
const VIEWS = {
  panel: {eye: new THREE.Vector3(0, 1.2, 0.15), look: new THREE.Vector3(0, 0.84, -0.9)},
  zoom: {mesh: cabin.mounts.review, w: 0.7, h: 0.53, down: 0.02},
  fms: {mesh: cabin.mounts.fmsUnit, w: 0.21, h: 0.3, down: 0.03},
  side: {mesh: cabin.mounts.side, w: 0.36, h: 0.47, down: 0.026},
  map: {mesh: cabin.mounts.map, w: 0.24, h: 0.32, down: 0},
  overhead: {mesh: cabin.mounts.strip, w: 1.66, h: 0.12, down: 0},
};
let view = "panel", from = null, to = null, blend = 1, routeChosen = false;
function pose(name) {
  const v = VIEWS[name], m = new THREE.Matrix4();
  if (v.eye) return {pos: v.eye.clone(), near: 0.02, quat: new THREE.Quaternion().setFromRotationMatrix(m.lookAt(v.eye, v.look, new THREE.Vector3(0, 1, 0)))};
  // In front of the object, far enough to fit it on screen, in aircraft space.
  v.mesh.updateWorldMatrix(true, false);
  const inv = new THREE.Matrix4().copy(aircraft.matrixWorld).invert(), local = new THREE.Matrix4().multiplyMatrices(inv, v.mesh.matrixWorld);
  const center = new THREE.Vector3(0, -v.down, 0).applyMatrix4(local);
  const normal = new THREE.Vector3(0, 0, 1).transformDirection(local), up = new THREE.Vector3(0, 1, 0).transformDirection(local);
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dist = Math.max(v.h / (2 * t), v.w / (2 * t * camera.aspect)) * 1.04;
  const eye = center.clone().addScaledVector(normal, dist);
  // On a narrow window the camera stands further back, behind parts of the cabin such as the FMS;
  // the near plane just in front of the display cuts those away, so nothing covers the display.
  return {pos: eye, near: Math.max(0.02, dist - 0.08), quat: new THREE.Quaternion().setFromRotationMatrix(m.lookAt(eye, center, up))};
}
function setNear(near) {
  if (camera.near === near) return;
  camera.near = near;
  camera.updateProjectionMatrix();
}
function setView(name, instant = false) {
  if (name !== "fms") routeChosen = true;  // leaving the start prompt keeps the route
  from = {pos: camera.position.clone(), quat: camera.quaternion.clone()};
  view = name;
  to = pose(name);
  blend = still || instant ? 1 : 0;
  setNear(blend === 1 ? to.near : 0.02);
  if (blend === 1) { scene.updateMatrixWorld(true); requestAnimationFrame(fitDisplays); }
  review.zoomed = name === "zoom";
  review.dirty = true;
  displays.fms.active = displays.fms.animated = name === "fms";  // the cursor blinks only while in use
  displays.fms.dirty = true;
  for (const [k, b] of [["fms", B.fms], ["side", B.side], ["zoom", B.zoom], ["overhead", B.ovhd]]) b.set({active: view === k});
}
function toggleZoom() { autoZoomed = false; setView(view === "zoom" ? "panel" : "zoom"); }

// Each display's canvas follows its size on screen, so text is sharp at every distance.
function fitDisplays() {
  const a = new THREE.Vector3(), b = new THREE.Vector3(), H = renderer.domElement.height;
  for (const d of Object.values(displays)) {
    const g = d.mesh.geometry.parameters;
    a.set(0, g.height / 2, 0); b.set(0, -g.height / 2, 0);
    d.mesh.localToWorld(a).project(camera);
    d.mesh.localToWorld(b).project(camera);
    d.fit(Math.abs(a.y - b.y) / 2 * H);
  }
}

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  hud.resize(innerWidth, innerHeight);
  const p = pose(view);
  camera.position.copy(p.pos);
  camera.quaternion.copy(p.quat);
  setNear(p.near);
  from = to = null;
  blend = 1;
  scene.updateMatrixWorld(true);
  fitDisplays();
}
addEventListener("resize", resize);
resize();
// ---- routes: chosen on the FMS at the start, and with R or the ROUTE key at any time ----
// The flight in progress is stored as its plan (runways, waypoints, departure time). Its position
// follows from the clock, so a flight chosen in the morning lands in the evening even across reloads
// and closed tabs.
const fms = displays.fms, now = () => performance.now() / 1000;
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const saved = read("flight", null), resumed = saved && Array.isArray(saved.cities) ? saved : null;
let storedPlan = null;
fms.routes = ROUTES;
world.onLand = entry => {  // a finished flight goes into the logbook once
  const log = read("logbook", []);
  if (!log.some(e => e.departed === entry.departed)) {
    log.push(entry);
    localStorage.setItem("logbook", JSON.stringify(log));
    hud.notice("ARRIVED IN " + entry.to + ": " + entry.route + ", " + entry.km + " KM. LOGGED ON THE SIDE DISPLAY", C.green, now(), 12);
  }
  displays.side.setLogbook(log);
};
displays.side.setLogbook(read("logbook", []));
world.onOverfly = name => { if (!world.parked && world.phase !== "TAKEOFF") hud.notice("OVERHEAD " + name, C.white, now(), 5); };
world.onArrive = (city, next) =>hud.notice("OVER " + city + ", NEXT " + next + ". R CHANGES THE ROUTE", C.cyan, now(), 6);
const feet = m => Math.round(m * 3.281 / 100) * 100;
world.onPhase = phase => {
  const text = {
    TAKEOFF: "TAKEOFF FROM " + world.cities[0][0], CLIMB: "CLIMBING TO " + feet(world.plan.alt) + " FT",
    CRUISE: "CRUISING AT " + feet(world.alt) + " FT TO " + world.destination, DESCENT: "DESCENDING INTO " + world.destination,
    APPROACH: "FINAL APPROACH: " + world.cities.at(-2)[0], LANDING: "TOUCHDOWN IN " + world.destination,
  }[phase];
  if (text) hud.notice(text, C.cyan, now(), 6);
};
if (resumed) { world.load(resumed); storedPlan = resumed; fms.route = resumed.route ?? -1; }
else world.park(ROUTES[0].cities[0][0], ROUTES[0].cities[0][1], ROUTES[0].cities[0][2]);  // before the first flight
fms.flying = world.parked ? "" : world.routeName + ", NEXT " + world.nextName;
fms.onContinue = () => setView("panel");
fms.onRoute = i => { fms.route = i; plan(ROUTES[i], i); };

// ---- flight planning: real runways from OpenStreetMap, and no shortcuts ----
// Every flight starts on a runway at its route's origin airport, so the logbook's "from" is true.
const deg = Math.PI / 180, wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
async function runway(place, want, radius) {  // the runway near [lat, lon] best lined up with direction want
  const number = b => String(Math.round(((b / deg) % 360 + 360) % 360 / 10) % 36 || 36).padStart(2, "0");
  const synthetic = () => ({name: number(want), from: destPoint(place, want + Math.PI, 1500), to: destPoint(place, want, 1500), bearing: want, len: 3000});
  try {
    const q = "[out:json][timeout:10];way[\"aeroway\"=\"runway\"](around:" + radius + "," + place[0] + "," + place[1] + ");out geom;";
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 9000);
    const data = await (await fetch("https://overpass-api.de/api/interpreter", {method: "POST", body: "data=" + encodeURIComponent(q), signal: stop.signal})).json();
    const ways = data.elements.filter(e => e.geometry && e.geometry.length > 1).map(e => ({
      a: [e.geometry[0].lat, e.geometry[0].lon], b: [e.geometry.at(-1).lat, e.geometry.at(-1).lon], ref: (e.tags && e.tags.ref) || ""}));
    if (!ways.length) return synthetic();
    const mid = w => [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
    const nearest = ways.reduce((m, w) => (distanceOf(place, mid(w)) < distanceOf(place, mid(m)) ? w : m));
    const best = ways.filter(w => distanceOf(mid(w), mid(nearest)) < 6000)  // runways of the nearest airport
      .flatMap(w => [[w.a, w.b, w.ref], [w.b, w.a, w.ref]]).map(([from, to, ref]) => ({from, to, ref, bearing: bearingOf(from, to)}))
      .reduce((m, c) => (Math.abs(wrapAngle(c.bearing - want)) < Math.abs(wrapAngle(m.bearing - want)) ? c : m));
    // The OSM name uses magnetic headings; take the part of "04L/22R" closest to the true direction.
    const part = best.ref.split("/").map(p => [p, Math.abs(wrapAngle(parseInt(p, 10) * 10 * deg - best.bearing))]).sort((x, y) => x[1] - y[1])[0];
    return {name: part && part[1] < 35 * deg ? part[0] : number(best.bearing), from: best.from, to: best.to, bearing: best.bearing,
            len: distanceOf(best.from, best.to)};
  } catch {
    return synthetic();
  }
}
let planning = 0;
async function plan(route, index = null) {
  const ticket = ++planning, direct = index === null, ll = p => [p[1], p[2]];
  const origin = route.cities[0], dest = route.cities.at(-1), mid = route.cities.slice(1, -1);
  routeChosen = true;
  setView("panel");
  hud.notice("ROUTE " + route.name + ": LOOKING UP RUNWAYS", C.cyan, now(), 10);
  const radius = direct ? 30000 : 6000;  // a typed place may lie some way from its airport
  const [dep, arr] = await Promise.all([
    runway(ll(origin), bearingOf(ll(origin), mid.length ? ll(mid[0]) : ll(dest)), radius),
    runway(ll(dest), bearingOf(mid.length ? ll(mid.at(-1)) : ll(origin), ll(dest)), radius)]);
  if (ticket !== planning) return;  // a newer choice won
  const cities = [["RWY " + dep.name + " " + origin[0], ...dep.from], ["CLIMB OUT", ...destPoint(dep.to, dep.bearing, 6000)], ...mid,
                  ["FINAL " + arr.name, ...destPoint(arr.from, arr.bearing + Math.PI, FINAL)],
                  ["RWY " + arr.name + " " + dest[0], ...arr.from], [dest[0], ...destPoint(arr.from, arr.bearing, ROLLOUT)]];
  world.load({route: index, name: route.name, alt: route.alt, speed: route.speed, cities, start: null, departed: Date.now(),
              source: {name: route.name, alt: route.alt, speed: route.speed, cities: route.cities},  // for RESTART FLIGHT
              runways: [dep, arr]});
  hud.notice("CLEARED FOR TAKEOFF, RUNWAY " + dep.name + " " + origin[0] + ": " + route.name, C.green, now(), 8);
}
// DIRECT flights: places by name through OpenStreetMap's Nominatim search (a lookup each time a field
// is set, well within its limit of a request a second), or typed as "lat lon".
fms.geocode = async text => {
  const m = /^\s*(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (m) return [text.toUpperCase(), Number(m[1]), Number(m[2])];
  const r = await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" + encodeURIComponent(text));
  const [hit] = await r.json();
  return hit ? [(hit.name || hit.display_name.split(",")[0]).toUpperCase(), Number(hit.lat), Number(hit.lon)] : null;
};
fms.describe = (from, to) => {
  const r = directRoute(from, to), d = r.cities.slice(1).reduce((s, p, i) => {
    const [, a, b] = r.cities[i], rad = Math.PI / 180;
    return s + 6371 * Math.acos(Math.min(1, Math.sin(a * rad) * Math.sin(p[1] * rad) + Math.cos(a * rad) * Math.cos(p[1] * rad) * Math.cos((p[2] - b) * rad)));
  }, 0), h = d * 1000 / r.speed / 3600;
  return Math.round(d) + " KM  " + Math.floor(h) + "H" + String(Math.round(h % 1 * 60)).padStart(2, "0") + (r.alt > 5000 ? "  CRUISE" : "  LOW LEVEL");
};
fms.onDirect = (from, to) => { fms.route = -1; plan(directRoute(from, to)); };
// FLIGHT TIME: the routes, and direct flights from where the aircraft is (or is heading) to the world's
// capitals, closest to the hours asked for first.
fms.suggest = want => {
  const [name, lat, lon] = world.cities.at(-1), here = [name.replace(/^RWY \S+ /, ""), lat, lon];
  const hours = (km, speed) => km * 1000 / speed / 3600;
  const routes = ROUTES.map((r, i) => ({name: r.name, km: r.km, hours: hours(r.km, r.speed), via: r.cities.map(p => p[0]).join(" - "),
                                        pick: () => fms.onRoute(i)}));
  const directs = capitals().map(c => {
    const km = Math.round(distanceOf([lat, lon], [c.lat, c.lon]) / 1000);
    return {name: here[0] + " - " + c.name, km, hours: hours(km, km > 800 ? 250 : 160), via: "DIRECT, GREAT CIRCLE",
            pick: () => fms.onDirect(here, [c.name, c.lat, c.lon])};
  }).filter(d => d.km > 100);
  return [...routes, ...directs].sort((a, b) => Math.abs(a.hours - want) - Math.abs(b.hours - want))
    .filter(s => Math.abs(s.hours - want) < Math.max(1, want * 0.25));
};
// RESTART FLIGHT: the same route again from its origin airport, departing now. A second press within
// five seconds confirms, so a long flight is not thrown away by a stray click.
let restartArmed = 0;
function restartFlight() {
  if (!world.plan.runways) return hud.notice("NO FLIGHT TO RESTART: CHOOSE A ROUTE WITH R", C.amber, now());
  if (Date.now() - restartArmed > 5000) {
    restartArmed = Date.now();
    B.restart.set({color: "amber", lit: true});
    setTimeout(() => B.restart.set({lit: false}), 5000);
    return hud.notice("PRESS RESTART FLIGHT AGAIN TO START " + world.routeName + " OVER", C.amber, now(), 5);
  }
  restartArmed = 0;
  B.restart.set({lit: false});
  const p = world.plan, route = p.route != null && p.route >= 0 ? ROUTES[p.route] : p.source;
  if (route) return plan(route, p.route != null && p.route >= 0 ? p.route : null);
  world.load({...p, departed: Date.now()});  // a plan stored before restarts knew its route
  hud.notice("RESTARTED: " + world.routeName + ", FROM " + world.cities[0][0], C.green, now(), 8);
}
function askRoute() {
  fms.page = "route";
  fms.dirty = true;
  setView("fms");
}

// A flight stored from the time routes could be joined in the air starts again from its origin.
if (resumed && resumed.cities[0][0] === "PRESENT POSITION" && resumed.route >= 0) plan(ROUTES[resumed.route], resumed.route);
if (VIEWS[location.hash.slice(1)]) setView(location.hash.slice(1), true);  // /cockpit#fms opens a view directly
else {  // ask for the route before take-off
  fms.page = "route";
  setView("fms", true);
  hud.notice(resumed ? "IN FLIGHT: " + world.routeName + ". CONTINUE> OR ESC FLIES ON, OR CHOOSE A NEW ROUTE"
                     : "CHOOSE A ROUTE: LEFT KEYS BESIDE THE FMS OR 1 TO 5; PREV AND NEXT FOR MORE", C.cyan, 0, 20);
}

// ---- data from the server ----
let state = {pending: [], history: [], paused: false, bash_before: false, totals: {}};
let current = null, deciding = false, historyKey = null, spokenKey = "", firstState = true, shownId = null, autoZoomed = false;

// ---- live weather at the aircraft's position from Open-Meteo, asked every 5 minutes or 40 km ----
const wet = w => w.mm >= 0.1 || w.code >= 95, rainOf = w => (w.code >= 95 ? 1 : Math.min(1, 0.35 + w.mm / 3));
const WMO = [[0, "CLEAR"], [1, "FEW"], [2, "SCATTERED"], [3, "OVERCAST"], [48, "FOG"], [57, "DRIZZLE"], [67, "RAIN"], [77, "SNOW"],
             [82, "SHOWERS"], [86, "SNOW SHOWERS"], [99, "THUNDERSTORM"]];
let live = null, liveAt = null;
async function liveWeather() {
  if (liveAt && Date.now() - liveAt.t < 300000 && distanceOf([liveAt.lat, liveAt.lon], [world.lat, world.lon]) < 40000) return;
  liveAt = {t: Date.now(), lat: world.lat, lon: world.lon};
  // The aircraft's position first, then a fan of points out to 75 nautical miles ahead for the radar.
  const pts = [[world.lat, world.lon], ...[15, 35, 55, 75].flatMap(nm => [-40, -20, 0, 20, 40].map(b =>
    destPoint([world.lat, world.lon], world.heading + b * deg, nm * 1852)))];
  try {
    const r = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + pts.map(p => p[0].toFixed(2)).join(",")
      + "&longitude=" + pts.map(p => p[1].toFixed(2)).join(",")
      + "&current=temperature_2m,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation,weather_code,"
      + "wind_speed_10m,wind_direction_10m&wind_speed_unit=kn");
    const all = await r.json();
    displays.nd.radar = all.slice(1).map((x, i) => ({lat: pts[i + 1][0], lon: pts[i + 1][1], mm: x.current.precipitation, code: x.current.weather_code}));
    world.osm.setShowers(displays.nd.radar.filter(wet), world.cloudMat.map);
    const w = all[0].current, name = (WMO.find(([code]) => w.weather_code <= code) || WMO.at(-1))[1], here = {mm: w.precipitation, code: w.weather_code};
    live = {clouds: w.cloud_cover / 100, low: w.cloud_cover_low / 100, mid: w.cloud_cover_mid / 100, high: w.cloud_cover_high / 100,
            fog: name === "FOG" ? 0.8 : 0, name, rain: wet(here) ? rainOf(here) : 0,
            text: name + "  " + Math.round(w.temperature_2m) + "°C  WIND " + String(Math.round(w.wind_direction_10m)).padStart(3, "0")
                  + "/" + Math.round(w.wind_speed_10m) + "KT"};
    displays.side.wx = "LIVE WX " + live.text;
    displays.side.dirty = true;
    apply(state);
  } catch {
    liveAt.t -= 240000;  // try again in a minute
  }
}

// The live weather outside: low, middle and high cloud layers, rain only under the cloud tops and fog
// only near the ground; flying into a radar cell (within 12 km) brings its rain. A waiting item brings
// its own weather: a storm for an error, fog for findings, overcast for web results.
function weather(next) {
  const cells = displays.nd.radar.filter(w => wet(w) && distanceOf([w.lat, w.lon], [world.lat, world.lon]) < 12000);
  const rain = Math.max(live ? live.rain : 0, ...cells.map(rainOf));
  const base = live
    ? {clouds: Math.max(live.clouds, rain), low: Math.max(live.low, rain), mid: live.mid, high: live.high,
       fog: world.alt < 1500 ? live.fog : 0, rain: world.alt < 5000 ? rain : 0}
    : {clouds: 0, low: 0, mid: 0, high: 0, fog: 0, rain: 0};
  if (next && isError(next)) return [{...base, clouds: 1, low: 1, mid: 1, fog: 0.15, rain: 1}, "STORM"];
  if (next && next.findings && next.findings.length) return [{...base, fog: 1}, "FOG"];
  if (next && ["web", "mcp"].includes(kindOf(next))) return [{...base, clouds: Math.max(0.85, base.clouds), mid: Math.max(0.85, base.mid)}, "OVERCAST"];
  return [base, live ? live.name : "NO WX DATA"];
}

function apply(s) {
  state = s;
  const next = s.pending[0] || null, n = s.pending.length, t = s.totals || {};
  if (!deciding) current = next;
  review.show(current, n, s.paused);
  // A new item zooms in from the seat; when the queue empties, the camera goes back to the seat.
  // The FMS and side views are left alone, so typing or reading there is never interrupted.
  const id = next && next.id;
  // Wait for a camera move to finish, then zoom in on the next card; only from the seat or the zoom.
  if (id !== shownId && blend >= 1 && (view === "panel" || view === "zoom")) {
    if (next && view === "panel") { setView("zoom"); autoZoomed = true; }
    else if (!next && view === "zoom" && autoZoomed) setView("panel");
    shownId = id;
  }
  const [wx, wxName] = weather(next);
  if (firstState) world.snap(wx); else world.setTarget(wx);  // the first data sets the weather at once
  firstState = false;
  displays.eicas.set([n, t.sent || 0, t.blocked || 0, t.auto || 0], messages(s, next, wxName));
  displays.nd.queue = s.pending;
  displays.nd.wx = [wx.clouds, wx.fog, wx.rain];
  displays.nd.wxName = wxName;
  const hk = s.history.map(i => i.id).join();
  if (hk !== historyKey) { historyKey = hk; displays.side.setHistory(s.history); }

  const has = !!next, err = isError(next), cleanable = !!(next && next.cleanable);
  B.send.set({lines: cleanable ? ["SEND", "CLEANED"] : ["SEND"], color: "green", lit: has && !err, enabled: has && !err});
  B.block.set({color: "red", lit: has, enabled: has});
  B.trust.set({color: "cyan", lit: !!(next && next.site), enabled: !!(next && next.site)});
  B.original.set({color: "amber", lit: cleanable || err, enabled: cleanable || err});
  B.checks.set({lines: ["CHECKS", s.paused ? "OFF" : "ON"], color: s.paused ? "amber" : "green"});
  B.hold.set({lines: ["BASH HOLD", s.bash_before ? "ON" : "OFF"], color: s.bash_before ? "green" : "white"});
  B.warning.set({lines: ["MASTER", "WARN"], color: "red", lit: err});
  B.caution.set({lines: ["MASTER", "CAUTION"], color: "amber", lit: (!!(next && next.findings && next.findings.length) && !err) || s.paused});

  document.title = (s.paused ? "[OFF] " : "") + (n ? "(" + n + ") " : "") + "WireClaude cockpit";
  const spoken = next ? `${n} waiting. ${KINDS[kindOf(next)][0]}: ${target(next)}. ` +
    (next.findings && next.findings.length ? next.findings.length + " findings. " : "") +
    (err ? "Error: press O to send it unchanged, or N to block it." : "Press Y to send, N to block.")
    : "No items waiting.";
  if (spoken !== spokenKey) { spokenKey = spoken; document.getElementById("spoken").textContent = spoken; }
}

async function poll() {
  if (deciding) return;
  try { apply(await get("/state")); } catch (e) { hud.notice("NO CONNECTION TO THE WIRECLAUDE SERVER", C.amber, clock); }
}
async function loadAccess() {
  try {
    const a = await get("/access");
    displays.side.setAccess(a);
    displays.strip.set(a);
    B.ovhd.set({color: a.sandbox && a.sandbox.enabled ? "white" : "amber"});  // amber, like a caution: Bash is not sandboxed
  } catch {}
}
async function loadSettings() {
  const [style, watch] = await Promise.all([get("/style"), get("/watchlist")]);
  displays.fms.load({style: style.style, defaultStyle: style.default, watchlist: watch.watchlist, detectors: watch.detectors});
}

// With findings, SEND sends the cleaned version and ORIGINAL keeps the findings.
// An error cannot be cleaned, so it goes only through ORIGINAL.
async function decide(approve, trust = false, unchanged = false) {
  const item = current;
  if (!item || deciding) return;
  if (trust && !item.site) return hud.notice("TRUST SITE WORKS ONLY FOR WEB RESULTS", C.amber, clock);
  if (approve && !unchanged && isError(item)) return hud.notice("AN ERROR CANNOT BE CLEANED: SEND ORIGINAL OR BLOCK", C.amber, clock);
  if (unchanged && !item.cleanable && !isError(item)) return;
  deciding = true;
  const text = !approve ? "BLOCKED" : trust ? "SENT, SITE TRUSTED" : unchanged ? "SENT ORIGINAL" : item.cleanable ? "SENT CLEANED" : "SENT";
  review.banner(text, approve ? C.green : C.red, clock);
  if (view === "zoom" && autoZoomed) setView("panel");  // back to the seat; the next card zooms in again
  try {
    await post("/decide", {id: item.id, approve, trust, clean: approve && !unchanged && !!item.cleanable});
  } catch (e) {
    hud.notice("DECISION NOT SENT: " + e.message, C.red, clock);
  }
  setTimeout(() => {
    deciding = false;
    current = null;
    poll();
    if (trust) loadAccess();
  }, 450);
}

// ---- input ----
const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
// In the seat, the head follows the mouse a little, so the cabin shows its depth.
const look = new THREE.Vector2(), head = new THREE.Vector2(), turn = new THREE.Quaternion(), euler = new THREE.Euler();
function pick(e) {
  pointer.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObject(cabin.group, true).find(h => !h.object.userData.ignore);
  if (!hit) return null;
  const o = hit.object;
  if (o.userData.button) return {button: o.userData.button};
  if (o.userData.display) {
    const d = o.userData.display;
    return {display: d, x: hit.uv.x * d.lw, y: (1 - hit.uv.y) * d.lh};
  }
  return null;
}
renderer.domElement.addEventListener("pointermove", e => {
  const p = pick(e);
  const clickable = p && (p.button ? p.button.state.enabled : p.display.hover(p.x, p.y));
  renderer.domElement.style.cursor = clickable ? "pointer" : "default";
  look.set(e.clientX / innerWidth - 0.5, e.clientY / innerHeight - 0.5);
});
renderer.domElement.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  renderer.domElement.focus();
  if (hud.help.mesh.visible) return hud.toggleHelp();
  const p = pick(e);
  if (!p) return;
  if (p.button) p.button.press();
  else if (p.display === displays.fms && view !== "fms") setView("fms");
  else if (p.display === displays.side && view !== "side") setView("side");
  else if (p.display === displays.map) setView(view === "map" ? "panel" : "map");
  else if (p.display === displays.strip) { displays.side.tab = "access"; displays.side.dirty = true; setView("side"); }
  else p.display.pointer(p.x, p.y);
});
renderer.domElement.addEventListener("dblclick", e => { const p = pick(e); if (p && p.display === review) toggleZoom(); });
renderer.domElement.addEventListener("wheel", e => {
  const p = pick(e);
  const d = p && p.display ? p.display : view === "side" ? displays.side : view === "map" ? displays.map : review;
  d.wheel(e.deltaY * (e.deltaMode === 1 ? 30 : 1.4));
  e.preventDefault();
}, {passive: false});

addEventListener("keydown", e => {
  if (view === "fms") {
    if (e.key === "Escape") { setView("panel"); e.preventDefault(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;  // keep browser shortcuts and paste
    if (displays.fms.key(e)) e.preventDefault();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const scrolled = view === "side" ? displays.side : review;
  const act = {
    ArrowRight: () => decide(true), Enter: () => decide(true), y: () => decide(true),
    ArrowLeft: () => decide(false), n: () => decide(false),
    ArrowUp: () => decide(true, true), t: () => decide(true, true),
    o: () => decide(true, false, true),
    PageDown: () => scrolled.wheel(900), PageUp: () => scrolled.wheel(-900), " ": () => scrolled.wheel(900),
    Home: () => scrolled.wheel(-1e9), End: () => scrolled.wheel(1e9),
    v: () => review.cycleView(), z: toggleZoom, f: () => setView("fms"), s: () => setView("side"), r: askRoute,
    m: () => setView(view === "map" ? "panel" : "map"),
    a: () => setView(view === "overhead" ? "panel" : "overhead"),
    Escape: () => (hud.help.mesh.visible ? hud.toggleHelp() : setView("panel")),
    h: () => hud.toggleHelp(), "?": () => hud.toggleHelp(),
  }[key];
  if (act) { e.preventDefault(); act(); }
});
addEventListener("paste", e => {
  if (view !== "fms") return;
  displays.fms.paste(e.clipboardData.getData("text"));
  e.preventDefault();
});

// ---- flight and frame loop ----
let clock = 0, mapAt = -1, mapPlan = null, mapTrack = null, zonePlan = null, destZone = null;
renderer.setAnimationLoop(ms => {
  const time = ms / 1000, dt = Math.min(0.05, time - clock || 0.016);
  clock = time;
  world.update(dt, time, still);
  // The autopilot banks to circle the city; a storm adds a little turbulence. Reduced motion: wings level.
  const rain = world.weather.rain;
  const roll = still ? 0 : world.roll + Math.sin(time * 6.7) * 0.004 * rain;
  const pitch = world.pitch + (still ? 0 : Math.sin(time * 4.3) * 0.003 * rain);
  aircraft.rotation.set(pitch, -world.heading, -roll, "YXZ");
  cabin.setRain(rain);
  cabin.animate(dt);
  displays.standby.roll = roll;
  displays.standby.pitch = pitch * 57.3;
  displays.nd.heading = world.heading;
  displays.nd.city = world.cityName;
  displays.nd.next = world.nextName;
  displays.nd.route = world.routeName;
  displays.nd.flight = {lat: world.lat, lon: world.lon, speed: world.speed, alt: world.alt, left: world.left, to: world.destination, phase: world.phase,
                        timeLeft: world.timeLeft};
  if (world.plan !== storedPlan && !world.plan.parked) {  // a new flight: remember its plan for reloads
    storedPlan = world.plan;
    localStorage.setItem("flight", JSON.stringify(world.plan));
  }
  fms.flying = world.parked ? "" : world.routeName + ", NEXT " + world.nextName;
  if (time - mapAt > 1) {  // the moving map, once a second
    mapAt = time;
    if (world.plan !== mapPlan) { mapPlan = world.plan; mapTrack = world.track(); }
    const left = world.parked ? 0 : world.left ?? world.path.total;
    displays.map.flight = displays.side.flight = {lat: world.lat, lon: world.lon, heading: world.heading, pts: mapTrack,
      cities: world.cities, flown: 1 - left / world.path.total, parked: world.parked, places: [...world.osm.labels.values()]};
    displays.side.dirty = displays.side.tab === "map";
    displays.map.dirty = true;
    if (world.plan !== zonePlan) {  // the destination's time zone, from Open-Meteo, once for each flight
      zonePlan = world.plan; destZone = null;
      const [, lat, lon] = world.cities.at(-1);
      fetch("https://api.open-meteo.com/v1/forecast?latitude=" + lat.toFixed(2) + "&longitude=" + lon.toFixed(2) + "&timezone=auto&current=is_day")
        .then(r => r.json()).then(d => { if (zonePlan === world.plan) destZone = d.timezone; }, () => {});
    }
    const s = world.timeLeft, at = new Date(Date.now() + s * 1000);
    const timeIn = tz => new Intl.DateTimeFormat("en-GB", {hour: "2-digit", minute: "2-digit", timeZone: tz, timeZoneName: "short"}).format(at);
    hud.position(world.lat, world.lon, world.parked ? "" : world.destination + " ETA " + (destZone ? timeIn(destZone) + " / " : "")
                 + timeIn() + " (" + Math.floor(s / 3600) + "H" + String(Math.floor(s % 3600 / 60)).padStart(2, "0") + ")");
  }
  if (to && blend < 1) {
    blend = Math.min(1, blend + dt / 0.55);
    const k = blend * blend * (3 - 2 * blend);
    camera.position.lerpVectors(from.pos, to.pos, k);
    camera.quaternion.slerpQuaternions(from.quat, to.quat, k);
    if (blend === 1) { setNear(to.near); scene.updateMatrixWorld(true); fitDisplays(); }
  } else if (to) {
    head.lerp(view === "panel" && !still ? look : new THREE.Vector2(), 1 - Math.exp(-dt * 4));
    camera.position.copy(to.pos).add(new THREE.Vector3(head.x * 0.05, -head.y * 0.025, 0));
    camera.quaternion.copy(to.quat).multiply(turn.setFromEuler(euler.set(-head.y * 0.08, -head.x * 0.12, 0)));
  }
  scene.environmentIntensity = 1 - 0.8 * world.night;
  for (const d of Object.values(displays)) d.update(time);
  hud.update(time);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  renderer.render(hud.scene, hud.camera);
});

setInterval(poll, 1000);
setInterval(loadAccess, 15000);
setInterval(liveWeather, 60000);
liveWeather();
for (const load of [loadShapes, loadAtlas]) (function retry() {  // countries, and names for the maps; tried again in five minutes
  load().then(() => { displays.map.dirty = displays.side.dirty = true; }, () => setTimeout(retry, 300000));
})();
poll();
loadAccess();
loadSettings().catch(() => hud.notice("SETTINGS NOT LOADED", C.amber, clock));
renderer.domElement.focus();
