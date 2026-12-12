/** Window events the canvas pieces use to open each other without sharing state. */
export const OPEN_AI_CHAT_EVENT = 'laylaflow:open-ai-chat'
/** Open the "add a step" picker with no connection to an existing step (top bar, empty canvas, Start from scratch). */
export const OPEN_NODE_PICKER_EVENT = 'laylaflow:open-node-picker'

/** Opens the Workflow Doctor (from the ⋮ menu in the top bar). */
export const OPEN_DOCTOR_EVENT = 'laylaflow:open-doctor'
/** Opens the import dialog (from the ⋮ menu in the top bar). */
export const OPEN_IMPORT_EVENT = 'laylaflow:open-import'
/** Shows or hides the version review panel (from the ⋮ menu in the top bar). */
export const TOGGLE_REVIEW_EVENT = 'laylaflow:toggle-review'
/** Opens the Simple workflow wizard (from the ⋮ menu in the top bar). */
export const OPEN_SIMPLE_WIZARD_EVENT = 'laylaflow:open-simple-wizard'

/** A card asks for its settings to open (for example when every Tool port is already in use). */
export const OPEN_NODE_PROPERTIES_EVENT = 'laylaflow:open-node-properties'
