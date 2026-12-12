import type { Edge, Node } from '@xyflow/react';
import type { UniversalNodeData } from '../types/workflow-node';

export function canConnectNodes(
  sourceNode: Node<UniversalNodeData>,
  targetNode: Node<UniversalNodeData>,
  sourceHandle: string,
  targetHandle: string,
  edges: Edge[]
): { allowed: boolean; reason?: string } {
  if (sourceNode.id === targetNode.id) {
    return { allowed: false, reason: 'Cannot connect a node to itself' };
  }

  const duplicate = edges.some(
    (edge) =>
      edge.source === sourceNode.id &&
      edge.target === targetNode.id &&
      edge.sourceHandle === sourceHandle &&
      edge.targetHandle === targetHandle
  );
  if (duplicate) {
    return { allowed: false, reason: 'Connection already exists' };
  }

  const sourcePort =
    sourceNode.data.outputs.find((port) => port.id === sourceHandle) ??
    sourceNode.data.subPorts?.find((port) => port.id === sourceHandle);
  const targetPort = targetNode.data.inputs.find((port) => port.id === targetHandle);

  if (!sourcePort || !targetPort) {
    return { allowed: false, reason: 'Connection references an unknown port' };
  }

  const isSubPort = sourcePort.dataType === 'subnode' || sourceHandle.startsWith('sp-');
  const isSubTarget = targetPort.dataType === 'subnode';

  if (isSubPort || isSubTarget) {
    if (
      !isSubPort ||
      !isSubTarget ||
      sourceNode.data.variant !== 'ai_hub' ||
      targetNode.data.variant !== 'satellite'
    ) {
      return {
        allowed: false,
        reason: 'AI Hub sub-ports can only connect to satellite nodes',
      };
    }
    return { allowed: true };
  }

  const compatible =
    sourcePort.dataType === 'any' ||
    targetPort.dataType === 'any' ||
    sourcePort.dataType === targetPort.dataType ||
    (sourcePort.dataType === 'trigger' && targetPort.dataType === 'json');

  if (!compatible) {
    return {
      allowed: false,
      reason: 'Incompatible port types: ' + sourcePort.dataType + ' → ' + targetPort.dataType,
    };
  }

  // Fan-out and fan-in are intentional: ports have no single-connection limit.
  return { allowed: true };
}
