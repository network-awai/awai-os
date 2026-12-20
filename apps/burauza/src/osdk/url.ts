export function hostOfUrl(url: string): string | undefined {
  try {
    const value = new URL(url);
    return value.protocol === "http:" || value.protocol === "https:" ? value.hostname : undefined;
  } catch {
    return undefined;
  }
}
