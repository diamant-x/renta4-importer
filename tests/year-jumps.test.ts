import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mapToActivities } from '../src/parser/mapper';
import type { TransferMetadata } from '../src/parser/types';
import { parseRenta4WorkbookSet } from '../src/parser/workbooks';

const reportDir = process.env.R4_REPORT_DIR;
const realReportTest = reportDir ? it : it.skip;

function arrayBuffer(path: string): ArrayBuffer {
  const bytes = readFileSync(path);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

describe('opt-in multi-year report summary', () => {
  // R4_REPORT_DIR=/path/to/exports npm test -- tests/year-jumps.test.ts
  realReportTest('lists fund conversions grouped by year jump', () => {
    const files = readdirSync(reportDir!)
      .filter((name) => /\.xlsx?$/i.test(name))
      .sort();
    const operations = files.filter((name) => /FndIntegrados/i.test(name));
    const statements = files.filter((name) => /Patrimonio/i.test(name));
    const parsed = parseRenta4WorkbookSet(
      operations.map((name) => arrayBuffer(join(reportDir!, name))),
      statements.map((name) => arrayBuffer(join(reportDir!, name))),
    );
    const mapped = mapToActivities(parsed);
    const lines: string[] = [
      `Files: ${operations.length} operations, ${statements.length} statements`,
      `Operations ${JSON.stringify(parsed.parserDiagnostics.operationsDateRange)}`,
      `Duplicate rows skipped: ${parsed.parserDiagnostics.duplicateRowsSkipped}`,
    ];
    const byJump = new Map<string, string[]>();
    for (const group of mapped.groups) {
      if (group.category !== 'Fund conversion') continue;
      const transfer = (group.activities[0]?.metadata as {
        transfer?: TransferMetadata;
      })?.transfer;
      if (!transfer) continue;
      const outYear = transfer.sourceOperationDate.slice(0, 4);
      const inYear = transfer.destinationOperationDate.slice(0, 4);
      const key = outYear === inYear ? `${outYear} (same year)` : `${outYear}->${inYear}`;
      const [out, into] = group.activities;
      byJump.set(key, [
        ...(byJump.get(key) ?? []),
        `${group.summary} | ${out?.quantity} units -> ${into?.quantity} units | ` +
          `out ${transfer.sourceOperationDate}, in ${transfer.destinationOperationDate}, posted ${group.date}`,
      ]);
    }
    for (const [jump, rows] of [...byJump].sort()) {
      lines.push(`\n${jump}: ${rows.length}`, ...rows.map((row) => `  - ${row}`));
    }
    const unmatched = mapped.groups.filter(
      (group) => group.category === 'Unmatched fund transfer operation',
    );
    lines.push(`\nUnmatched transfer legs: ${unmatched.length}`);
    for (const group of unmatched) {
      lines.push(`  - ${group.date} ${group.summary}`);
    }
    console.log(lines.join('\n'));
    expect(operations.length).toBeGreaterThan(0);
    expect(statements.length).toBeGreaterThan(0);
    expect(mapped.diagnostics.mapper.conversionMatches).toBeGreaterThan(0);
  }, 30_000);
});
