import { describe, expect, it } from 'vitest';
import { childToolNames, normalizeWorkflowStart, workflowParameters } from './SubagentProtocol';

describe('SubagentProtocol tool schemas', () => {
  it('uses object-root schemas that OpenAI-compatible providers can accept', () => {
    expect(workflowParameters).toMatchObject({
      type: 'object',
      required: ['action'],
      properties: { action: { type: 'string', enum: ['start', 'list', 'status', 'results', 'cancel', 'resume', 'finalize'] } },
      additionalProperties: false,
    });
    expect(workflowParameters).not.toHaveProperty('anyOf');
    expect(workflowParameters).not.toHaveProperty('properties.nodes.items.properties.role');
    expect(workflowParameters).toHaveProperty('properties.nodes.items.properties.tools', expect.objectContaining({
      maxItems: childToolNames.length,
      items: expect.objectContaining({ enum: childToolNames }),
    }));
    expect(normalizeWorkflowStart({ action: 'start', nodes: [{ id: 'a', task: 'Inspect the API', role: 'reviewer' }] })).toBeNull();
    expect(normalizeWorkflowStart({ action: 'start', nodes: [{ id: 'a', task: 'Inspect the API', tools: ['web_search', 'lsp_symbols'] }] }))
      .toMatchObject({ nodes: [{ id: 'a', tools: ['web_search', 'lsp_symbols'] }] });
  });
});
