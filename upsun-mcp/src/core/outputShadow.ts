/**
 * Checks tool outputs against their schemas and reports the mismatches, without changing any
 * tool result.
 */

import { addSpanEvent } from './telemetry.js';
import { createLogger } from './logger.js';
import { LruCache } from './lruCache.js';
import { reportWarning } from './errorReporting.js';
import { checkOutput, outputSchemaFor } from './outputSchemas.js';
import type { Finding } from './outputSchemas.js';

const log = createLogger('MCP:OutputShadow');

// A larger output costs too much to parse a second time.
const MAX_TEXT_LENGTH = 512 * 1024;

// A spec mismatch lasts for days: one report per hour keeps Sentry's "last seen" current.
export const REPORT_WINDOW_MS = 60 * 60 * 1000;
const MAX_TRACKED_FINDINGS = 500;

/** The JSON text of a successful tool result, or undefined for any other result. */
function outputText(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) {
    return undefined;
  }
  const { content, isError } = result as { content?: unknown; isError?: unknown };
  if (isError === true || !Array.isArray(content)) {
    return undefined;
  }
  const [first] = content as { type?: unknown; text?: unknown }[];
  return first?.type === 'text' && typeof first.text === 'string' ? first.text : undefined;
}

export class OutputShadow {
  // The value is the report time: LruCache.get refreshes the idle time on each hit.
  private readonly reported = new LruCache<number>(MAX_TRACKED_FINDINGS, REPORT_WINDOW_MS);

  /**
   * Checks the output of a tool call that has a schema, and returns the findings that it
   * reported. Never throws and never changes the result.
   */
  validate(tool: string, params: unknown, result: unknown): Finding[] {
    try {
      const args = (params ?? {}) as Record<string, unknown>;
      if (args.full === true || !outputSchemaFor(tool, args)) {
        return [];
      }
      const text = outputText(result);
      if (text === undefined || text.length > MAX_TEXT_LENGTH) {
        return [];
      }
      const findings = checkOutput(tool, JSON.parse(text), args);
      for (const finding of findings) {
        addSpanEvent('tool.output.mismatch', { tool, ...definedAttributes(finding) });
      }
      return findings.filter(finding => this.report(tool, finding));
    } catch (error) {
      // A schema that cannot run is a bug of this server, not of the API.
      log.warn(`Output check of ${tool} failed:`, error);
      return [];
    }
  }

  /** Reports a finding once per window. Returns false when the window already has it. */
  private report(tool: string, finding: Finding): boolean {
    const key = `${finding.kind}|${tool}|${finding.path}|${finding.code}`;
    const now = Date.now();
    const last = this.reported.get(key);
    if (last !== undefined && now - last < REPORT_WINDOW_MS) {
      return false;
    }
    this.reported.set(key, now);

    const { kind, path, code, expected, received } = finding;
    log.warn(
      `Output schema ${kind} in ${tool} at ${path}: ${code}, expected ${expected ?? '-'}, received ${received ?? '-'}`
    );
    if (kind === 'violation') {
      reportWarning(`Output schema violation in ${tool} at ${path}: ${code}`, {
        fingerprint: ['output-schema', tool, path, code],
        tags: { tool, 'output.path': path, 'output.code': code },
        extra: { expected, received },
      });
    }
    return true;
  }
}

function definedAttributes(finding: Finding): Record<string, string> {
  return Object.fromEntries(
    Object.entries(finding).filter((entry): entry is [string, string] => entry[1] !== undefined)
  );
}

export const outputShadow = new OutputShadow();
