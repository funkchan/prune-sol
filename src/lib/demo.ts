import type { TaxLot } from "./harvest-engine";

export const DEMO_WALLET = "demo";

export const demoLots: TaxLot[] = [
  { id: "demo-1", mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", acquiredAt: "2025-02-14T12:00:00Z", quantity: 24.5, costPerToken: 198.40, spotPrice: 142.80, poolLiquidityUsd: 82000000 },
  { id: "demo-2", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", acquiredAt: "2025-03-08T12:00:00Z", quantity: 85000000, costPerToken: 0.0000318, spotPrice: 0.0000192, poolLiquidityUsd: 12500000 },
  { id: "demo-3", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", acquiredAt: "2025-01-21T12:00:00Z", quantity: 3200, costPerToken: 1.24, spotPrice: 0.72, poolLiquidityUsd: 3600000 },
  { id: "demo-4", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", symbol: "WIF", name: "dogwifhat", acquiredAt: "2025-04-12T12:00:00Z", quantity: 1800, costPerToken: 2.45, spotPrice: 1.16, poolLiquidityUsd: 11000 },
];
