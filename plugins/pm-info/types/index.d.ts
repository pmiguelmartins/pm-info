export type Kind = 'read' | 'changed' | 'created' | 'committed' | 'deleted'

export type Usage = {
  model: string
  tokens: number
  percent: number
  window: number
  usd: number | null
  limits: { kind: string; percent: number; resetsAt?: string }[]
}

declare module 'claude-code' {
  interface PluginState {
    'pm-info': {
      files: string[]
      marks: Record<string, Kind>
      open: Record<string, boolean>
      last: string
      opened: boolean
      reading: string[]
      base: string
      expanded: boolean
      diff: string
      usage: Usage
      scroll: number
      agents: number
    }
  }
}
