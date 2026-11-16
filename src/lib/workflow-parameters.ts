/**
 * Workflow Parameters — declare named parameters on a workflow so
 * sub-workflow callers can pass arguments explicitly (like function
 * parameters in code), instead of passing implicit triggerData.
 *
 * Strictly additive: a new file. No existing code is modified.
 *
 * The existing `variables` field on WorkflowDefinition already
 * supports typed variables (string/number/boolean/object/array).
 * This module adds the concept of "parameters" — variables that are
 * explicitly exposed as inputs when the workflow is called as a
 * sub-workflow. Parameters are stored in the workflow definition as
 * `variables` with a `__isParameter: true` flag in their defaultValue
 * wrapper.
 *
 * The sub_workflow node's property panel will show parameter fields
 * when the target workflow has declared parameters — like a function
 * call with named arguments.
 *
 * Usage:
 *   1. Open a workflow and declare parameters via the "Parameters"
 *      panel (a new section in the property panel when no node is
 *      selected).
 *   2. Save the workflow.
 *   3. In another workflow, add a sub_workflow node and select the
 *      workflow with parameters. The property panel shows the
 *      declared parameters as input fields.
 *   4. Fill in the parameter values. When executed, the sub-workflow
 *      receives the values in its triggerData, keyed by parameter
 *      name.
 */

import type { WorkflowDefinition, WorkflowVariable } from '@/lib/types'

/**
 * Check whether a workflow variable is a parameter (exposed to
 * sub-workflow callers) vs an internal variable.
 */
export function isParameter(variable: WorkflowVariable): boolean {
  // Parameters are identified by having a special wrapper object as
  // their defaultValue: { __isParameter: true, default: <value> }
  if (variable.defaultValue && typeof variable.defaultValue === 'object' && !Array.isArray(variable.defaultValue)) {
    const wrapper = variable.defaultValue as Record<string, unknown>
    return wrapper.__isParameter === true
  }
  return false
}

/**
 * Get the default value from a parameter variable (unwraps the
 * __isParameter wrapper).
 */
export function getParameterDefault(variable: WorkflowVariable): unknown {
  if (!isParameter(variable)) return variable.defaultValue
  const wrapper = variable.defaultValue as Record<string, unknown>
  return wrapper.default ?? null
}

/**
 * Declare a workflow variable as a parameter. Returns a new variable
 * object with the __isParameter wrapper. Pure function.
 */
export function makeParameter(variable: WorkflowVariable): WorkflowVariable {
  return {
    ...variable,
    defaultValue: {
      __isParameter: true,
      default: variable.defaultValue,
    },
  }
}

/**
 * Undeclare a parameter (convert back to a regular variable).
 * Returns a new variable object without the wrapper. Pure function.
 */
export function unmakeParameter(variable: WorkflowVariable): WorkflowVariable {
  if (!isParameter(variable)) return variable
  return {
    ...variable,
    defaultValue: getParameterDefault(variable),
  }
}

/**
 * Get all parameters from a workflow definition.
 */
export function getParameters(definition: WorkflowDefinition): WorkflowVariable[] {
  return (definition.variables ?? []).filter(isParameter)
}

/**
 * Get all internal (non-parameter) variables from a workflow definition.
 */
export function getInternalVariables(definition: WorkflowDefinition): WorkflowVariable[] {
  return (definition.variables ?? []).filter(v => !isParameter(v))
}

/**
 * Build the triggerData for a sub-workflow call, merging the
 * caller's provided parameter values with the defaults.
 *
 * The resulting object is passed as `triggerData` to the child
 * execution, keyed by parameter name:
 *   { paramName: callerValue, otherParam: defaultValue }
 *
 * Pure function — used by the execution engine.
 */
export function buildParameterInput(
  definition: WorkflowDefinition,
  callerValues: Record<string, unknown>,
): Record<string, unknown> {
  const params = getParameters(definition)
  const result: Record<string, unknown> = {}
  for (const param of params) {
    const name = param.name
    if (name in callerValues) {
      result[name] = callerValues[name]
    } else {
      result[name] = getParameterDefault(param)
    }
  }
  return result
}

/**
 * Validate caller-provided parameter values against the declared
 * parameter types. Returns a list of errors (empty = valid).
 *
 * Pure function — used by the execution engine before calling.
 */
export function validateParameterInput(
  definition: WorkflowDefinition,
  callerValues: Record<string, unknown>,
): string[] {
  const errors: string[] = []
  const params = getParameters(definition)
  for (const param of params) {
    const value = callerValues[param.name]
    if (value === undefined || value === null) {
      // Missing — use default (allowed).
      continue
    }
    // Type-check the value.
    const expectedType = param.type
    const actualType = Array.isArray(value) ? 'array' : typeof value
    if (expectedType === 'string' && actualType !== 'string') {
      errors.push(`Parameter "${param.name}" expects a string, got ${actualType}`)
    } else if (expectedType === 'number' && actualType !== 'number') {
      errors.push(`Parameter "${param.name}" expects a number, got ${actualType}`)
    } else if (expectedType === 'boolean' && actualType !== 'boolean') {
      errors.push(`Parameter "${param.name}" expects a boolean, got ${actualType}`)
    } else if (expectedType === 'array' && actualType !== 'array') {
      errors.push(`Parameter "${param.name}" expects an array, got ${actualType}`)
    } else if (expectedType === 'object' && (actualType === 'string' || actualType === 'number' || actualType === 'boolean' || actualType === 'array')) {
      errors.push(`Parameter "${param.name}" expects an object, got ${actualType}`)
    }
  }
  return errors
}

/**
 * Generate a human-readable parameter list for the sub_workflow
 * property panel. Returns an array of { name, type, required,
 * defaultValue } for display.
 */
export function describeParameters(definition: WorkflowDefinition): Array<{
  name: string
  type: string
  required: boolean
  defaultValue: unknown
}> {
  return getParameters(definition).map(p => {
    const defaultVal = getParameterDefault(p)
    return {
      name: p.name,
      type: p.type,
      // A parameter is required when its wrapper has no `default` key
      // (i.e., the default is null/undefined and there's no fallback).
      required: defaultVal === null || defaultVal === undefined,
      defaultValue: defaultVal,
    }
  })
}
