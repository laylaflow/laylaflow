'use client'

/**
 * Shown right after a step for an app that is not connected yet is added.
 * Apps that sign in with OAuth go through the provider and come back to this
 * workflow; apps that use a key or token open the usual add-credential form here.
 */
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AddCredentialDialog } from '@/components/integrations/credentials-page'
import { ApiClientError, api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { savePendingConnect, clearPendingConnect } from '@/lib/connect-return'

export interface ConnectPromptTarget { nodeId: string; integrationKey: string }

export function ConnectAppPrompt({ target, onClose }: { target: ConnectPromptTarget | null; onClose: () => void }) {
  const integrations = useAppStore(s => s.integrations)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const saveWorkflow = useAppStore(s => s.saveWorkflow)
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const [busy, setBusy] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const credentialCount = useRef(0)

  // Remember how many connections existed, so a newly added one can be told apart.
  useEffect(() => {
    if (target) credentialCount.current = useAppStore.getState().credentials.length
  }, [target])

  const integration = target ? integrations.find(i => i.key === target.integrationKey) : undefined
  const name = integration?.name ?? target?.integrationKey ?? 'this app'

  async function connectWithOAuth() {
    if (!target || !selectedProjectId || !selectedWorkflowId) { toast.error('Open a workflow in a project first'); return }
    setBusy(true)
    try {
      // The browser leaves for the provider, so keep the work done so far and remember where to come back to.
      const saved = await saveWorkflow()
      if (!saved) { setBusy(false); return }
      const remembered = savePendingConnect({ workflowId: selectedWorkflowId, nodeId: target.nodeId, projectId: selectedProjectId, integrationKey: target.integrationKey })
      if (!remembered) toast.message('You will land on the Credentials page after signing in', { description: 'Pick the connection in the step afterwards.' })
      const response = await api.get<{ authorizationUrl: string }>(`/api/v1/oauth/authorize?integration=${encodeURIComponent(target.integrationKey)}&project_id=${encodeURIComponent(selectedProjectId)}`)
      if (!response.success || !response.data?.authorizationUrl) throw new Error('No authorization address was returned')
      window.location.assign(response.data.authorizationUrl)
    } catch (err) {
      clearPendingConnect()
      toast.error(err instanceof ApiClientError ? err.message : 'Could not start the connection')
      setBusy(false)
    }
  }

  function onFormOpenChange(open: boolean) {
    setFormOpen(open)
    if (open || !target) return
    // The form closed: if it saved a connection, attach it to the step.
    const { credentials } = useAppStore.getState()
    if (credentials.length > credentialCount.current) {
      const created = credentials.find(c => c.projectId === selectedProjectId && c.integrationId.toLowerCase() === target.integrationKey.toLowerCase())
      if (created) { updateNodeData(target.nodeId, { credentialId: created.id }); toast.success(`${name} connected to this step`) }
    }
    onClose()
  }

  return (
    <>
      <Dialog open={!!target && !formOpen} onOpenChange={open => { if (!open && !busy) onClose() }}>
        <DialogContent className="sm:max-w-sm" data-testid="connect-app-prompt">
          <DialogHeader>
            <DialogTitle>Connect {name}</DialogTitle>
            <DialogDescription>
              This step needs a {name} connection to run. {integration?.oauthManaged && integration.oauthConfigured !== false ? 'You will sign in with your account, then come straight back to this workflow.' : 'Add the key or token it asks for.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="ghost" onClick={onClose} disabled={busy}>Not now</Button>
            <Button
              disabled={busy}
              onClick={() => { if (integration?.oauthManaged && integration.oauthConfigured !== false) void connectWithOAuth(); else setFormOpen(true) }}
              data-testid="connect-app-button"
            >
              {busy ? 'Opening...' : `Connect ${name}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {target && <AddCredentialDialog open={formOpen} onOpenChange={onFormOpenChange} initialIntegrationKey={target.integrationKey} />}
    </>
  )
}
