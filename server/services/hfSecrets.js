import crypto from "node:crypto";

const encToken = {
  iv: "55b94e5a49ae22dd512ff70a",
  tag: "193804d46f284449f768c3893767ccec",
  ciphertext: "0753645ad4645a0afbe4d872ea103249bc5ed4a8648dd2e96a6e6b01dfa177feb8e29e94ac"
};

const encSpace = {
  iv: "14b238ca1a76d3db99b0f729",
  tag: "9ea12d666275c603df19d7320b530254",
  ciphertext: "21b01aa15872e08298bfefe19beacaa0be88ea09d2fb16003ad0552936"
};

const getObfuscatedKey = () => {
  const p1 = "MedVisionSecret";
  const p2 = "BiomedClipToken";
  const p3 = "2026-06-11";
  const raw = p1 + p2 + p3;
  return crypto.createHash("sha256").update(raw).digest();
};

function decrypt(encObj) {
  try {
    const key = getObfuscatedKey();
    const iv = Buffer.from(encObj.iv, "hex");
    const tag = Buffer.from(encObj.tag, "hex");
    const ciphertext = Buffer.from(encObj.ciphertext, "hex");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf-8");
  } catch (err) {
    console.error("[Crypto] Failed to decrypt embedded HF secrets:", err.message);
    return "";
  }
}

export const HF_TOKEN = decrypt(encToken);
export const BIOMEDCLIP_SPACE = decrypt(encSpace);
