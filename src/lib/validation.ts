import { z } from "zod";

const rates = z.object({
  shortTerm: z.number().finite().min(0).max(1),
  longTerm: z.number().finite().min(0).max(1),
});

export const scanRequestSchema = z.object({
  wallet: z.string().trim().max(64),
  rates,
  method: z.enum(["FIFO", "HIFO"]),
});

const replacementSchema = z.object({
  symbol: z.string().min(1).max(32),
  name: z.string().min(1).max(100),
  mint: z.string().min(1).max(64),
  reason: z.string().max(200),
  outputAmount: z.string().max(100).nullable(),
  priceImpactPct: z.number().finite().nullable(),
});

export const taxLotSchema = z.object({
  id: z.string().min(1).max(200),
  mint: z.string().min(1).max(64),
  symbol: z.string().min(1).max(32),
  name: z.string().min(1).max(100),
  acquiredAt: z.string().datetime(),
  quantity: z.number().finite().positive().max(1e18),
  costPerToken: z.number().finite().nonnegative().max(1e12),
  spotPrice: z.number().finite().nonnegative().max(1e12),
  poolLiquidityUsd: z.number().finite().nonnegative().max(1e18).nullable(),
  decimals: z.number().int().min(0).max(18).optional(),
  change24h: z.number().finite().nullable().optional(),
  replacements: z.array(replacementSchema).max(2).default([]),
});

export const exportRequestSchema = z.object({
  lots: z.array(taxLotSchema).max(500),
  rates,
  asOf: z.string().datetime(),
  warnings: z.array(z.string().max(400)).max(3).optional(),
}).refine((value) => value.lots.every((lot) => Date.parse(lot.acquiredAt) <= Date.parse(value.asOf)), "Acquisition date must precede scan time");
