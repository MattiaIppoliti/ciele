/**
 * One card's reads. A failure stays inside its card instead of replacing the
 * whole page, but Next's own signals (a redirect to sign in, a 404) go on.
 */
export async function cardRead<T>(card: string, read: () => Promise<T>): Promise<{ value: T } | { failed: true }> {
  try {
    return { value: await read() };
  } catch (error) {
    const digest = (error as { digest?: unknown } | null)?.digest;
    if (typeof digest === "string" && digest.startsWith("NEXT_")) throw error;
    console.error(`Dashboard: ${card} card failed`, error);
    return { failed: true };
  }
}
