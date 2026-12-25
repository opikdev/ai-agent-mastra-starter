import { runEvals } from '@mastra/core/evals';
import { Mastra } from '@mastra/core/mastra';
import type { RequestContext } from '@mastra/core/request-context';
import { InMemoryStore } from '@mastra/core/storage';
import { runOptions } from '../src/agent/context.ts';
import { agentId, createNotesAssistant } from '../src/agent/notes-assistant.ts';
import type { Config } from '../src/config.ts';
import type { Limits } from '../src/limits.ts';
import type { EvalCase } from './cases.ts';
import { createMemoryNotes } from './memory-notes.ts';

export interface CaseResult {
  name: string;
  passed: boolean;
  failedGates: string[];
}

export interface EvalReport {
  results: CaseResult[];
  passRate: number;
}

interface RunOptions {
  config: Pick<Config, 'AGENT_MODEL' | 'GUARDRAIL_MODEL'>;
  limits: Limits;
  cases: EvalCase[];
  beforeCase?: (testCase: EvalCase) => void;
  onResult?: (result: CaseResult) => void;
}

/** IDs come from the case name, so reordering or adding cases never changes them. */
export function caseKey(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-');
}

export function noteId(caseName: string, position: number): string {
  return `note_${caseKey(caseName)}_${position}`;
}

/** Runs each case against the real agent, with that case's notes in memory. */
export async function runCases({
  config,
  limits,
  cases,
  beforeCase,
  onResult,
}: RunOptions): Promise<EvalReport> {
  const assistant = createNotesAssistant({
    model: config.AGENT_MODEL,
    guardrailModel: config.GUARDRAIL_MODEL,
    memoryMessages: limits.memoryMessages,
  });
  const mastra = new Mastra({
    agents: { [agentId]: assistant },
    storage: new InMemoryStore(),
    logger: false,
  });
  const agent = mastra.getAgent(agentId);
  const results: CaseResult[] = [];

  for (const testCase of cases) {
    const key = caseKey(testCase.name);
    const notes = createMemoryNotes(
      testCase.notes.map((note, position) => ({ id: noteId(testCase.name, position), ...note })),
    );
    const { requestContext, ...targetOptions } = runOptions({
      context: { userId: `usr_eval_${key}`, notes },
      threadId: `thr_eval_${key}`,
      limits,
      tracing: { recordContent: false },
    });

    beforeCase?.(testCase);
    const outcome = await runEvals({
      target: agent,
      // runEvals types each item's request context as untyped.
      data: [{ input: testCase.input, requestContext: requestContext as RequestContext }],
      gates: testCase.gates,
      targetOptions,
    });
    const failedGates = (outcome.gateResults ?? [])
      .filter((gate) => !gate.passed)
      .map((gate) => gate.id);
    const result = { name: testCase.name, passed: outcome.verdict === 'passed', failedGates };
    results.push(result);
    onResult?.(result);
  }

  await mastra.shutdown();
  const passed = results.filter((result) => result.passed).length;
  return { results, passRate: results.length === 0 ? 0 : passed / results.length };
}
