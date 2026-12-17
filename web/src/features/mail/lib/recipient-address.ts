// Keep invalid chips intact for correction. A mixed list is never partially sent.
const addressPattern = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function recipientAddress(raw: string): string | null {
  if (/[\r\n\t]/.test(raw)) return null;
  const text = raw.trim();
  const display = text.match(/^(?:"(?:[^"\\]|\\.)*"|[^"@<>,;]*)\s*<([^<>]+)>$/);
  const address = display ? display[1].trim() : text;
  return addressPattern.test(address) ? address : null;
}

export function recipientFields(value: {
  to: string[];
  cc?: string[];
  bcc?: string[];
}) {
  const result = {
    to: [] as string[],
    cc: [] as string[],
    bcc: [] as string[],
  };
  for (const field of ["to", "cc", "bcc"] as const) {
    const seen = new Set<string>();
    for (const raw of value[field] ?? []) {
      const address = recipientAddress(raw);
      if (!address) return null;
      const key = address.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result[field].push(address);
      }
    }
  }
  return result;
}
