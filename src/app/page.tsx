"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, CircleAlert, Download, Leaf, LoaderCircle, LockKeyhole, ScanLine, Scissors, ShieldCheck, Wallet } from "lucide-react";
import { demoLots } from "@/lib/demo";
import { DEFAULT_TAX_RATES, scanLots, type HarvestLot, type LotMethod, type TaxRates } from "@/lib/harvest-engine";

type ScanResult = { mode: "demo" | "live"; asOf: string; lots: HarvestLot[]; warnings: string[]; excludedCount?: number };

const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const netMoney = (value: number) => `${value < 0 ? "−" : "+"}${money(Math.abs(value))}`;
const slippageMoney = (value: number | null) => value === null ? "Unavailable" : value > 0 && value < 0.01 ? "<$0.01" : money(value);
const quantity = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 4 });
const date = (value: string) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const apiLink = <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">Data powered by CoinGecko API</a>;
const tokenStyleSymbols = new Set(["sol", "bonk", "jup", "wif"]);
const tokenClass = (symbol: string) => `token-${tokenStyleSymbols.has(symbol.toLowerCase()) ? symbol.toLowerCase() : "default"}`;
const GENERIC_API_ERROR = "Scan failed on our side. Try again, or explore demo data.";

async function readApiPayload(response: Response): Promise<unknown> {
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) return undefined;
  try {
    return await response.json() as unknown;
  } catch {
    return undefined;
  }
}

function isScanResult(value: unknown): value is ScanResult {
  if (typeof value !== "object" || value === null) return false;
  const result = value as Record<string, unknown>;
  return (result.mode === "demo" || result.mode === "live") && typeof result.asOf === "string" &&
    Array.isArray(result.lots) && Array.isArray(result.warnings);
}

function apiError(payload: unknown, status: number): string {
  const message = typeof payload === "object" && payload !== null && "error" in payload && typeof payload.error === "string"
    ? payload.error
    : "";
  const normalizedMessage = message.trim();
  if (normalizedMessage.toLowerCase() === "internal error") return GENERIC_API_ERROR;
  if (status === 429) return normalizedMessage || "Too many requests. Please retry shortly.";
  if (status === 503 && normalizedMessage) return normalizedMessage;
  if (status === 504 && normalizedMessage.toLowerCase().includes("timed out after 45 seconds")) return normalizedMessage;
  if (status >= 500 || !normalizedMessage) return GENERIC_API_ERROR;
  return normalizedMessage;
}

export default function Home() {
  const [initialResult, setInitialResult] = useState<ScanResult | null>(null);
  useEffect(() => {
    const asOf = new Date().toISOString();
    setInitialResult({
      mode: "demo",
      asOf,
      lots: scanLots(demoLots, DEFAULT_TAX_RATES, asOf),
      warnings: ["Illustrative data only. No wallet or live market data is used in demo mode."],
    });
  }, []);

  return initialResult ? <Ledger initialResult={initialResult} /> : <main aria-busy="true"><div className="container">Loading demo ledger...</div></main>;
}

