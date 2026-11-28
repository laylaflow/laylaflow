'use client'

// Barrel: the Office workspaces used to live in a single 1,000+ line file;
// they are now one module per area. Re-exports keep the public surface
// (`virtual-office-page` imports) stable.

export type { OfficeArea } from './office-workspace-sidebar'
export { OfficeWorkspaceSidebar } from './office-workspace-sidebar'
export type { OfficeDepartment } from './office-departments-panel'
export { OfficeDepartmentsPanel } from './office-departments-panel'
export { OfficeTriggersWorkspace } from './office-triggers-workspace'
export { OfficeIntegrationsWorkspace } from './office-integrations-workspace'
export { OfficeEmployeesWorkspace } from './office-employees-workspace'
export type { OfficeAssignedTask } from './office-assigned-work-panel'
export { OfficeAssignedWorkPanel } from './office-assigned-work-panel'
export { OfficeActivityWorkspace } from './office-activity-workspace'
