export type ToolDefinition = { name: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, boolean>; scope: 'read'|'write'|'delete' };
export const tools: ToolDefinition[];
export function validateTool(name: string, args: unknown): ToolDefinition;
