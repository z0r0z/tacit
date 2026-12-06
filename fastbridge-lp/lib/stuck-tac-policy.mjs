export const MAX_REGULAR_BRIDGE_TRANSFERS = 255;
export const SHIELDED_POOL_EXIT_OPCODE = "0x6d";

export const DEFAULT_STUCK_TAC_CONFIG = Object.freeze({
  enabled: true,
  dryRun: true,
  floorPriceRatio: 0.85,
  maxSingleRebalanceAmount: 500,
  maxBatchPerCycle: 10,
  maxSlippageBps: 300,
  cooldownMs: 60_000,
  classHaircutBps: Object.freeze({
    clean: 0,
    long_history: 500,
    pool_exit: 1200,
  }),
  allowClasses: Object.freeze(["clean", "long_history", "pool_exit"]),
});

export function classifyTacNote(note) {
  const opcode =
    typeof note?.exitOpcode === "string"
      ? note.exitOpcode.trim().toLowerCase()
      : null;

  if (opcode === SHIELDED_POOL_EXIT_OPCODE) {
    return "pool_exit";
  }

  const transfers = Number(note?.transferCount ?? 0);
  if (Number.isFinite(transfers) && transfers > MAX_REGULAR_BRIDGE_TRANSFERS) {
    return "long_history";
  }

  return "clean";
}

export function canGoHomeViaRegularBridge(note) {
  return classifyTacNote(note) === "clean";
}

export function evaluateStuckTacQuote(note, referencePrice, rawConfig = {}) {
  const cfg = {
    ...DEFAULT_STUCK_TAC_CONFIG,
    ...rawConfig,
    classHaircutBps: {
      ...DEFAULT_STUCK_TAC_CONFIG.classHaircutBps,
      ...(rawConfig?.classHaircutBps ?? {}),
    },
  };

  const amount = Number(note?.amount ?? 0);
  const refPrice = Number(referencePrice ?? 0);

  if (!cfg.enabled) {
    return {
      accepted: false,
      reason: "policy_disabled",
      noteClass: classifyTacNote(note),
      quotedPrice: 0,
      haircutBps: 0,
    };
  }

  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      accepted: false,
      reason: "invalid_amount",
      noteClass: classifyTacNote(note),
      quotedPrice: 0,
      haircutBps: 0,
    };
  }

  if (!Number.isFinite(refPrice) || refPrice <= 0) {
    return {
      accepted: false,
      reason: "invalid_reference_price",
      noteClass: classifyTacNote(note),
      quotedPrice: 0,
      haircutBps: 0,
    };
  }

  const noteClass = classifyTacNote(note);
  if (!Array.isArray(cfg.allowClasses) || !cfg.allowClasses.includes(noteClass)) {
    return {
      accepted: false,
      reason: "class_not_allowed",
      noteClass,
      quotedPrice: 0,
      haircutBps: 0,
    };
  }

  const haircutBps = Number(cfg.classHaircutBps[noteClass] ?? 0);
  const haircutMultiplier = Math.max(0, 1 - haircutBps / 10_000);
  const floorPrice = refPrice * Number(cfg.floorPriceRatio ?? 0.85);
  const rawQuotePrice = refPrice * haircutMultiplier;
  const quotedPrice = Math.max(rawQuotePrice, floorPrice);

  return {
    accepted: true,
    reason: "ok",
    noteClass,
    amount,
    referencePrice: refPrice,
    floorPrice,
    haircutBps,
    quotedPrice,
    effectiveDiscountBps: Math.round(((refPrice - quotedPrice) / refPrice) * 10_000),
  };
                       }
    
