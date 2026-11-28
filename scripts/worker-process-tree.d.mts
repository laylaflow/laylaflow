export interface WorkerProcessDescendant {
  pid: number
  depth: number
}

export declare function collectProcessDescendants(rootPid: number, processTable: string): WorkerProcessDescendant[]
export declare function stopProcessTree(rootPid: number): void
