import { describe, expect, it } from 'vitest';
import {
  buildChildEnv,
  buildTirionArgs,
  classifyExit,
  findSessionId,
  fixPrompt,
  isRetryable,
  parseKillAfter,
  parseResult,
  summarizeResult,
} from './run-fix.js';

/** Trimmed from a real `--format result-json` file written by tirion 0.5.0.983. */
const COMPLETED = {
  schema_version: 1,
  session_id: 'sess_f18515b6436f74bc',
  outcome: { status: 'completed' },
  exit_code: 0,
  exit_classification: 'success',
  turn_ids: ['turn-1'],
  final_text: 'I added a docstring.',
  stop_reason: 'end_turn',
  tools: { calls: 3, successes: 3, errors: 0, denials: 0 },
  permissions: { mode: 'allow-and-record', auto_approved: 0, denied: 0 },
  provider: 'claude_code',
  configured_model: 'claude-sonnet-5-5',
  effective_model: 'claude-haiku-5-5',
  model_steps: 4,
  sandbox_degraded: false,
  approval_bypass: false,
  effective_restrictions: { max_model_requests: 15 },
  usage: {
    pricing_status: [],
    session: {
      input_tokens: 79491,
      output_tokens: 978,
      reasoning_output_tokens: 358,
      cached_input_tokens: 39333,
      estimated_usd_micros: 84328,
      provider_requests: [],
    },
    turn: { input_tokens: 79491, output_tokens: 978 },
  },
};

/** A run killed with SIGTERM omits stop_reason, effective_model, turn_ids and final_text. */
const CANCELLED = {
  schema_version: 1,
  session_id: 'sess_e9210463915afc27',
  outcome: { status: 'cancelled' },
  exit_code: 143,
  exit_classification: 'cancelled',
  configured_model: 'claude-sonnet-5-5',
  model_steps: 1,
  usage: { session: { input_tokens: 18216, output_tokens: 118 } },
};

describe('classifyExit', () => {
  it.each([
    [0, 'done'],
    [1, 'incomplete'],
    [2, 'usage-error'],
    [3, 'not-found'],
    [75, 'retry-safe'],
    [130, 'killed'],
    [143, 'killed'],
    [42, 'unknown'],
  ] as const)('maps exit %i to %s', (code, cls) => {
    expect(classifyExit(code)).toBe(cls);
  });

  it('treats a signal death without an exit code as killed', () => {
    expect(classifyExit(null, 'SIGKILL')).toBe('killed');
    expect(classifyExit(null)).toBe('unknown');
  });

  it('only retries connection loss and kills', () => {
    expect(isRetryable('retry-safe')).toBe(true);
    expect(isRetryable('killed')).toBe(true);
    expect(isRetryable('done')).toBe(false);
    expect(isRetryable('incomplete')).toBe(false);
  });
});

describe('parseResult', () => {
  it('reads status, session id and token usage from a completed run', () => {
    const r = parseResult(JSON.stringify(COMPLETED));
    expect(r.outcome.status).toBe('completed');
    expect(r.session_id).toBe('sess_f18515b6436f74bc');
    expect(r.usage?.session?.input_tokens).toBe(79491);
    expect(summarizeResult(r)).toContain('tokens in=79491 (cached 39333) out=978 est_usd=0.0843');
  });

  it('accepts the fields a cancelled run leaves out, or nulls', () => {
    const r = parseResult(JSON.stringify(CANCELLED));
    expect(r.outcome.status).toBe('cancelled');
    expect(summarizeResult(r)).toContain('model=claude-sonnet-5-5->?');
    const nulls = parseResult(JSON.stringify({ ...CANCELLED, effective_model: null }));
    expect(nulls.effective_model).toBeNull();
  });

  it('summarizes a minimal result without optional blocks', () => {
    const r = parseResult(
      JSON.stringify({ schema_version: 1, session_id: 'sess_abcd', outcome: { status: 'x' } }),
    );
    expect(summarizeResult(r)).toBe(
      'exit_classification=? model=?->? tools n/a permissions n/a tokens n/a',
    );
  });

  it('rejects a result without a session id', () => {
    expect(() => parseResult(JSON.stringify({ ...COMPLETED, session_id: '' }))).toThrow();
  });
});

describe('buildTirionArgs', () => {
  it('builds the headless command with the spike defaults', () => {
    expect(buildTirionArgs({ repoDir: '/repo', resultFile: '/tmp/r.json' })).toEqual([
      '--prompt',
      '-',
      '--cd',
      '/repo',
      '--mode',
      'build',
      '--format',
      'result-json',
      '--result-file',
      '/tmp/r.json',
      '--max-model-requests',
      '15',
      '--timeout',
      '900',
      '--prompt-permission-mode',
      'allow-and-record',
      '--allow-network=github.com',
    ]);
  });

  it('puts --resume first when resuming', () => {
    const args = buildTirionArgs({
      repoDir: '/repo',
      resultFile: '/tmp/r.json',
      resumeSessionId: 'sess_e9210463915afc27',
      maxModelRequests: 5,
      timeoutSeconds: 60,
      allowNetwork: 'example.org',
    });
    expect(args.slice(0, 2)).toEqual(['--resume', 'sess_e9210463915afc27']);
    expect(args).toContain('5');
    expect(args).toContain('60');
    expect(args.at(-1)).toBe('--allow-network=example.org');
  });
});

describe('helpers', () => {
  it('passes only allowlisted variables to the child', () => {
    const env = buildChildEnv({ PATH: '/bin', HOME: '/home/x', SOME_API_KEY: 'placeholder' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/home/x' });
  });

  it('finds the session id in stderr', () => {
    expect(findSessionId('tirion: session sess_e9210463915afc27\n')).toBe('sess_e9210463915afc27');
    expect(findSessionId('nothing here')).toBeUndefined();
  });

  it('parses --kill-after', () => {
    expect(parseKillAfter(['--kill-after=4'])).toBe(4);
    expect(parseKillAfter(['--kill-after=2.5'])).toBe(2.5);
    expect(parseKillAfter(['--kill-after=soon'])).toBeUndefined();
  });

  it('names every function in the prompt', () => {
    const p = fixPrompt('a.py', ['f', 'g']);
    expect(p).toContain('In a.py');
    expect(p).toContain('`f` and `g`');
  });
});
