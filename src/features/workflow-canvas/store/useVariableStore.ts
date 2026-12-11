import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type { WorkflowVariable, VariableType } from '../types/variable';

export interface CreateVariableInput {
  key: string;
  value: string;
  type: VariableType;
  description?: string;
}

interface VariableState {
  variables: WorkflowVariable[];
  addVariable: (input: CreateVariableInput) => boolean;
  updateVariable: (id: string, patch: Partial<CreateVariableInput>) => boolean;
  deleteVariable: (id: string) => void;
  getResolvedVariables: () => Record<string, unknown>;
}

let idSequence = 0;

function createVariableId(): string {
  idSequence += 1;
  const randomId = globalThis.crypto?.randomUUID?.();
  return randomId ? `var_${randomId}` : `var_${Date.now().toString(36)}_${idSequence.toString(36)}`;
}

function normalizeKey(key: string): string | null {
  const normalized = key.trim().replace(/\s+/g, '_');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(normalized)) return null;
  if (normalized === '__proto__' || normalized === 'prototype' || normalized === 'constructor') return null;
  return normalized;
}

function resolveValue(variable: WorkflowVariable): unknown {
  switch (variable.type) {
    case 'number': {
      if (variable.value.trim() === '') return variable.value;
      const parsed = Number(variable.value);
      return Number.isFinite(parsed) ? parsed : variable.value;
    }
    case 'boolean':
      if (variable.value.toLowerCase() === 'true') return true;
      if (variable.value.toLowerCase() === 'false') return false;
      return variable.value;
    case 'json':
      try {
        return JSON.parse(variable.value) as unknown;
      } catch {
        return variable.value;
      }
    case 'string':
    case 'secret':
      return variable.value;
  }
}

const initialTimestamp = new Date().toISOString();

export const useVariableStore = create<VariableState>()(
  immer((set, get) => ({
    variables: [
      {
        id: 'var-confidence-threshold',
        key: 'confidenceThreshold',
        value: '0.90',
        type: 'number',
        isSecret: false,
        description: 'Minimum AI score for auto-approval',
        updatedAt: initialTimestamp,
      },
      {
        id: 'var-escalation-channel',
        key: 'escalationChannel',
        value: '#refund-escalations',
        type: 'string',
        isSecret: false,
        description: 'Slack alert destination',
        updatedAt: initialTimestamp,
      },
    ],

    addVariable: (input) => {
      const key = normalizeKey(input.key);
      if (!key) return false;

      let added = false;
      set((state) => {
        if (state.variables.some((variable) => variable.key === key)) return;
        state.variables.push({
          id: createVariableId(),
          key,
          value: input.value,
          type: input.type,
          isSecret: input.type === 'secret',
          ...(input.description?.trim() ? { description: input.description.trim() } : {}),
          updatedAt: new Date().toISOString(),
        });
        added = true;
      });
      return added;
    },

    updateVariable: (id, patch) => {
      let updated = false;
      set((state) => {
        const target = state.variables.find((variable) => variable.id === id);
        if (!target) return;

        if (patch.key !== undefined) {
          const key = normalizeKey(patch.key);
          if (!key || state.variables.some((variable) => variable.id !== id && variable.key === key)) return;
          target.key = key;
        }
        if (patch.value !== undefined) target.value = patch.value;
        if (patch.type !== undefined) {
          target.type = patch.type;
          target.isSecret = patch.type === 'secret';
        }
        if (patch.description !== undefined) {
          if (patch.description.trim()) target.description = patch.description.trim();
          else delete target.description;
        }
        target.updatedAt = new Date().toISOString();
        updated = true;
      });
      return updated;
    },

    deleteVariable: (id) =>
      set((state) => {
        state.variables = state.variables.filter((variable) => variable.id !== id);
      }),

    getResolvedVariables: () => {
      const resolved: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const variable of get().variables) {
        Object.defineProperty(resolved, variable.key, {
          configurable: false,
          enumerable: true,
          writable: false,
          value: resolveValue(variable),
        });
      }
      return resolved;
    },
  }))
);
