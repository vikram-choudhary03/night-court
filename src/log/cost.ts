import { type CostData, CostDataSchema, type CourtEvent } from '../contracts/events.js';

export interface ModelCost {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface CostTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Per-model totals, in the order each model was first seen. */
  byModel: ModelCost[];
}

/** Running token totals over `cost` events. */
export class CostTally {
  private readonly models = new Map<string, ModelCost>();

  /** Adds one model call. */
  add(cost: CostData): void {
    const entry = this.models.get(cost.model) ?? {
      model: cost.model,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    entry.calls += 1;
    entry.inputTokens += cost.inputTokens;
    entry.outputTokens += cost.outputTokens;
    this.models.set(cost.model, entry);
  }

  /** Adds the event's cost if it is a valid `cost` event; returns whether it counted. */
  addEvent(event: CourtEvent): boolean {
    if (event.type !== 'cost') return false;
    const parsed = CostDataSchema.safeParse(event.data);
    if (!parsed.success) return false;
    this.add(parsed.data);
    return true;
  }

  totals(): CostTotals {
    const byModel = [...this.models.values()].map((entry) => ({ ...entry }));
    return {
      calls: byModel.reduce((sum, entry) => sum + entry.calls, 0),
      inputTokens: byModel.reduce((sum, entry) => sum + entry.inputTokens, 0),
      outputTokens: byModel.reduce((sum, entry) => sum + entry.outputTokens, 0),
      byModel,
    };
  }
}

/** Totals over a list of events. */
export function tallyCosts(events: Iterable<CourtEvent>): CostTotals {
  const tally = new CostTally();
  for (const event of events) tally.addEvent(event);
  return tally.totals();
}