function Ledger({ initialResult }: { initialResult: ScanResult }) {
  const [wallet, setWallet] = useState("");
  const [taxRate, setTaxRate] = useState("0.24");
  const [longTermRate, setLongTermRate] = useState("0.15");
  const [method, setMethod] = useState<LotMethod>("FIFO");
  const [result, setResult] = useState<ScanResult>(initialResult);
  const [scannedRates, setScannedRates] = useState<TaxRates>(DEFAULT_TAX_RATES);
  const [scannedMethod, setScannedMethod] = useState<LotMethod>("FIFO");
  const [exportFilter, setExportFilter] = useState<"harvest" | "all">("harvest");
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [walletInvalid, setWalletInvalid] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const abortController = useRef<AbortController | null>(null);
  const walletInput = useRef<HTMLInputElement>(null);
  const overviewHeading = useRef<HTMLHeadingElement>(null);

  const harvestable = result.lots.filter((lot) => lot.status === "HARVEST");
  const blocked = result.lots.filter((lot) => lot.status !== "HARVEST");
  const totalLoss = harvestable.reduce((total, lot) => total + lot.loss, 0);
  const totalCredit = harvestable.reduce((total, lot) => total + lot.taxCredit, 0);
  const totalNetBenefit = harvestable.reduce((total, lot) => total + (lot.netBenefit ?? 0), 0);
  const blockedLoss = blocked.reduce((total, lot) => total + lot.loss, 0);
  const blockedNetBenefit = blocked.reduce((total, lot) => total + (lot.netBenefit ?? 0), 0);

  function showError(message: string) {
    setError(message);
    walletInput.current?.focus();
  }

  async function runScan(useDemo = false) {
    const controller = new AbortController();
    abortController.current = controller;
    setLoading(true);
    setError("");
    setWalletInvalid(false);
    setAnnouncement("");
    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: useDemo ? "demo" : wallet, rates: { shortTerm: Number(taxRate), longTerm: Number(longTermRate) }, method }),
        signal: controller.signal,
      });
      const payload = await readApiPayload(response);
      if (!response.ok) {
        const message = apiError(payload, response.status);
        showError(message);
        setWalletInvalid(message.includes("valid Solana wallet"));
        return;
      }
      if (!isScanResult(payload)) {
        showError(GENERIC_API_ERROR);
        return;
      }
      const data = payload;
      setResult(data);
      setScannedRates({ shortTerm: Number(taxRate), longTerm: Number(longTermRate) });
      setScannedMethod(method);
      setExpanded(null);
      if (useDemo) setWallet("");
      setAnnouncement(`Scan complete. ${data.lots.length} loss ${data.lots.length === 1 ? "lot" : "lots"} reviewed.`);
      window.requestAnimationFrame(() => overviewHeading.current?.focus());
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        setAnnouncement("Scan cancelled.");
      } else {
        showError(GENERIC_API_ERROR);
      }
    } finally {
      abortController.current = null;
      setLoading(false);
    }
  }

  function cancelScan() {
    abortController.current?.abort();
  }

  async function downloadCsv() {
    setExporting(true);
    setError("");
    try {
      const response = await fetch(`/api/export/csv?filter=${exportFilter}&mode=${result.mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lots: result.lots, rates: scannedRates, asOf: result.asOf, warnings: result.warnings }),
      });
      if (!response.ok) {
        showError(apiError(await readApiPayload(response), response.status));
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `prune-estimates-${result.mode}-${result.asOf.slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      setAnnouncement("CSV saved.");
    } catch {
      showError(GENERIC_API_ERROR);
    } finally {
      setExporting(false);
    }
  }

  return (
    <main id="main-content">
      <a className="skip-link" href="#overview">Skip to harvest overview</a>
      <div className="sr-only" role="status" aria-live="polite">{announcement}</div>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="/" aria-label="Prune home"><span className="brand-icon"><Scissors size={20} strokeWidth={2} /></span><span>prune<span className="brand-dot">.</span></span></a>
          <div className="nav-right"><span className="network"><span /> SOLANA MAINNET</span><span className="nav-divider" /><span className="nav-label">A read-only pruning ledger</span></div>
        </div>
      </header>

      <div className="container">
        <section className="intro">
          <div><div className="eyebrow"><span className="eyebrow-line" /> A CLEARER TAX-LOT LEDGER</div>
            <h1>Prune with <em>precision.</em></h1>
            <p>Review estimated losses, execution costs, and net benefit before you act.</p>
          </div>
          <div className="season"><span className="season-icon"><Leaf size={18} /></span><div><strong>BOTANICAL PRUNING LEDGER</strong><small>Analysis only. No trades are executed.</small></div></div>
        </section>

        <section className="scan-panel" aria-label="Scan wallet">
          <div className="scan-heading"><div><span className="overline light">READ-ONLY WALLET REVIEW</span><h2>Review your holdings</h2><p>No wallet connection or signing required.</p></div><div className="private-note"><LockKeyhole size={14} /><span>READ-ONLY ANALYSIS</span></div></div>
          <form className="scan-form" onSubmit={(event) => { event.preventDefault(); void runScan(); }}>
            <label className="wallet-field"><span>WALLET ADDRESS</span><div><Wallet size={17} /><input ref={walletInput} value={wallet} onChange={(event) => { setWallet(event.target.value); setWalletInvalid(false); }} placeholder="Enter your Solana wallet address" aria-label="Solana wallet address" aria-invalid={walletInvalid || undefined} aria-describedby={error ? "wallet-hint wallet-error" : "wallet-hint"} /></div><small id="wallet-hint">Public address only. Read-only scan.</small></label>
            <label className="select-field"><span>SHORT-TERM TAX</span><div><select value={taxRate} onChange={(event) => setTaxRate(event.target.value)} aria-label="Short-term tax bracket">
              <option value="0.10">10%</option><option value="0.12">12%</option><option value="0.15">15%</option><option value="0.20">20%</option><option value="0.22">22%</option><option value="0.24">24%</option><option value="0.32">32%</option><option value="0.35">35%</option><option value="0.37">37%</option>
            </select><ChevronDown size={15} /></div></label>
            <label className="select-field"><span>LONG-TERM TAX</span><div><select value={longTermRate} onChange={(event) => setLongTermRate(event.target.value)} aria-label="Long-term tax bracket"><option value="0">0%</option><option value="0.15">15%</option><option value="0.20">20%</option><option value="0.24">24%</option><option value="0.28">28%</option></select><ChevronDown size={15} /></div></label>
            <label className="select-field method-field"><span>LOT METHOD</span><div><select value={method} onChange={(event) => setMethod(event.target.value as LotMethod)} aria-label="Tax lot method"><option>FIFO</option><option>HIFO</option></select><ChevronDown size={15} /></div></label>
            <button className="scan-button" disabled={loading} type="submit">{loading ? <LoaderCircle className="spin" size={17} /> : <ScanLine size={17} />} Scan wallet <ArrowRight size={16} /></button>
          </form>
          <div className="scan-foot"><span><ShieldCheck size={14} /> Your wallet stays yours. We never ask for access.</span><button type="button" onClick={() => void runScan(true)} disabled={loading}>Explore demo data <ArrowRight size={13} /></button></div>
        </section>

        {error && <div className="error-message" id="wallet-error" role="alert"><CircleAlert size={17} />{error}</div>}

        <div className="section-heading overview-heading" id="overview"><div><div className="overline">PORTFOLIO SUMMARY <span> / 01</span></div><h2 ref={overviewHeading} tabIndex={-1}>Harvest overview<span className="heading-dot">.</span></h2><p>Estimated tax credit, execution friction, and net benefit.</p></div><div className={`demo-badge ${result.mode === "demo" ? "demo-mode" : "live-mode"}`}><span /> {result.mode === "demo" ? "DEMO WALLET · ILLUSTRATIVE DATA" : "LIVE SOLANA + COINGECKO"}</div></div>

        {loading ? <LoadingState onCancel={cancelScan} /> : <>
          <section className="summary-grid" aria-label="Harvest overview">
            <article className="summary-card harvest-card">
              <div className="card-top"><span className="card-icon green"><Scissors size={19} /></span><span className="mini-tag green-tag"><span /> READY TO REVIEW</span></div>
              <div className="card-label">Harvestable losses</div><div className="card-amount">{money(totalLoss)}</div>
              <p>Across {harvestable.length} {harvestable.length === 1 ? "lot" : "lots"} passing the $1 net-benefit gate</p>
              <div className="card-bottom"><span>EST. TAX CREDIT</span><strong>{money(totalCredit)}</strong></div>
              <div className="card-bottom net-bottom"><span>TOTAL NET BENEFIT</span><strong>{netMoney(totalNetBenefit)}</strong></div>
            </article>
            <article className="summary-card blocked-card">
              <div className="card-top"><span className="card-icon terra"><CircleAlert size={19} /></span><span className="mini-tag terra-tag"><span /> REVIEW BEFORE ACTION</span></div>
              <div className="card-label">Held or illiquid losses</div><div className="card-amount">{money(blockedLoss)}</div>
              <p>Across {blocked.length} lots held by the gate or missing liquidity</p>
              <div className="card-bottom"><span>NET BENEFIT OF HELD LOTS</span><strong className="net-value">{netMoney(blockedNetBenefit)}</strong></div>
              <div className="card-bottom net-bottom"><span>EXECUTION</span><strong className="muted-value">Not executed</strong></div>
            </article>
            <article className="insight-card">
              <div className="insight-art"><Leaf size={33} strokeWidth={1.2} /></div>
              <span className="overline">THE PRUNING RULE</span>
              <h3>Keep the benefit<br />above the friction.</h3>
              <p>Each loss lot is gated against estimated slippage and a $1 minimum net benefit.</p>
              <div className="insight-foot">ESTIMATES ONLY <ArrowRight size={15} /></div>
            </article>
          </section>

          <section className="lots-section">
            <div className="section-heading lots-heading"><div><div className="overline">LOT-LEVEL REVIEW <span> / 02</span></div><h2>Tax-lot opportunities<span className="heading-dot">.</span></h2><p>Compare the estimated credit with DEX execution cost.</p></div><div className="export-controls"><label><span className="sr-only">CSV filter</span><select value={exportFilter} onChange={(event) => setExportFilter(event.target.value === "all" ? "all" : "harvest")}><option value="harvest">Harvest only</option><option value="all">All loss lots</option></select></label><div className="export-action"><button className="export-button" onClick={() => void downloadCsv()} disabled={exporting || !(exportFilter === "all" ? result.lots.length : harvestable.length)}><Download size={16} /> {exporting ? "Preparing..." : "Download CSV"}</button><span>Analytical estimate, not tax advice</span></div></div></div>
            <div className="table-shell"><div className="table-toolbar"><div><span className="table-title">Your tax lots</span><span className="count-pill">{result.lots.length}</span></div><div className="table-context">{scannedMethod} METHOD <span /> {Math.round(scannedRates.shortTerm * 100)}% ST / {Math.round(scannedRates.longTerm * 100)}% LT</div></div>
              <div className="table-scroll"><table><thead><tr><th>ASSET</th><th>ACQUIRED</th><th className="numeric">MARKET VALUE</th><th className="numeric">UNREALIZED LOSS</th><th className="numeric">TAX CREDIT vs. DEX SLIPPAGE → NET</th><th>REPLACEMENT IDEA</th><th>GATE</th><th><span className="sr-only">Details</span></th></tr></thead>
                <tbody>{result.lots.map((lot) => <LotRows key={lot.id} lot={lot} expanded={expanded === lot.id} onToggle={() => setExpanded(expanded === lot.id ? null : lot.id)} />)}</tbody></table>
                {!result.lots.length && <div className="empty-state">No loss lots were found in this preview.</div>}
              </div>
              <MobileLots lots={result.lots} expanded={expanded} onToggle={(id) => setExpanded(expanded === id ? null : id)} />
              <div className="table-footer"><span><span className="status-dot" /> Estimates only · no trades executed</span><span>{result.lots.length} loss {result.lots.length === 1 ? "lot" : "lots"} reviewed</span></div>
            </div>
            {result.warnings.slice(0, 3).map((warning) => <p className="warning-note" key={warning}><CircleAlert size={15} />{warning}</p>)}
            {(result.excludedCount ?? 0) > 0 && <details className="excluded-disclosure"><summary>{result.excludedCount} {result.excludedCount === 1 ? "holding" : "holdings"} excluded</summary><p>Excluded assets lacked complete acquisition history, usable market data, or fell outside this preview&apos;s scan limits.</p></details>}
            <p className="method-note">The gate estimates constant-product price impact from half of total pool liquidity, per lot. It excludes fees, route splitting and combined trades. Savings are estimates, not guaranteed credits. Replacement ideas are sector heuristics, not measured correlations. Quotes expire and do not execute trades.</p>
          </section>

          <section className="specimen-card" aria-labelledby="specimen-title">
            <div className="specimen-heading"><div><span className="overline">TAX DOCUMENT PREVIEW</span><h2 id="specimen-title">Form 8949 specimen</h2><p>Aggregated lot estimates by holding period · {date(result.asOf)}</p></div><div className="specimen-source">{apiLink}</div></div>
            <div className="specimen-parts">
              <SpecimenPart title="Part I · Short-Term" lots={result.lots.filter((lot) => lot.holdingPeriod === "Short-Term")} />
              <SpecimenPart title="Part II · Long-Term" lots={result.lots.filter((lot) => lot.holdingPeriod === "Long-Term")} />
            </div>
            <p className="specimen-disclaimer">Analytical estimate, not tax advice. Confirm basis, transactions, and reporting with a qualified tax professional.</p>
          </section>
        </>}

        <div className="closing"><span className="closing-icon"><Scissors size={16} /></span><p>A disciplined trim. <em>A clearer view of your tax lots.</em></p></div>
        <footer><div><a className="footer-brand" href="/">prune<span>.</span></a><span>Solana tax-loss estimates</span></div><div className="footer-right">{apiLink}<span>Not tax advice. Consult a qualified tax professional.</span></div></footer>
      </div>
    </main>
  );
}

function LoadingState({ onCancel }: { onCancel: () => void }) {
  return <section className="loading-state" aria-label="Scanning wallet" aria-busy="true">
    <div className="loading-heading"><div><span className="overline">LIVE WALLET SCAN</span><h3>Reviewing recent activity</h3><p>Fetching balances, history, and market estimates. A live scan can take up to 45 seconds.</p></div><button type="button" className="cancel-button" onClick={onCancel}>Cancel scan</button></div>
    <div className="skeleton-summary" aria-hidden="true"><span /><span /><span /></div>
    <div className="skeleton-lines" aria-hidden="true"><span /><span /><span /><span /></div>
  </section>;
}

function BenefitMeter({ lot }: { lot: HarvestLot }) {
  const slippage = lot.slippageCost;
  const scale = Math.max(lot.taxCredit, slippage ?? 0, 0.01);
  const aria = `Tax credit ${money(lot.taxCredit)}; DEX slippage ${slippageMoney(slippage)}; net benefit ${lot.netBenefit === null ? "unavailable" : netMoney(lot.netBenefit)}`;
  return <div className="benefit-meter" role="img" aria-label={aria}>
    <div className="meter-line"><span className="meter-label">Tax credit</span><span className="meter-track"><span className="credit-fill" style={{ width: `${(lot.taxCredit / scale) * 100}%` }} /></span><span className="meter-value">{money(lot.taxCredit)}</span></div>
    <div className="meter-line"><span className="meter-label">DEX slippage</span><span className="meter-track"><span className="slippage-fill" style={{ width: `${((slippage ?? 0) / scale) * 100}%` }} /></span><span className="meter-value">{slippageMoney(slippage)}</span></div>
    <strong className={`net-benefit ${lot.netBenefit !== null && lot.netBenefit < 0 ? "negative" : ""}`}>Net Benefit {lot.netBenefit === null ? "Unavailable" : netMoney(lot.netBenefit)}</strong>
  </div>;
}

function GateBadge({ lot }: { lot: HarvestLot }) {
  return <div className="gate-cell"><span className={`status status-${lot.status.toLowerCase()}`}>{lot.status === "HARVEST" ? <Scissors size={13} /> : lot.status === "HOLD" ? <CircleAlert size={13} /> : <span className="locked-shears"><Scissors size={13} /><LockKeyhole size={9} /></span>}{lot.status}</span><small className="gate-reason">{lot.gateReason.replace(/^HOLD: /, "")}</small></div>;
}

function LotRows({ lot, expanded, onToggle }: { lot: HarvestLot; expanded: boolean; onToggle: () => void }) {
  return <>
    <tr className={`lot-row lot-row-${lot.status.toLowerCase()}`}>
      <td><div className="asset"><span className={`token ${tokenClass(lot.symbol)}`}>{lot.symbol.slice(0, 1)}</span><div><strong>{lot.symbol}</strong><small>{lot.name}</small></div></div></td>
      <td>{date(lot.acquiredAt)}<small>{lot.holdingPeriod}</small></td>
      <td className="numeric"><strong>{money(lot.proceeds)}</strong><small>{quantity(lot.quantity)} {lot.symbol}{lot.change24h != null ? ` · ${lot.change24h.toFixed(2)}% 24h` : ""}</small></td>
      <td className="numeric"><strong className="loss">−{money(lot.loss)}</strong><small>from {money(lot.costBasis)} basis</small></td>
      <td className="numeric meter-cell"><BenefitMeter lot={lot} /></td>
      <td>{lot.replacements.length ? lot.replacements.map((replacement) => <span className="replacement" key={replacement.mint}>{replacement.symbol} <ArrowRight size={12} /></span>) : <span className="no-idea">—</span>}</td>
      <td><GateBadge lot={lot} /></td>
      <td><button className="details-toggle" type="button" aria-label={`${expanded ? "Hide" : "Show"} details for ${lot.symbol}`} aria-expanded={expanded} aria-controls={`lot-details-${lot.id}`} onClick={onToggle}><ChevronDown size={16} className={expanded ? "rotated" : ""} /></button></td>
    </tr>
    <tr className="detail-row" id={`lot-details-${lot.id}`} hidden={!expanded}><td colSpan={8}><LotDetails lot={lot} /></td></tr>
  </>;
}

function MobileLots({ lots, expanded, onToggle }: { lots: HarvestLot[]; expanded: string | null; onToggle: (id: string) => void }) {
  return <div className="mobile-lots">
    {lots.map((lot) => <article className={`mobile-lot lot-row-${lot.status.toLowerCase()}`} key={lot.id}>
      <div className="mobile-lot-heading"><div className="asset"><span className={`token ${tokenClass(lot.symbol)}`}>{lot.symbol.slice(0, 1)}</span><div><strong>{lot.symbol}</strong><small>{lot.name}</small></div></div><GateBadge lot={lot} /></div>
      <BenefitMeter lot={lot} />
      <button className="mobile-details-toggle" type="button" aria-expanded={expanded === lot.id} aria-controls={`mobile-details-${lot.id}`} onClick={() => onToggle(lot.id)}>{expanded === lot.id ? "Hide lot details" : "Lot details"}<ChevronDown size={15} className={expanded === lot.id ? "rotated" : ""} /></button>
      <div className="mobile-details" id={`mobile-details-${lot.id}`} hidden={expanded !== lot.id}><LotDetails lot={lot} /></div>
    </article>)}
    {!lots.length && <div className="empty-state">No loss lots were found in this preview.</div>}
  </div>;
}

function LotDetails({ lot }: { lot: HarvestLot }) {
  return <div className="lot-details"><strong>{lot.gateReason}</strong><span>Acquired {date(lot.acquiredAt)} · {quantity(lot.quantity)} {lot.symbol} · Cost basis {money(lot.costBasis)}</span><span>Pool liquidity: {lot.poolLiquidityUsd === null ? "unavailable" : money(lot.poolLiquidityUsd)} · Estimated price impact: {lot.priceImpact === null ? "unavailable" : `${(lot.priceImpact * 100).toFixed(2)}%`} · Mint: {lot.mint.slice(0, 8)}…</span>{lot.replacements.map((replacement) => <span key={replacement.mint}>{replacement.symbol}: {replacement.reason} · {replacement.outputAmount === null ? "Jupiter quote unavailable" : `Jupiter estimate ${replacement.outputAmount} ${replacement.symbol}, ${replacement.priceImpactPct?.toFixed(2)}% price impact`}</span>)}</div>;
}

function SpecimenPart({ title, lots }: { title: string; lots: HarvestLot[] }) {
  const proceeds = lots.reduce((total, lot) => total + lot.proceeds, 0);
  const basis = lots.reduce((total, lot) => total + lot.costBasis, 0);
  const gain = proceeds - basis;
  return <section className="specimen-part">
    <h3>{title}</h3>
    <table className="specimen-table"><thead><tr><th>Description of property</th><th>Proceeds</th><th>Cost basis</th><th>Gain / (loss)</th></tr></thead>
      <tbody><tr><td>{lots.length} {lots.length === 1 ? "loss lot" : "loss lots"}</td><td>{money(proceeds)}</td><td>{money(basis)}</td><td className={gain < 0 ? "loss" : ""}>{netMoney(gain)}</td></tr>
        <tr className="specimen-total"><th>Total</th><td>{money(proceeds)}</td><td>{money(basis)}</td><td className={gain < 0 ? "loss" : ""}>{netMoney(gain)}</td></tr></tbody>
    </table>
    {!lots.length && <p className="specimen-empty">No {title.toLowerCase().replace(/^part [i|v]+\s*·\s*/, "")} loss lots in this scan.</p>}
  </section>;
}
