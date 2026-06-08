/**
 * MedVision — BiomedCLIP Service
 * Calls the BiomedCLIP HuggingFace Space via direct HTTP queue endpoints.
 */

import { vault } from "./vault.js";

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
  const classifyPath = vault.getSecret("BIOMEDCLIP_CLASSIFY_ENDPOINT") || "/call/classify";

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`[BiomedCLIP] Attempt ${attempt}/${MAX_RETRIES} — connecting to direct HTTP API at ${apiPrefix}…`);

      // Convert buffer to base64 Data URL
      const base64Image = `data:image/png;base64,${imageBuffer.toString("base64")}`;

      // Step 1: Join the Gradio queue
      console.log("[BiomedCLIP] Step 1: Sending request to join queue...");
      const joinRes = await fetch(`${apiPrefix}${classifyPath}`, {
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
      console.log("[BiomedCLIP] Queue joined. eventId:", eventId);
      if (!eventId) {
        throw new Error(`Queue join did not return event_id: ${JSON.stringify(joinJson)}`);
      }

      // Step 2: Stream results using GET
      console.log("[BiomedCLIP] Step 2: Fetching event stream...");
      const eventRes = await fetch(`${apiPrefix}${classifyPath}/${eventId}`, {
        headers: hfToken ? { "Authorization": `Bearer ${hfToken}` } : {}
      });

      if (!eventRes.ok) {
        throw new Error(`Event stream failed with status ${eventRes.status}: ${await eventRes.text()}`);
      }

      console.log("[BiomedCLIP] Stream received. Creating reader...");
      const reader = eventRes.body.getReader();
      const decoder = new TextDecoder();
      let done = false;
      let fullOutput = "";
      let rawData = null;
      console.log("[BiomedCLIP] Entering SSE event stream read loop...");
      while (!done) {
        const { value, done: doneReading } = await reader.read();
        done = doneReading;
        if (value) {
          const chunk = decoder.decode(value, { stream: !done });
          fullOutput += chunk;

          // Parse SSE chunks dynamically as they arrive
          const lines = fullOutput.split("\n");
          let hasComplete = false;
          let hasError = false;

          for (const line of lines) {
            if (line.startsWith("event: complete")) {
              hasComplete = true;
            } else if (line.startsWith("event: error")) {
              hasError = true;
            } else if (line.startsWith("data: ")) {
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

          if (hasComplete && rawData) {
            await reader.cancel();
            break;
          }
          if (hasError) {
            await reader.cancel();
            throw new Error(rawData?.message || "Gradio pipeline returned an error event");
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
