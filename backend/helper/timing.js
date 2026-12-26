/**
 * One consistent log line per pipeline stage, so production logs can show where an upload
 * or an objective extraction actually spent its time (Render + Neon + a free Gemini key can
 * make any one of these slow, and it is never obvious which one without this).
 * Grep for "[timing]" to follow one request or job end to end.
 */
export const logTiming = (stage, ms, extra = "") => {
  console.info(`[timing] ${stage} ${Math.round(ms)}ms${extra ? ` ${extra}` : ""}`);
};

/** Runs `fn`, logs how long it took (even if it threw), and returns/rethrows normally. */
export const withTiming = async (stage, fn, extra = "") => {
  const started = Date.now();
  try {
    const result = await fn();
    logTiming(stage, Date.now() - started, extra);
    return result;
  } catch (error) {
    logTiming(stage, Date.now() - started, `${extra} FAILED: ${error.message}`.trim());
    throw error;
  }
};
