// These exact, server-owned strings are safe to send even when AI is unavailable.
// No arbitrary suffix, normalization, interpolation or user text is accepted.
export const CHAT_PRESETS = ['Great shot!', 'Well bowled!', 'What a match!', 'Come on, team!'] as const;
export function isChatPreset(text:string):boolean {
  return (CHAT_PRESETS as readonly string[]).includes(text);
}
