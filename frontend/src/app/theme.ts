export function darkMode(): boolean {
  const preference = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  try {
    const stored = localStorage.getItem('modelport.theme');
    return stored ? stored === 'dark' : preference;
  } catch {
    return preference;
  }
}
