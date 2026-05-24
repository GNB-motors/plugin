/**
 * FleetEdge Pull vs Push Comparison Engine
 * ─────────────────────────────────────────
 * Reads latest pull samples and nearest push docs, diffs field-by-field,
 * stores discrepancies in comparison_diffs and run summary in comparison_runs.
 */

const { MongoClient } = require('mongodb');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/test?directConnection=true';
const TARGET_REGS = (process.env.TARGET_REGS || 'WB25R9540,WB25R9640').split(',').map(s => s.trim().toUpperCase());

// Tolerances (same units as FleetEdge)
const TOLERANCES = {
  odometer: 0.1,           // km
  primaryFuelLevel: 1,     // litres
  speed: 2,                // km/h
  latitude: 0.0001,        // ~10m
  longitude: 0.0001,       // ~10m
};

// Time window for matching push to pull: 5 minutes
const MATCH_WINDOW_MS = 5 * 60 * 1000;

function parseFleetEdgeDateTime(rawStr) {
  if (!rawStr) return null;
  const str = String(rawStr);
  const hasTz = /[Z]$|[+-]\d{2}:\d{2}$/.test(str);
  if (hasTz) return new Date(str);
  return new Date(`${str}+05:30`);
}

function findNearestPush(pushDocs, pullTime) {
  let best = null;
  let bestDiff = Infinity;
  for (const p of pushDocs) {
    const ts = p.payloadTimestamp || p.dataTimestamp || p.receivedAt;
    if (!ts) continue;
    const diff = Math.abs(ts.getTime() - pullTime.getTime());
    if (diff < bestDiff) {
      bestDiff = diff;
      best = p;
    }
  }
  if (bestDiff > MATCH_WINDOW_MS) return null;
  return { doc: best, offsetSeconds: Math.round(bestDiff / 1000) };
}

function compareField(field, pullValue, pushValue, tolerance) {
  const p = pullValue;
  const s = pushValue;

  if (p == null && s == null) return { withinTolerance: true, delta: 0 };
  if (p == null || s == null) return { withinTolerance: false, delta: null };

  if (typeof p === 'number' && typeof s === 'number') {
    const delta = Math.abs(p - s);
    return { withinTolerance: delta <= tolerance, delta };
  }

  if (p instanceof Date && s instanceof Date) {
    const deltaMs = Math.abs(p.getTime() - s.getTime());
    return { withinTolerance: deltaMs <= tolerance, delta: deltaMs };
  }

  const equal = String(p) === String(s);
  return { withinTolerance: equal, delta: equal ? 0 : null };
}

