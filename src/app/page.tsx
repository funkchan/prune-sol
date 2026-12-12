"use client";

import { useEffect, useState } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert, Download, Leaf, LoaderCircle, LockKeyhole, ScanLine, ShieldCheck, Sparkles, Sprout, Wallet } from "lucide-react";
import { demoLots } from "@/lib/demo";
import { DEFAULT_TAX_RATES, scanLots, type HarvestLot, type LotMethod, type TaxRates } from "@/lib/harvest-engine";

type ScanResult = { mode: "demo" | "live"; asOf: string; lots: HarvestLot[]; warnings: string[] };

const initialAsOf = "2026-01-01T00:00:00.000Z";
const initialResult: ScanResult = {
  mode: "demo",
  asOf: initialAsOf,
  lots: scanLots(demoLots, DEFAULT_TAX_RATES, initialAsOf),
  warnings: ["Illustrative data only. No wallet or live market data is used in demo mode."],
};

const money = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const quantity = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 4 });
const date = (value: string) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export default function Home() {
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
  const [expanded, setExpanded] = useState<string | null>(null);

  const harvestable = result.lots.filter((lot) => lot.status === "HARVEST");
  const blocked = result.lots.filter((lot) => lot.status !== "HARVEST");
  const totalLoss = harvestable.reduce((total, lot) => total + lot.loss, 0);
  const totalCredit = harvestable.reduce((total, lot) => total + lot.taxCredit, 0);
  const blockedLoss = blocked.reduce((total, lot) => total + lot.loss, 0);

  useEffect(() => {
    const asOf = new Date().toISOString();
    setResult({ mode: "demo", asOf, lots: scanLots(demoLots, DEFAULT_TAX_RATES, asOf), warnings: initialResult.warnings });
  }, []);

  async function runScan(useDemo = false) {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wallet: useDemo ? "demo" : wallet, rates: { shortTerm: Number(taxRate), longTerm: Number(longTermRate) }, method }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Unable to scan wallet.");
      setResult(data);
      setScannedRates({ shortTerm: Number(taxRate), longTerm: Number(longTermRate) });
      setScannedMethod(method);
      setExpanded(null);
      if (useDemo) setWallet("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to scan wallet.");
    } finally {
      setLoading(false);
    }
  }

  async function downloadCsv() {
    setExporting(true);
    setError("");
    try {
      const response = await fetch(`/api/export/csv?filter=${exportFilter}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lots: result.lots, rates: scannedRates, asOf: result.asOf }),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || "Unable to export CSV.");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "prune-tax-lots.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to export CSV.");
    } finally {
      setExporting(false);
    }
  }

  return (
    <main>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="/" aria-label="Prune home"><span className="brand-icon"><Sprout size={21} strokeWidth={2} /></span><span>prune<span className="brand-dot">.</span></span></a>
          <div className="nav-right"><span className="network"><span /> SOLANA MAINNET</span><span className="nav-divider" /><span className="nav-label">A little more room to grow <Sparkles size={14} /></span></div>
        </div>
      </header>

      <div className="container">
        <section className="intro">
          <div><div className="eyebrow"><span className="eyebrow-line" /> A MORE THOUGHTFUL TAX SEASON</div>
            <h1>Make room for <em>growth.</em></h1>
            <p>Turn portfolio losses into a little less taxing of a year.</p>
          </div>
          <div className="season"><span className="season-icon"><Leaf size={18} /></span><div><strong>YOUR PORTFOLIO, TENDED TO</strong><small>Clarity for what comes next.</small></div></div>
        </section>

        <section className="scan-panel" aria-label="Scan wallet">
          <div className="scan-heading"><div><span className="overline light">LET&apos;S GET STARTED</span><h2>Find your opportunities <span>✳</span></h2><p>No wallet connection. Just a clearer picture.</p></div><div className="private-note"><LockKeyhole size={14} /> READ-ONLY ANALYSIS</div></div>
          <form className="scan-form" onSubmit={(event) => { event.preventDefault(); void runScan(); }}>
            <label className="wallet-field"><span>WALLET ADDRESS</span><div><Wallet size={17} /><input value={wallet} onChange={(event) => setWallet(event.target.value)} placeholder="Enter your Solana wallet address" aria-label="Solana wallet address" /></div></label>
            <label className="select-field"><span>SHORT-TERM TAX</span><div><select value={taxRate} onChange={(event) => setTaxRate(event.target.value)} aria-label="Short-term tax bracket">
              <option value="0.10">10%</option><option value="0.12">12%</option><option value="0.15">15%</option><option value="0.20">20%</option><option value="0.22">22%</option><option value="0.24">24%</option><option value="0.32">32%</option><option value="0.35">35%</option><option value="0.37">37%</option>
            </select><ChevronDown size={15} /></div></label>
            <label className="select-field"><span>LONG-TERM TAX</span><div><select value={longTermRate} onChange={(event) => setLongTermRate(event.target.value)} aria-label="Long-term tax bracket"><option value="0">0%</option><option value="0.15">15%</option><option value="0.20">20%</option><option value="0.24">24%</option><option value="0.28">28%</option></select><ChevronDown size={15} /></div></label>
            <label className="select-field method-field"><span>LOT METHOD</span><div><select value={method} onChange={(event) => setMethod(event.target.value as LotMethod)} aria-label="Tax lot method"><option>FIFO</option><option>HIFO</option></select><ChevronDown size={15} /></div></label>
            <button className="scan-button" disabled={loading} type="submit">{loading ? <LoaderCircle className="spin" size={17} /> : <ScanLine size={17} />} Scan wallet <ArrowRight size={16} /></button>
          </form>
          <div className="scan-foot"><span><ShieldCheck size={14} /> Your wallet stays yours. We never ask for access.</span><button type="button" onClick={() => void runScan(true)} disabled={loading}>Explore with a demo wallet <ArrowRight size={13} /></button></div>
        </section>

        {error && <div className="error-message" role="alert"><CircleAlert size={17} />{error}</div>}

        <div className="section-heading overview-heading"><div><div className="overline">THE BIG PICTURE <span> / 01</span></div><h2>Your harvest overview<span className="heading-dot">.</span></h2><p>A little perspective goes a long way.</p></div><div className="demo-badge"><span /> {result.mode === "demo" ? "DEMO WALLET" : "LIVE SOLANA + COINGECKO"}</div></div>

        <section className="summary-grid" aria-label="Harvest overview">
          <article className="summary-card harvest-card">
            <div className="card-top"><span className="card-icon green"><Sprout size={19} /></span><span className="mini-tag green-tag"><span /> READY TO REVIEW</span></div>
            <div className="card-label">Harvestable losses</div><div className="card-amount">{money(totalLoss)}</div>
            <p>Across {harvestable.length} {harvestable.length === 1 ? "lot" : "lots"} passing the slippage gate</p>
            <div className="card-bottom"><span>EST. TAX SAVINGS</span><strong>{money(totalCredit)} <ArrowUpRight size={15} /></strong></div>
          </article>
          <article className="summary-card blocked-card">
            <div className="card-top"><span className="card-icon terra"><CircleAlert size={19} /></span><span className="mini-tag terra-tag"><span /> NEEDS A CLOSER LOOK</span></div>
            <div className="card-label">Slippage-blocked losses</div><div className="card-amount">{money(blockedLoss)}</div>
            <p>Across {blocked.length} {blocked.length === 1 ? "lot" : "lots"} blocked or missing liquidity</p>
            <div className="card-bottom"><span>PROTECTED FROM EXCESS SLIPPAGE</span><strong className="muted-value">Not included</strong></div>
          </article>
          <article className="insight-card">
            <div className="insight-art"><Leaf size={33} strokeWidth={1.2} /><span>✳</span></div>
            <span className="overline">A LITTLE PRUNE WISDOM</span>
            <h3>Not every loss<br />is worth harvesting.</h3>
            <p>We weigh estimated slippage against potential tax savings, so you can see which lots may be worth a closer look.</p>
            <div className="insight-foot">A MORE MINDFUL APPROACH <ArrowRight size={15} /></div>
          </article>
        </section>

        <section className="lots-section">
          <div className="section-heading lots-heading"><div><div className="overline">THE DETAILS <span> / 02</span></div><h2>Tax-lot opportunities<span className="heading-dot">.</span></h2><p>Each lot has a story. Here&apos;s where things stand.</p></div><div className="export-controls"><label><span className="sr-only">CSV filter</span><select value={exportFilter} onChange={(event) => setExportFilter(event.target.value === "all" ? "all" : "harvest")}><option value="harvest">Harvest only</option><option value="all">All loss lots</option></select></label><button className="export-button" onClick={() => void downloadCsv()} disabled={exporting || !(exportFilter === "all" ? result.lots.length : harvestable.length)}><Download size={16} /> {exporting ? "Preparing..." : "Download CPA CSV"}</button></div></div>
          <div className="table-shell"><div className="table-toolbar"><div><span className="table-title">Your tax lots</span><span className="count-pill">{result.lots.length}</span></div><div className="table-context">{scannedMethod} METHOD <span /> {Math.round(scannedRates.shortTerm * 100)}% ST / {Math.round(scannedRates.longTerm * 100)}% LT</div></div>
            <div className="table-scroll"><table><thead><tr><th>ASSET</th><th>ACQUIRED</th><th>MARKET VALUE</th><th>UNREALIZED LOSS</th><th>SLIPPAGE / TAX CREDIT</th><th>REPLACEMENT IDEA</th><th>STATUS</th><th><span className="sr-only">Details</span></th></tr></thead>
              <tbody>{result.lots.map((lot) => <LotRows key={lot.id} lot={lot} expanded={expanded === lot.id} onToggle={() => setExpanded(expanded === lot.id ? null : lot.id)} />)}</tbody></table>
              {!result.lots.length && <div className="empty-state">No loss lots found in this preview. A limited scan does not mean there are no opportunities.</div>}
            </div>
            <div className="table-footer"><span><span className="status-dot" /> Estimates, not executed trades</span><span>Click a row for details <ArrowDownRight size={14} /></span></div>
          </div>
          {result.warnings.map((warning) => <p className="warning-note" key={warning}><CircleAlert size={15} />{warning}</p>)}
          <p className="method-note">The gate estimates constant-product price impact from half of total pool liquidity, per lot. It excludes fees, route splitting and combined trades. Savings are estimates, not guaranteed credits. Replacement ideas are sector heuristics, not measured correlations. Quotes expire and do not execute trades.</p>
        </section>

        <div className="closing"><span className="closing-icon"><Sprout size={17} /></span><p>A little pruning today. <em>More room to grow tomorrow.</em></p><span>✳</span></div>
        <footer><div><a className="footer-brand" href="/">prune<span>.</span></a><span>Made for a more mindful tax season.</span></div><div className="footer-right"><span>Data powered by CoinGecko API</span><span>Not tax advice. Consult a qualified tax professional.</span></div></footer>
      </div>
    </main>
  );
}

function LotRows({ lot, expanded, onToggle }: { lot: HarvestLot; expanded: boolean; onToggle: () => void }) {
  return <>
    <tr className="lot-row" onClick={onToggle} tabIndex={0} role="button" aria-expanded={expanded} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onToggle(); } }}>
      <td><div className="asset"><span className={`token token-${lot.symbol.toLowerCase()}`}>{lot.symbol.slice(0, 1)}</span><div><strong>{lot.symbol}</strong><small>{lot.name}</small></div></div></td>
      <td>{date(lot.acquiredAt)}<small>{lot.holdingPeriod}</small></td><td><strong>{money(lot.proceeds)}</strong><small>{quantity(lot.quantity)} {lot.symbol}{lot.change24h != null ? ` · ${lot.change24h.toFixed(2)}% 24h` : ""}</small></td>
      <td><strong className="loss">−{money(lot.loss)}</strong><small>from {money(lot.costBasis)} basis</small></td>
      <td><strong>{lot.slippageCost === null ? "Unavailable" : money(lot.slippageCost)} <span className="versus">/</span> {money(lot.taxCredit)}</strong><small>est. cost / savings</small></td>
      <td>{lot.replacements.length ? lot.replacements.map((replacement) => <span className="replacement" key={replacement.mint}><span>✳</span> {replacement.symbol} <ArrowUpRight size={12} /></span>) : <span className="no-idea">—</span>}</td>
      <td><span className={`status ${lot.status === "HARVEST" ? "status-harvest" : "status-skip"}`}>{lot.status === "HARVEST" ? <><Check size={12} /> HARVEST</> : lot.status === "SKIP" ? <><CircleAlert size={12} /> SKIP</> : <><CircleAlert size={12} /> NO DATA</>}</span></td>
      <td><ChevronDown size={15} className={expanded ? "rotated" : ""} /></td>
    </tr>
    {expanded && <tr className="detail-row"><td colSpan={8}><div><strong>{lot.gateReason}</strong><span>Pool liquidity: {lot.poolLiquidityUsd === null ? "unavailable" : money(lot.poolLiquidityUsd)} · Estimated price impact: {lot.priceImpact === null ? "unavailable" : `${(lot.priceImpact * 100).toFixed(2)}%`} · Net benefit: {lot.netBenefit === null ? "unavailable" : money(lot.netBenefit)}</span>{lot.replacements.map((replacement) => <span key={replacement.mint}>{replacement.symbol}: {replacement.reason} · {replacement.outputAmount === null ? "Jupiter quote unavailable" : `Jupiter estimate ${replacement.outputAmount} ${replacement.symbol}, ${replacement.priceImpactPct?.toFixed(2)}% price impact`}</span>)}</div></td></tr>}
  </>;
}
