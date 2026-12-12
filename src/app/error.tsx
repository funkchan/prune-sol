"use client";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="container error-boundary" role="alert">
      <span className="overline">PRUNE · TAX-LOT LEDGER</span>
      <h1>We couldn&apos;t load this ledger.</h1>
      <p>Your scan data has not been changed. Try again, or reload the page.</p>
      <button type="button" className="export-button" onClick={reset}>Try again</button>
    </main>
  );
}
