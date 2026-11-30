/**
 * Route report + map generator. Run with `npm run route:check`.
 * Prints cumulative geometry, gradient and curvature highlights, and writes
 * docs/route-map.svg so the hand-authored alignment can be inspected for
 * self-intersections or implausible geometry.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { Track } from '../src/sim/track';
import { ROUTE_DATA, routeStats, validateData } from '../src/data';

const errors = validateData();
if (errors.length > 0) {
  console.error('DATA ERRORS:\n' + errors.join('\n'));
}

const track = new Track(ROUTE_DATA);
const stats = routeStats(track);
console.log('Route:', ROUTE_DATA.name);
console.log(`Length: ${stats.lengthKm.toFixed(3)} km`);
console.log(`Stations: ${stats.stationCount}  Signals: ${stats.signalCount}  Crossings: ${stats.crossingCount}`);
console.log(`Tunnel: ${stats.tunnelKm.toFixed(2)} km`);
console.log(`Min radius: ${stats.minRadiusM.toFixed(0)} m`);
console.log(`Max grade: up ${stats.maxGradePercent.up.toFixed(2)}%, down ${stats.maxGradePercent.down.toFixed(2)}%`);
console.log(`Axle-load factor check: first sample y=${track.sample(0).yM.toFixed(2)} m, last y=${track.sample(track.lengthM).yM.toFixed(2)} m`);

console.log('\nStations (km / platform / stop mark):');
for (const s of track.stations) {
  console.log(
    `  ${s.name.padEnd(18)} ${(s.stopMarkM / 1000).toFixed(3)} km  platform ${s.platformStartM}-${s.platformEndM}  mark ${s.stopMarkM}`,
  );
}

console.log('\nSignals:');
for (const sig of track.signals) {
  const radius = track.radiusAt(sig.sM);
  console.log(
    `  ${sig.id.padEnd(3)} ${(sig.sM / 1000).toFixed(3)} km  limit ${track.limitAt(sig.sM).toFixed(0).padStart(3)} km/h  R=${Number.isFinite(radius) ? radius.toFixed(0) : 'straight'}`,
  );
}

// Sample the gradient and curvature at 1 km intervals for the design note.
console.log('\nProfile (km, elevation m, grade %, radius m):');
for (let km = 0; km <= Math.floor(track.lengthM / 1000); km++) {
  const s = Math.min(track.lengthM, km * 1000);
  const sample = track.sample(s);
  const radius = track.radiusAt(s);
  console.log(
    `  ${String(km).padStart(2)}  ${sample.yM.toFixed(1).padStart(6)}  ${(sample.gradeSin * 100).toFixed(2).padStart(6)}  ${Number.isFinite(radius) ? radius.toFixed(0).padStart(6) : '  str'}`,
  );
}

// SVG map.
const width = 1100;
const height = 780;
const margin = 50;
let minX = Infinity;
let maxX = -Infinity;
let minZ = Infinity;
let maxZ = -Infinity;
for (let s = 0; s <= track.lengthM; s += 10) {
  const p = track.positionAt(s);
  minX = Math.min(minX, p.xM);
  maxX = Math.max(maxX, p.xM);
  minZ = Math.min(minZ, p.zM);
  maxZ = Math.max(maxZ, p.zM);
}
const spanX = Math.max(1, maxX - minX);
const spanZ = Math.max(1, maxZ - minZ);
const scale = Math.min((width - margin * 2) / spanX, (height - margin * 2) / spanZ);
const tx = (x: number) => margin + (x - minX) * scale;
const ty = (z: number) => height - margin - (z - minZ) * scale;

const parts: string[] = [];
parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
parts.push('<rect width="100%" height="100%" fill="#101817"/>');
parts.push('<g fill="none" stroke="#d8d2c4" stroke-linecap="round">');
let d = '';
for (let s = 0; s <= track.lengthM; s += 10) {
  const p = track.positionAt(s);
  d += `${s === 0 ? 'M' : 'L'}${tx(p.xM).toFixed(1)},${ty(p.zM).toFixed(1)} `;
}
parts.push(`<path d="${d}" stroke-width="2.4"/>`);
parts.push('</g>');

// Tunnel overlay
for (const t of track.tunnels) {
  let td = '';
  for (let s = t.startM; s <= t.endM; s += 5) {
    const p = track.positionAt(s);
    td += `${s === t.startM ? 'M' : 'L'}${tx(p.xM).toFixed(1)},${ty(p.zM).toFixed(1)} `;
  }
  parts.push(`<path d="${td}" stroke="#6fd08c" stroke-width="5" fill="none" opacity="0.8"/>`);
}
// Stations
for (const st of track.stations) {
  const p = track.positionAt(st.stopMarkM);
  parts.push(`<circle cx="${tx(p.xM).toFixed(1)}" cy="${ty(p.zM).toFixed(1)}" r="7" fill="#ffcf4a"/>`);
  parts.push(
    `<text x="${(tx(p.xM) + 11).toFixed(1)}" y="${(ty(p.zM) + 4).toFixed(1)}" fill="#f2ecdd" font-family="monospace" font-size="13">${escapeXml(st.name)}</text>`,
  );
}
// Signals
for (const sig of track.signals) {
  const p = track.positionAt(sig.sM);
  parts.push(
    `<circle cx="${tx(p.xM).toFixed(1)}" cy="${ty(p.zM).toFixed(1)}" r="2.6" fill="${sig.permanentDanger ? '#ff5a4a' : '#8fd3ff'}"/>`,
  );
}
// Crossing
for (const c of track.crossings) {
  const p = track.positionAt(c.sM);
  parts.push(
    `<rect x="${(tx(p.xM) - 4).toFixed(1)}" y="${(ty(p.zM) - 4).toFixed(1)}" width="8" height="8" fill="#f08a3c"/>`,
  );
}
parts.push('<text x="50" y="34" fill="#9fb3ad" font-family="monospace" font-size="14">Ashfield — Cranmoor · 26.1 km · single track · OLE</text>');
parts.push('</svg>');

mkdirSync('docs', { recursive: true });
writeFileSync('docs/route-map.svg', parts.join('\n'));
console.log('\nWrote docs/route-map.svg');

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
