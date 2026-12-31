/** "2026-01-05 23:59 UTC". Here, not in a client component, so server pages can call it too. */
export const formatUtc = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
