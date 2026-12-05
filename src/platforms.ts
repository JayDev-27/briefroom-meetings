export const platforms = {
  meet: { name: 'Google Meet', supported: true, example: 'https://meet.google.com/abc-defg-hij' },
  zoom: { name: 'Zoom', supported: true, example: 'https://us02web.zoom.us/j/1234567890?pwd=…' },
  teams: { name: 'Microsoft Teams', supported: true, example: 'https://teams.microsoft.com/l/meetup-join/…' },
  discord: { name: 'Discord', supported: true, example: 'https://discord.com/channels/123/456' }
} as const;

export type Platform = keyof typeof platforms;
export const isPlatform = (value: unknown): value is Platform =>
  typeof value === 'string' && Object.hasOwn(platforms, value);

/** Normalizes a meeting link and reports which platform it belongs to, or undefined when unsupported. */
export function detectMeeting(input: string): { platform: Platform; url: string } | undefined {
  let url: URL;
  try { url = new URL(input.trim().slice(0, 1_000)); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  if (host === 'meet.google.com' && /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(path)) {
    return { platform: 'meet', url: url.origin + path.replace(/\/$/, '') };
  }
  if ((host === 'zoom.us' || host.endsWith('.zoom.us')) && /^\/(j|w|my|s)\/[\w.-]+\/?$/.test(path)) {
    const pwd = url.searchParams.get('pwd');
    return { platform: 'zoom', url: url.origin + path + (pwd ? `?pwd=${encodeURIComponent(pwd)}` : '') };
  }
  if (['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'].includes(host)
      && /^\/(l\/meetup-join|meet|v2|dl\/launcher)\//.test(path)) {
    return { platform: 'teams', url: url.href };
  }
  if ((['discord.com', 'www.discord.com', 'ptb.discord.com', 'canary.discord.com'].includes(host) && /^\/channels\/\d+\/\d+\/?$/.test(path))
      || ((host === 'discord.gg' || host === 'discord.com') && /^\/(invite\/)?[\w-]{2,40}\/?$/.test(path))) {
    return { platform: 'discord', url: url.origin + path.replace(/\/$/, '') };
  }
  return undefined;
}
