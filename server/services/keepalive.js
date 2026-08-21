

const PING_INTERVAL = 840_000; 

class KeepaliveBot {
  constructor() {
    
    this.spaces = new Map();
  }

  
  async _getSpaceHost(spaceId, token) {
    try {
      const res = await fetch(`https://huggingface.co/api/spaces/${spaceId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (res.status === 200) {
        const json = await res.json();
        if (json.host) return json.host;
      }
    } catch (e) {
      
    }
    const [username, repo] = spaceId.split("/");
    const cleanUsername = username.toLowerCase().replace(/_/g, "-");
    const cleanRepo = repo.toLowerCase().replace(/_/g, "-");
    return `https://${cleanUsername}-${cleanRepo}.hf.space`;
  }

  
  register(spaceId, name, hfToken) {
    if (this.spaces.has(spaceId)) return;

    const entry = {
      name,
      hfToken,
      interval: null,
      lastPing: null,
      status: "registered",
    };

    
    entry.interval = setInterval(() => this._ping(spaceId), PING_INTERVAL);

    this.spaces.set(spaceId, entry);

    
    this._ping(spaceId);

    console.log(`[Keepalive] Registered: ${name} (${spaceId}) — pinging every 14min`);
  }

  
  async _ping(spaceId) {
    const entry = this.spaces.get(spaceId);
    if (!entry) return;

    try {
      
      const metaRes = await fetch(`https://huggingface.co/api/spaces/${spaceId}`, {
        headers: entry.hfToken ? { Authorization: `Bearer ${entry.hfToken}` } : {}
      });

      let stage = "UNKNOWN";
      let host = null;

      if (metaRes.ok) {
        const meta = await metaRes.json();
        stage = meta.runtime?.stage || "UNKNOWN";
        host = meta.host;
      }

      
      if (!host) {
        host = await this._getSpaceHost(spaceId, entry.hfToken);
      }

      console.log(`[Keepalive] Status de l'espace ${entry.name} (${spaceId}): ${stage}`);

      
      const stagesToWake = ["SLEEPING", "PAUSED", "STOPPED", "CRASHED", "ERROR"];
      if (stagesToWake.includes(stage.toUpperCase())) {
        console.log(`[Keepalive] L'espace ${entry.name} n'est pas actif (status: ${stage}). Envoi d'une requete de reveil...`);
        const restartRes = await fetch(`https://huggingface.co/api/spaces/${spaceId}/restart`, {
          method: "POST",
          headers: entry.hfToken ? { Authorization: `Bearer ${entry.hfToken}` } : {}
        });

        if (restartRes.ok) {
          console.log(`[Keepalive] Requete de reveil (restart) envoyee avec succes.`);
          entry.status = "waking_up";
          entry.lastPing = Date.now();
          return;
        } else {
          console.error(`[Keepalive] Echec de la requete de reveil: ${restartRes.status} ${restartRes.statusText}`);
        }
      }

      
      if (stage === "BUILDING" || stage === "RUNNING_BUILDING" || stage === "CONFIGURING") {
        console.log(`[Keepalive] L'espace ${entry.name} est en cours de demarrage (status: ${stage}). En attente...`);
        entry.status = "waking_up";
        entry.lastPing = Date.now();
        return;
      }

      const apiPrefix = `${host}/gradio_api`;

      
      const joinRes = await fetch(`${apiPrefix}/call/healthcheck`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(entry.hfToken ? { "Authorization": `Bearer ${entry.hfToken}` } : {})
        },
        body: JSON.stringify({ data: [] })
      });

      if (!joinRes.ok) {
        throw new Error(`Queue join failed: ${joinRes.status}`);
      }

      const joinJson = await joinRes.json();
      const eventId = joinJson.event_id;
      if (!eventId) {
        throw new Error("No event_id returned");
      }

      
      const eventRes = await fetch(`${apiPrefix}/call/healthcheck/${eventId}`, {
        headers: entry.hfToken ? { "Authorization": `Bearer ${entry.hfToken}` } : {}
      });

      if (!eventRes.ok) {
        throw new Error(`Event stream failed: ${eventRes.status}`);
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

      
      const lines = fullOutput.split("\n");
      let data = null;
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          try {
            data = JSON.parse(line.substring(6));
          } catch (e) {}
        }
      }

      entry.lastPing = Date.now();
      entry.status = "alive";
      console.log(`[Keepalive] PING OK — ${entry.name} responded: ${JSON.stringify(data)}`);
    } catch (err) {
      entry.status = "unreachable";
      console.warn(`[Keepalive] PING FAILED — ${entry.name}: ${err.message}`);
    }
  }

  
  status() {
    const result = {};
    for (const [id, entry] of this.spaces) {
      result[id] = {
        name: entry.name,
        status: entry.status,
        lastPing: entry.lastPing ? new Date(entry.lastPing).toISOString() : null,
      };
    }
    return result;
  }

  
  shutdown() {
    for (const [id, entry] of this.spaces) {
      if (entry.interval) clearInterval(entry.interval);
      console.log(`[Keepalive] Stopped: ${entry.name}`);
    }
    this.spaces.clear();
  }
}

export const keepaliveBot = new KeepaliveBot();
