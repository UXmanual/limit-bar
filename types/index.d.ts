export type Limit = { kind: string; percentUsed: number; resetsAt?: string }

declare module 'claude-code' {
  interface PluginState {
    'limit-bar': { limits: Limit[]; codex: Limit[]; tick: number; lang: 'en' | 'ko' | null }
  }
}
