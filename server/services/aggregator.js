


export function aggregateResults(biomedclipResult, geminiResult, metadata = {}) {
  const analysis = {
    id: generateId(),
    timestamp: new Date().toISOString(),
    image: metadata,

    
    classification: {
      biomedclip: biomedclipResult,
      
    },

    
    interpretation: geminiResult,

    
    summary: buildSummary(biomedclipResult),

    
    performance: {
      total_latency_ms: Math.max(
        biomedclipResult?.latency_ms || 0,
        geminiResult?.latency_ms || 0
      ),
      models_succeeded: [
        biomedclipResult?.status === "success" ? "BiomedCLIP" : null,
        geminiResult?.status === "success" ? "Gemini" : null,
      ].filter(Boolean),
      models_failed: [
        biomedclipResult?.status === "error" ? "BiomedCLIP" : null,
        geminiResult?.status === "error" ? "Gemini" : null,
      ].filter(Boolean),
    },

    
    disclaimer:
      "Ce résultat est généré par des modèles d'IA pour la RECHERCHE uniquement. " +
      "Il ne constitue PAS un avis médical et ne doit PAS être utilisé pour des décisions cliniques.",
  };

  return analysis;
}


function buildSummary(biomedclipResult) {
  if (!biomedclipResult || biomedclipResult.status === "error" || !biomedclipResult.results) {
    return {
      top_prediction: null,
      confidence: null,
      confidence_level: "unavailable",
    };
  }

  const sorted = Object.entries(biomedclipResult.results).sort((a, b) => b[1] - a[1]);

  if (sorted.length === 0) {
    return {
      top_prediction: null,
      confidence: null,
      confidence_level: "unavailable",
    };
  }

  const [topLabel, topProb] = sorted[0];
  const secondProb = sorted.length > 1 ? sorted[1][1] : 0;
  const margin = topProb - secondProb;

  let confidenceLevel;
  if (topProb >= 0.8 && margin >= 0.3) {
    confidenceLevel = "high";
  } else if (topProb >= 0.5 && margin >= 0.15) {
    confidenceLevel = "medium";
  } else {
    confidenceLevel = "low";
  }

  return {
    top_prediction: topLabel,
    confidence: topProb,
    confidence_level: confidenceLevel,
    margin_over_second: margin,
    all_predictions: sorted.map(([label, prob]) => ({ label, probability: prob })),
  };
}


function generateId() {
  return "mv_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}
