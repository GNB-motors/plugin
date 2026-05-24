/**
 * FleetEdge Comparison Report Generator
 * ─────────────────────────────────────
 * Reads the latest comparison run and prints a human-readable Markdown report.
 */

const { MongoClient } = require('mongodb');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/test?directConnection=true';

async function run() {
  const client = new MongoClient(MONGO_URI);
  await client.connect();
  const db = client.db();

  const runColl = db.collection('comparison_runs');
  const diffColl = db.collection('comparison_diffs');

  const latestRun = await runColl.findOne({}, { sort: { startedAt: -1 } });
  if (!latestRun) {
    console.log('[report] No comparison runs found.');
    await client.close();
    return;
  }

  const diffs = await diffColl.find({ runId: latestRun.runId }).toArray();

  let md = `# FleetEdge Comparison Report\n`;
  md += `**Run ID:** \`${latestRun.runId}\`  \n`;
  md += `**Started:** ${latestRun.startedAt?.toISOString?.() || latestRun.startedAt}  \n`;
  md += `**Finished:** ${latestRun.finishedAt?.toISOString?.() || latestRun.finishedAt}  \n\n`;

  md += `## Summary\n\n`;
  md += `| Metric | Value |\n`;
  md += `|--------|-------|\n`;
  md += `| Pull samples | ${latestRun.pullCount} |\n`;
  md += `| Push matched | ${latestRun.pushMatched} |\n`;
  md += `| Push missing | ${latestRun.pushMissing} |\n`;

  if (Object.keys(latestRun.fieldsOutOfTolerance).length) {
    md += `\n### Fields Out of Tolerance\n\n`;
    md += `| Field | Count |\n`;
    md += `|-------|-------|\n`;
    for (const [field, count] of Object.entries(latestRun.fieldsOutOfTolerance)) {
      md += `| ${field} | ${count} |\n`;
    }
  } else {
    md += `\n✅ All matched fields within tolerance.\n`;
  }

  if (latestRun.notes.length) {
    md += `\n### Notes\n\n`;
    for (const note of latestRun.notes) {
      md += `- ${note}\n`;
    }
  }

  const byReg = {};
  for (const d of diffs) {
    if (!byReg[d.reg]) byReg[d.reg] = [];
    byReg[d.reg].push(d);
  }

  for (const reg of latestRun.regs) {
    md += `\n## ${reg}\n\n`;
    const regDiffs = byReg[reg] || [];
    const missing = regDiffs.find(d => d.note === 'MISSING_IN_PUSH');

    if (missing) {
      md += `⚠️ **No matching push doc found** within 5-minute window.\n\n`;
      continue;
    }

    md += `| Field | Pull Value | Push Value | Delta | Tolerance | Status |\n`;
    md += `|-------|-----------|-----------|-------|-----------|--------|\n`;

    for (const d of regDiffs) {
      if (d.field === 'MATCH') continue;
      const status = d.withinTolerance ? '✅' : '❌';
      const pullVal = d.pullValue != null ? (typeof d.pullValue === 'number' ? d.pullValue.toFixed(2) : String(d.pullValue).slice(0, 30)) : 'null';
      const pushVal = d.pushValue != null ? (typeof d.pushValue === 'number' ? d.pushValue.toFixed(2) : String(d.pushValue).slice(0, 30)) : 'null';
      const delta = d.delta != null ? (typeof d.delta === 'number' ? d.delta.toFixed(4) : String(d.delta)) : '—';
      md += `| ${d.field} | ${pullVal} | ${pushVal} | ${delta} | ${d.field === 'eventDateTime' ? '5min' : 'see spec'} | ${status} |\n`;
    }
  }

  console.log(md);

  const discordWebhook = process.env.DISCORD_WEBHOOK_LOGS;
  if (discordWebhook) {
    try {
      await fetch(discordWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: md.slice(0, 1990) }),
      });
      console.log('[report] Posted to Discord.');
    } catch (err) {
      console.warn('[report] Discord post failed:', err.message);
    }
  }

  await client.close();
}

run().catch(err => {
  console.error('[report] Fatal error:', err.message);
  process.exit(1);
});
