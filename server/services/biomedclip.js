/**
 * MedVision — BiomedCLIP Service
 * Calls the BiomedCLIP HuggingFace Space via direct HTTP queue endpoints.
 */

const MAX_RETRIES = 3;
const RETRY_DELAY = 5000; // 5 seconds

/**
 * Helper to dynamically resolve the Space host URL from Hugging Face API.
 */
async function getSpaceHost(spaceId, token) {
  try {
    const res = await fetch(`https://huggingface.co/api/spaces/${spaceId}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    if (res.status === 200) {
      const json = await res.json();
      if (json.host) return json.host;
    }
  } catch (e) {
    console.warn(`[BiomedCLIP] Failed to fetch host from HF API: ${e.message}. Falling back to default format.`);
  }
  const [username, repo] = spaceId.split("/");
  const cleanUsername = username.toLowerCase().replace(/_/g, "-");
  const cleanRepo = repo.toLowerCase().replace(/_/g, "-");
  return `https://${cleanUsername}-${cleanRepo}.hf.space`;
}

/**
 * Classify a medical image using BiomedCLIP (zero-shot).
 *
 * @param {Buffer} imageBuffer — Raw image buffer
 * @param {string[]} labels — Array of classification labels
 * @param {string} spaceId — HuggingFace Space ID
 * @param {string} hfToken — HuggingFace access token
 * @returns {Promise<{model: string, results: Object<string,number>, latency_ms: number}>}
 */
export async function classifyWithBiomedCLIP(imageBuffer, labels, spaceId, hfToken) {
  const startTime = Date.now();
  let lastError = null;

  // Resolve host once
  const host = await getSpaceHost(spaceId, hfToken);
  const apiPrefix = `${host}/gradio_api`;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`[BiomedCLIP] Attempt ${attempt}/${MAX_RETRIES} — connecting to direct HTTP API at ${apiPrefix}…`);

      // Convert buffer to base64 Data URL
      const base64Image = `data:image/png;base64,${imageBuffer.toString("base64")}`;

      // Step 1: Join the Gradio queue
      const joinRes = await fetch(`${apiPrefix}/call/classify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(hfToken ? { "Authorization": `Bearer ${hfToken}` } : {})
        },
        body: JSON.stringify({
          data: [
            { url: base64Image },
            labels.join(", ")
          ]
        })
      });

      if (!joinRes.ok) {
        throw new Error(`Queue join failed with status ${joinRes.status}: ${await joinRes.text()}`);
      }

      const joinJson = await joinRes.json();
      const eventId = joinJson.event_id;
      if (!eventId) {
        throw new Error(`Queue join did not return event_id: ${JSON.stringify(joinJson)}`);
      }

      // Step 2: Stream results using GET
      const eventRes = await fetch(`${apiPrefix}/call/classify/${eventId}`, {
        headers: hfToken ? { "Authorization": `Bearer ${hfToken}` } : {}
      });

      if (!eventRes.ok) {
        throw new Error(`Event stream failed with status ${eventRes.status}: ${await eventRes.text()}`);
      }

      const reader = eventRes.body.getReader();
      const decoder = new TextDecoder();
      let done = false;
      let fullOutput = "";
      while (!done) {
        const { value, done: doneReading } = await reader.read();
        done = doneReading;
        if (value) {
          fullOutput += decoder.decode(value, { stream: !done });
        }
      }

      // Parse the results from the SSE chunks
      const lines = fullOutput.split("\n");
      let rawData = null;
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          try {
            const parsed = JSON.parse(line.substring(6));
            if (parsed && (Array.isArray(parsed) || typeof parsed === "object")) {
              rawData = parsed;
            }
          } catch (e) {
            // Ignore intermediate non-JSON or heartbeat chunks
          }
        }
      }

      if (!rawData) {
        throw new Error("No valid prediction output found in SSE event stream");
      }

      const latency = Date.now() - startTime;
      const finalData = Array.isArray(rawData) ? rawData[0] : rawData;

      // Parse Gradio Label output format
      let results = {};
      if (finalData && finalData.confidences) {
        for (const conf of finalData.confidences) {
          results[conf.label] = conf.confidence;
        }
      } else if (finalData && typeof finalData === "object") {
        results = finalData;
      }

      console.log(`[BiomedCLIP] SUCCESS in ${latency}ms — ${Object.keys(results).length} labels classified`);

      return {
        model: "BiomedCLIP",
        model_id: "microsoft/BiomedCLIP-PubMedBERT_256-vit_base_patch16_224",
        results,
        latency_ms: latency,
        status: "success",
      };
    } catch (err) {
      lastError = err;
      console.warn(`[BiomedCLIP] Attempt ${attempt} failed: ${err.message}`);

      if (attempt < MAX_RETRIES) {
        console.log(`[BiomedCLIP] Retrying in ${RETRY_DELAY / 1000}s…`);
        await new Promise((r) => setTimeout(r, RETRY_DELAY));
      }
    }
  }

  // All retries exhausted
  const latency = Date.now() - startTime;
  console.error(`[BiomedCLIP] ALL RETRIES FAILED after ${latency}ms: ${lastError?.message}`);

  return {
    model: "BiomedCLIP",
    model_id: "microsoft/BiomedCLIP-PubMedBERT_256-vit_base_patch16_224",
    results: null,
    latency_ms: latency,
    status: "error",
    error: lastError?.message || "Unknown error",
  };
}
