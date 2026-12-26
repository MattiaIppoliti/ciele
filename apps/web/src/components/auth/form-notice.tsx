/** A neutral outcome under an account form ("check your inbox"). */
export function FormNotice({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p role="status" className="border-border bg-muted text-foreground rounded-lg border p-3 text-sm">
      {children}
    </p>
  );
}
