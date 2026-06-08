import fs from "node:fs";
import path from "node:path";

const QUOTA_FILE = path.join(process.cwd(), "data", "quota.json");

const LIMIT_RPM = 15;
const LIMIT_RPD = 1500;

let quotaState = {
  requests24h: [],
  blockedUntil: 0,
};

function loadQuota() {
  try {
    const dir = path.dirname(QUOTA_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (fs.existsSync(QUOTA_FILE)) {
      const content = fs.readFileSync(QUOTA_FILE, "utf-8");
      const data = JSON.parse(content);
      quotaState.requests24h = Array.isArray(data.requests24h) ? data.requests24h : [];
      quotaState.blockedUntil = typeof data.blockedUntil === "number" ? data.blockedUntil : 0;
    }
  } catch (err) {
    console.error("[Quota Service] Failed to load quota state:", err.message);
  }
}

function saveQuota() {
  try {
    const dir = path.dirname(QUOTA_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(QUOTA_FILE, JSON.stringify(quotaState, null, 2), "utf-8");
  } catch (err) {
    console.error("[Quota Service] Failed to save quota state:", err.message);
  }
}

loadQuota();

function cleanOldRequests() {
  const now = Date.now();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;
  quotaState.requests24h = quotaState.requests24h.filter(t => t > oneDayAgo);
}

export const quotaService = {
  registerRequest() {
    cleanOldRequests();
    quotaState.requests24h.push(Date.now());
    saveQuota();
  },

  flagBlocked(retryAfterMs = 60000) {
    quotaState.blockedUntil = Date.now() + retryAfterMs;
    saveQuota();
    console.warn(`[Quota Service] Quota exhausted. App blocked until ${new Date(quotaState.blockedUntil).toISOString()}`);
  },

  getQuotaStatus() {
    cleanOldRequests();
    const now = Date.now();
    
    const oneMinAgo = now - 60000;
    const usedRPM = quotaState.requests24h.filter(t => t > oneMinAgo).length;
    const remainingRPM = Math.max(0, LIMIT_RPM - usedRPM);

    const usedRPD = quotaState.requests24h.length;
    const remainingRPD = Math.max(0, LIMIT_RPD - usedRPD);

    const isRateLimitedRPM = remainingRPM <= 0;
    const isRateLimitedRPD = remainingRPD <= 0;
    
    let isBlocked = isRateLimitedRPD || now < quotaState.blockedUntil;
    let blockedUntil = quotaState.blockedUntil;

    if (isRateLimitedRPD && !quotaState.blockedUntil) {
      blockedUntil = now + 24 * 60 * 60 * 1000;
      quotaState.blockedUntil = blockedUntil;
      saveQuota();
      isBlocked = true;
    }

    const retryAfterMs = isBlocked ? Math.max(0, blockedUntil - now) : 0;

    return {
      limitRPM: LIMIT_RPM,
      usedRPM,
      remainingRPM,
      limitRPD: LIMIT_RPD,
      usedRPD,
      remainingRPD,
      isBlocked,
      blockedUntil,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
    };
  }
};

export function wrapGeminiClient(ai) {
  if (!ai || !ai.models || !ai.models.generateContent) return ai;

  const originalGenerateContent = ai.models.generateContent.bind(ai.models);
  ai.models.generateContent = async (...args) => {
    quotaService.registerRequest();
    try {
      return await originalGenerateContent(...args);
    } catch (err) {
      const errStr = (err.message || "").toLowerCase();
      const isRateLimit = errStr.includes("429") || 
                          errStr.includes("quota") || 
                          errStr.includes("limit") || 
                          errStr.includes("exhausted") || 
                          errStr.includes("resource_exhausted") ||
                          err.code === 429 ||
                          err.status === "RESOURCE_EXHAUSTED";
      if (isRateLimit) {
        let retryAfterMs = 60000; // default 1 minute (RPM limit)
        
        // Detect daily limits
        if (errStr.includes("day") || errStr.includes("daily") || errStr.includes("per day") || errStr.includes("jour")) {
          retryAfterMs = 24 * 60 * 60 * 1000; // 24 hours (RPD limit)
        } else {
          try {
            const delayMatch = err.message.match(/retry in ([\d\.]+)s/i);
            if (delayMatch && delayMatch[1]) {
              retryAfterMs = parseFloat(delayMatch[1]) * 1000;
            } else {
              const cleanMsg = err.message.trim();
              if (cleanMsg.startsWith("{") || cleanMsg.startsWith("[")) {
                const parsed = JSON.parse(cleanMsg);
                const apiError = parsed.error || parsed;
                if (apiError.details) {
                  const retryInfo = apiError.details.find(d => d["@type"]?.includes("RetryInfo"));
                  if (retryInfo && retryInfo.retryDelay) {
                    const sec = parseInt(retryInfo.retryDelay);
                    if (!isNaN(sec)) {
                      retryAfterMs = sec * 1000;
                    }
                  }
                }
              }
            }
          } catch (e) {}
        }
        quotaService.flagBlocked(retryAfterMs);
      }
      throw err;
    }
  };
  return ai;
}
