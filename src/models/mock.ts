/** A deterministic, scripted mock model: no network, no key. */
import { functionModel, type ScriptedReply } from '@future-agi/omega-core/testing';
import type { ModelRequest } from '@future-agi/omega-core';
import type { AgentRole } from './config.js';
import type { RoleModel } from './index.js';

export type MockReply = ScriptedReply | string;
/** Receives the last user prompt (and the whole request) and returns text or a reply with tool calls. */
export type MockResponder = (
  prompt: string,
  request: ModelRequest,
) => MockReply | Promise<MockReply>;
export type MockScript = Readonly<Partial<Record<AgentRole, MockResponder>>>;

/** The last user message's text in a model request. */
export function lastUserText(request: Pick<ModelRequest, 'messages'>): string {
  for (let i = request.messages.length - 1; i >= 0; i -= 1) {
    const message = request.messages[i];
    if (message?.role === 'user') {
      return typeof message.content === 'string'
        ? message.content
        : message.content.map((part) => ('text' in part ? String(part.text) : '')).join('');
    }
  }
  return '';
}

/** A plausible canned JSON answer used when a role has no scripted responder. */
export function defaultMockAnswer(role: AgentRole): string {
  return JSON.stringify({
    role,
    verdict: 'undecided',
    confidence: 0.5,
    summary: `mock ${role} answer`,
  });
}

export function createMockModel(script: MockScript = {}, role: AgentRole = 'judge'): RoleModel {
  const id = `nc-mock-${role}`;
  const responder = script[role];
  const provider = functionModel({
    id,
    respond: (request) =>
      responder === undefined ? defaultMockAnswer(role) : responder(lastUserText(request), request),
  });
  return { provider, id, modelName: `mock-${role}`, role };
}
