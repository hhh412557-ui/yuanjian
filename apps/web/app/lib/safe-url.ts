/** Only these links may become clickable in privileged pages. Historic database rows are untrusted. */
export function safeHttpHref(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value || value.length > 500 || /[\u0000-\u0020\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && Boolean(url.hostname) ? value : null;
  } catch {
    return null;
  }
}
