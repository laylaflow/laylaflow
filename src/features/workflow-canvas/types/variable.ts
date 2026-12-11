export type VariableType = 'string' | 'number' | 'boolean' | 'json' | 'secret';

export interface WorkflowVariable {
  id: string;
  key: string;
  value: string;
  type: VariableType;
  isSecret: boolean;
  description?: string;
  updatedAt: string;
}
