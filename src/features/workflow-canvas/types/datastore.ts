export interface DataStoreRecord {
  id: string;
  namespace: string;
  key: string;
  value: unknown;
  updatedAt: string;
}

export interface WorkflowExecutionContext {
  vars: Record<string, unknown>;
  secrets: Record<string, string>;
  store: Record<string, Record<string, unknown>>;
  nodes: Record<string, Record<string, unknown>>;
}
