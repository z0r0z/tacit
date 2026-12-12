import {
  DEFAULT_STUCK_TAC_CONFIG,
  canGoHomeViaRegularBridge,
  evaluateStuckTacQuote,
} from "./stuck-tac-policy.mjs";

export class StuckTacRebalanceLoop {
  constructor(options = {}) {
    this.config = {
      ...DEFAULT_STUCK_TAC_CONFIG,
      ...(options.config ?? {}),
      classHaircutBps: {
        ...DEFAULT_STUCK_TAC_CONFIG.classHaircutBps,
        ...(options.config?.classHaircutBps ?? {}),
      },
    };
    this.lastRunAt = 0;
    this.alerts = [];
  }

  pushAlert(level, code, details = {}) {
    const alert = {
      timestamp: new Date().toISOString(),
      level,
      code,
      ...details,
    };
    this.alerts.push(alert);
    return alert;
  }

  async runCycle(ctx) {
    const nowMs = Number(ctx?.nowMs ?? Date.now());
    const dryRun = Boolean(ctx?.dryRun ?? this.config.dryRun);
    const cycleAlerts = [];

    if (!this.config.enabled) {
      return {
        status: "disabled",
        dryRun,
        processed: [],
        skipped: [],
        alerts: cycleAlerts,
      };
    }

    if (this.lastRunAt > 0 && nowMs - this.lastRunAt < this.config.cooldownMs) {
      return {
        status: "cooldown_active",
        dryRun,
        processed: [],
        skipped: [],
        alerts: cycleAlerts,
      };
    }

    const bestBid = Number(ctx?.orderBookBestBid ?? 0);
    const refPrice = Number(ctx?.referencePrice ?? 0);
    const minAllowedBid = refPrice * (1 - this.config.maxSlippageBps / 10_000);

    if (!Number.isFinite(bestBid) || bestBid <= 0 || bestBid < minAllowedBid) {
      const alert = this.pushAlert("warn", "orderbook_bid_below_slippage_guard", {
        bestBid,
        minAllowedBid,
        maxSlippageBps: this.config.maxSlippageBps,
      });
      cycleAlerts.push(alert);
      return {
        status: "halted_slippage_guard",
        dryRun,
        processed: [],
        skipped: [],
        alerts: cycleAlerts,
      };
    }

    let remainingBudget = Number(this.config.maxSingleRebalanceAmount);
    const processed = [];
    const skipped = [];

    const notes = Array.isArray(ctx?.btcNotes) ? ctx.btcNotes : [];

    for (const note of notes) {
      if (processed.length >= this.config.maxBatchPerCycle) {
        skipped.push({ id: note.id, reason: "batch_limit_reached" });
        continue;
      }

      if (canGoHomeViaRegularBridge(note)) {
        skipped.push({ id: note.id, reason: "regular_bridge_eligible" });
        continue;
      }

      const quote = evaluateStuckTacQuote(note, refPrice, this.config);
      if (!quote.accepted) {
        skipped.push({ id: note.id, reason: quote.reason });
        continue;
      }

      if (bestBid < quote.quotedPrice) {
        const alert = this.pushAlert("info", "book_bid_below_note_floor", {
          noteId: note.id,
          noteClass: quote.noteClass,
          bestBid,
          quotedPrice: quote.quotedPrice,
        });
        cycleAlerts.push(alert);
        skipped.push({ id: note.id, reason: "bid_below_quoted_floor" });
        continue;
      }

      const amountToTake = Math.min(Number(note.amount), remainingBudget);
      if (amountToTake <= 0) {
        const alert = this.pushAlert("warn", "cycle_budget_exhausted", {
          noteId: note.id,
          maxSingleRebalanceAmount: this.config.maxSingleRebalanceAmount,
        });
        cycleAlerts.push(alert);
        skipped.push({ id: note.id, reason: "budget_exhausted" });
        break;
      }

      const expectedEthProceeds = amountToTake * bestBid;

      if (dryRun) {
        remainingBudget -= amountToTake;
        processed.push({
          id: note.id,
          noteClass: quote.noteClass,
          amount: amountToTake,
          executionPrice: bestBid,
          expectedEthProceeds,
          mode: "dry_run",
        });
        continue;
      }

      if (typeof ctx.sellOnBook !== "function") {
        const alert = this.pushAlert("error", "missing_sell_adapter", { noteId: note.id });
        cycleAlerts.push(alert);
        skipped.push({ id: note.id, reason: "missing_sell_adapter" });
        continue;
      }

      const sale = await ctx.sellOnBook({
        note,
        amount: amountToTake,
        minPrice: quote.quotedPrice,
      });

      const filledAmount = Number(sale?.filledAmount ?? 0);
      const ethProceeds = Number(sale?.ethProceeds ?? 0);

      let bridgedEth = 0;
      if (filledAmount > 0 && ethProceeds > 0 && typeof ctx.bridgeToEth === "function") {
        const bridgeRes = await ctx.bridgeToEth(ethProceeds);
        bridgedEth = Number(bridgeRes?.bridgedEth ?? 0);
      }

      remainingBudget -= filledAmount;
      processed.push({
        id: note.id,
        noteClass: quote.noteClass,
        amount: filledAmount,
        executionPrice: bestBid,
        ethProceeds,
        bridgedEth,
        mode: "live",
      });
    }

    this.lastRunAt = nowMs;

    return {
      status: "ok",
      dryRun,
      remainingBudget,
      processed,
      skipped,
      alerts: cycleAlerts,
    };
  }
}

export function simulateNBridges({
  nBridges,
  lendAmountPerBridge = 100,
  stuckProbability = 0.05,
  referencePrice = 0.82,
  withPolicyAndRebalance = true,
  rebalanceRecoveryRate = 0.9,
}) {
  let stuckBtcTac = 0;
  let reusableEthCapacity = 0;

  for (let i = 1; i <= nBridges; i += 1) {
    const isStuck =
      stuckProbability > 0 && i % Math.max(1, Math.round(1 / stuckProbability)) === 0;

    if (!isStuck) {
      reusableEthCapacity += lendAmountPerBridge;
      continue;
    }

    stuckBtcTac += lendAmountPerBridge;

    if (withPolicyAndRebalance) {
      const quote = evaluateStuckTacQuote(
        { amount: lendAmountPerBridge, transferCount: 256, exitOpcode: null },
        referencePrice,
        { dryRun: false }
      );
      if (quote.accepted) {
        const recoveredUnits =
          lendAmountPerBridge * (quote.quotedPrice / referencePrice) * rebalanceRecoveryRate;
        stuckBtcTac = Math.max(0, stuckBtcTac - lendAmountPerBridge);
        reusableEthCapacity += recoveredUnits;
      }
    }
  }

  return {
    nBridges,
    withPolicyAndRebalance,
    stuckBtcTac: Number(stuckBtcTac.toFixed(2)),
    reusableEthCapacity: Number(reusableEthCapacity.toFixed(2)),
  };
}
