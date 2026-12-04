// Folio skin so the Trade side matches Signal (Pulse, tickers, sectors).
export default function Layout({ children }: { children: React.ReactNode }) {
  return <div className="skin-folio min-h-screen bg-ink text-parchment">{children}</div>;
}
