/**
 * FleetEdge Pull Snapshot Collector
 * ─────────────────────────────────
 * Reads the captured JWT and calls FleetEdge Pull API for each target vehicle.
 * Stores results in MongoDB comparison_pull_samples and saves raw JSON artifacts.
 */

const fs = require('fs').promises;
const path = require('path');
const { MongoClient } = require('mongodb');

const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');
const TOKEN_PATH = path.join(ARTIFACTS_DIR, 'token.json');

const API_BASE = process.env.FLEETEDGE_API_BASE_URL || 'https://fleetedge.home.tatamotors';
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/test?directConnection=true';
const TARGET_REGS = (process.env.TARGET_REGS || 'WB25R9540,WB25R9640').split(',').map(s => s.trim().toUpperCase());

// Same logic as FleetEdgePullService.parseFleetEdgeDateTime
function parseFleetEdgeDateTime(rawStr) {
  if (!rawStr) return null;
  const str = String(rawStr);
  const hasTz = /[Z]$|[+-]\d{2}:\d{2}$/.test(str);
  if (hasTz) return new Date(str);
  return new Date(`${str}+05:30`);
}

async function loadToken() {
  const data = await fs.readFile(TOKEN_PATH, 'utf8');
  const doc = JSON.parse(data);
  if (!doc.token) throw new Error('No token in token.json');
  return doc.token;
}

async function fetchSnapshot(reg, bearerToken) {
  const url = `${API_BASE}/api/vehicle-snapshots/${encodeURIComponent(reg)}`;
  console.log(`[pull] GET ${url}`);

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(60000),
  });

  if (res.status === 429) {
    const body = await res.text().catch(() => '');
    console.warn(`[pull] Rate limited for ${reg}: ${body.slice(0, 200)}`);
    return { httpStatus: 429, body: null, errorMessage: 'Rate limit exceeded' };
  }

  if (!res.ok) {
    const text = await res.text();
    return { httpStatus: res.status, body: null, errorMessage: text.slice(0, 2000) };
  }

  const body = await res.json();
  return { httpStatus: 200, body, errorMessage: '' };
}

async function run() {
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });

  const token = await loadToken();
  const runId = new Date().toISOString().replace(/[:.]/g, '-');

  const client = new MongoClient(MONGO_URI);
  await client.connect();
  const db = client.db();
  const collection = db.collection('comparison_pull_samples');

  console.log(`[pull] Run ID: ${runId}`);
  console.log(`[pull] Target vehicles: ${TARGET_REGS.join(', ')}`);

  for (const reg of TARGET_REGS) {
    const { httpStatus, body, errorMessage } = await fetchSnapshot(reg, token);

    const timestamp = Date.now();
    const artifactFile = path.join(ARTIFACTS_DIR, `pull-${reg}-${timestamp}.json`);
    await fs.writeFile(artifactFile, JSON.stringify({ reg, httpStatus, body, errorMessage, fetchedAt: new Date().toISOString() }, null, 2));

    if (httpStatus !== 200) {
      console.error(`[pull] ${reg} failed: HTTP ${httpStatus} — ${errorMessage}`);
      await collection.insertOne({
        reg,
        runId,
        fetchedAt: new Date(),
        httpStatus,
        errorMessage,
        raw: null,
      });
      continue;
    }

    const eventDateTime = parseFleetEdgeDateTime(body.eventDateTime);
    const doc = {
      reg,
      runId,
      fetchedAt: new Date(),
      eventDateTime,
      rawEventDateTime: body.eventDateTime,
      odometer: body.odometer,
      primaryFuelLevel: body.primaryFuelLevel,
      primaryFuelTankCapacity: body.primaryFuelTankCapacity,
      speed: body.speed,
      vehicleStatus: body.vehicleStatus,
      ignitionOn: body.ignitionOn,
      crankOn: body.crankOn,
      engineRunHour: body.engineRunHour,
      latitude: body.gpsLatitude,
      longitude: body.gpsLongitude,
      vehicleId: body.vehicleId,
      imei: body.imei,
      httpStatus,
      raw: body,
    };

    await collection.insertOne(doc);
    console.log(`[pull] ${reg} saved — eventDateTime: ${eventDateTime?.toISOString() || 'null'}, odo: ${body.odometer}, fuel: ${body.primaryFuelLevel}`);
  }

  await client.close();
  console.log('[pull] Done.');
}

run().catch(err => {
  console.error('[pull] Fatal error:', err.message);
  process.exit(1);
});