async function run() {
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  const db = client.db();

  const pullColl = db.collection('comparison_pull_samples');
  const pushColl = db.collection('fleetedge_push');
  const diffColl = db.collection('comparison_diffs');
  const runColl = db.collection('comparison_runs');

  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const startedAt = new Date();

  console.log(`[compare] Run ID: ${runId}`);

  // Map registration -> vehicleId by looking at existing pull samples
  const regToVehicleId = {};
  for (const reg of TARGET_REGS) {
    const latestPull = await pullColl.findOne({ reg }, { sort: { fetchedAt: -1 } });
    if (latestPull && latestPull.vehicleId) {
      regToVehicleId[reg] = latestPull.vehicleId;
      console.log(`[compare] Mapped ${reg} → vehicleId ${latestPull.vehicleId}`);
    } else {
      console.warn(`[compare] No vehicleId mapping for ${reg}. Push comparison will be skipped.`);
    }
  }

  const runSummary = {
    runId,
    startedAt,
    finishedAt: null,
    regs: TARGET_REGS,
    pullCount: 0,
    pushMatched: 0,
    pushMissing: 0,
    fieldsOutOfTolerance: {},
    notes: [],
  };

  for (const reg of TARGET_REGS) {
    const pullDoc = await pullColl.findOne({ reg }, { sort: { fetchedAt: -1 } });
    if (!pullDoc) {
      runSummary.notes.push(`${reg}: No pull sample found`);
      continue;
    }
    runSummary.pullCount++;

    const vehicleId = regToVehicleId[reg];
    let pushDocs = [];
    if (vehicleId) {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      pushDocs = await pushColl.find({
        vehicleId,
        receivedAt: { $gte: since },
      }).toArray();

      pushDocs = pushDocs.map(p => {
        let payload = p.payload;
        if (typeof payload === 'string') {
          try { payload = JSON.parse(payload); } catch (_) {}
        }
        const payloadTimestamp = payload?.timestamp ? parseFleetEdgeDateTime(payload.timestamp) : null;
        return { ...p, payload, payloadTimestamp };
      });
    }

    if (!pullDoc.eventDateTime) {
      runSummary.notes.push(`${reg}: Pull sample has no eventDateTime`);
      continue;
    }

    const match = findNearestPush(pushDocs, pullDoc.eventDateTime);

    if (!match) {
      runSummary.pushMissing++;
      runSummary.notes.push(`${reg}: No push match within ${MATCH_WINDOW_MS / 60000} min window (vehicleId=${vehicleId}, pushDocs=${pushDocs.length})`);
      await diffColl.insertOne({
        runId, reg,
        pullSampleId: pullDoc._id,
        pushDocId: null,
        pullTimestamp: pullDoc.eventDateTime,
        pushTimestamp: null,
        timeOffsetSeconds: null,
        field: 'MATCH',
        pullValue: null, pushValue: null,
        delta: null, withinTolerance: false,
        note: 'MISSING_IN_PUSH',
        createdAt: new Date(),
      });
      continue;
    }

    runSummary.pushMatched++;
    const pushDoc = match.doc;
    const payload = pushDoc.payload || {};

    const pushOdo = payload.distanceTravelled ?? payload.odometer ?? payload.vehiclePerformance?.distanceTravelled ?? null;
    const pushFuel = payload.fuelLevel ?? payload.primaryFuelLevel ?? payload.vehicleEfficiency?.fuelConsumed ?? null;
    const pushSpeed = payload.speed ?? payload.averageSpeed ?? payload.vehicleEfficiency?.averageSpeed ?? null;
    const pushLat = payload.latitude ?? payload.gpsLatitude ?? payload.vehicleEfficiency?.offline?.latitude ?? null;
    const pushLon = payload.longitude ?? payload.gpsLongitude ?? payload.vehicleEfficiency?.offline?.longitude ?? null;

    const comparisons = [
      { field: 'odometer', pullValue: pullDoc.odometer, pushValue: pushOdo, tolerance: TOLERANCES.odometer },
      { field: 'primaryFuelLevel', pullValue: pullDoc.primaryFuelLevel, pushValue: pushFuel, tolerance: TOLERANCES.primaryFuelLevel },
      { field: 'speed', pullValue: pullDoc.speed, pushValue: pushSpeed, tolerance: TOLERANCES.speed },
      { field: 'latitude', pullValue: pullDoc.latitude, pushValue: pushLat, tolerance: TOLERANCES.latitude },
      { field: 'longitude', pullValue: pullDoc.longitude, pushValue: pushLon, tolerance: TOLERANCES.longitude },
      { field: 'eventDateTime', pullValue: pullDoc.eventDateTime, pushValue: pushDoc.payloadTimestamp || pushDoc.dataTimestamp, tolerance: MATCH_WINDOW_MS },
    ];

    for (const comp of comparisons) {
      const result = compareField(comp.field, comp.pullValue, comp.pushValue, comp.tolerance);

      await diffColl.insertOne({
        runId, reg,
        pullSampleId: pullDoc._id,
        pushDocId: pushDoc._id,
        pullTimestamp: pullDoc.eventDateTime,
        pushTimestamp: pushDoc.payloadTimestamp || pushDoc.dataTimestamp,
        timeOffsetSeconds: match.offsetSeconds,
        field: comp.field,
        pullValue: comp.pullValue,
        pushValue: comp.pushValue,
        delta: result.delta,
        withinTolerance: result.withinTolerance,
        createdAt: new Date(),
      });

      if (!result.withinTolerance) {
        runSummary.fieldsOutOfTolerance[comp.field] = (runSummary.fieldsOutOfTolerance[comp.field] || 0) + 1;
      }
    }

    console.log(`[compare] ${reg} matched push (offset ${match.offsetSeconds}s)`);
  }

  runSummary.finishedAt = new Date();
  await runColl.insertOne(runSummary);

  await client.close();

  console.log('\n[compare] === Run Summary ===');
  console.log(`Run ID: ${runId}`);
  console.log(`Pull samples: ${runSummary.pullCount}`);
  console.log(`Push matched: ${runSummary.pushMatched}`);
  console.log(`Push missing: ${runSummary.pushMissing}`);
  console.log('Fields out of tolerance:', JSON.stringify(runSummary.fieldsOutOfTolerance, null, 2));
  if (runSummary.notes.length) {
    console.log('Notes:');
    runSummary.notes.forEach(n => console.log('  -', n));
  }
  console.log('[compare] Done.');
}

run().catch(err => {
  console.error('[compare] Fatal error:', err.message);
  process.exit(1);
});
