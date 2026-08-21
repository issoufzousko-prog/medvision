

import crypto from "node:crypto";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";


const MAGIC = Buffer.from("MVLT", "ascii");       
const VERSION = 0x03;                               
const NUM_LAYERS = 100;                             
const ECC_CURVE = "secp521r1";                      
const ECC_PUB_KEY_LEN = 133;                        
const SALT_LEN = 32;                                
const IV_LEN = 12;                                  
const TAG_LEN = 16;                                 
const AES_KEY_LEN = 32;                             
const CIPHER_ALGO = "aes-256-gcm";                  
const HKDF_DIGEST = "sha512";                       
const HKDF_INFO_PREFIX = "MVLT:ECC:v3:";            


const LAYER_HEADER_SIZE = ECC_PUB_KEY_LEN + SALT_LEN + IV_LEN + TAG_LEN;

const TOTAL_HEADER_SIZE = MAGIC.length + 1 + 1 + (NUM_LAYERS * LAYER_HEADER_SIZE);


const V2_VERSION = 0x02;
const V2_NUM_LAYERS = 10;
const V2_PBKDF2_BASE_ITERATIONS = 600_000;
const V2_LAYER_HEADER_SIZE = SALT_LEN + IV_LEN + TAG_LEN; 

let localFilename;
try {
  localFilename = fileURLToPath(import.meta.url);
} catch {
  try {
    localFilename = __filename;
  } catch {
    localFilename = "";
  }
}

let localDirname;
try {
  if (localFilename) {
    localDirname = path.dirname(localFilename);
  } else {
    localDirname = __dirname;
  }
} catch {
  localDirname = process.cwd();
}

const isPackaged = typeof process.pkg !== "undefined";
const VAULT_PATH = isPackaged
  ? path.join(path.dirname(process.execPath), "vault.enc")
  : path.join(localDirname, "..", "vault.enc");





const LAYER_CONTEXTS = Array.from({ length: NUM_LAYERS }, (_, i) => {
  const names = [
    "SHIELD", "ARMOR", "BARRIER", "FORTRESS", "BASTION",
    "RAMPART", "CITADEL", "STRONGHOLD", "SANCTUARY", "VAULT",
    "AEGIS", "GUARDIAN", "SENTINEL", "WARDEN", "KEEPER",
    "PROTECTOR", "DEFENDER", "BULWARK", "PALISADE", "PARAPET",
    "CURTAIN", "MOAT", "TOWER", "GATEHOUSE", "BATTLEMENT",
    "CRENELLATION", "MERLON", "EMBRASURE", "TURRET", "DONJON",
    "BARBICAN", "PORTCULLIS", "DRAWBRIDGE", "MACHICOLATION", "LOOPHOLE",
    "REDOUBT", "RAVELIN", "HORNWORK", "CROWNWORK", "TENAILLE",
    "GLACIS", "COUNTERSCARP", "COVERED_WAY", "CAPONIER", "FLECHE",
    "LUNETTE", "BONNET", "CAVALIER", "ORILLON", "GORGE",
    "OUBLIETTE", "POSTERN", "SALLY_PORT", "BERM", "ESCARP",
    "PEEL_TOWER", "BROCH", "MOTTE", "BAILEY", "KEEP",
    "WARD", "CASEMATE", "PILLAR", "KEYSTONE", "CORNERSTONE",
    "FOUNDATION", "BEDROCK", "ANVIL", "CRUCIBLE", "FORGE",
    "TEMPLAR", "PALADIN", "CENTURION", "PRAETORIAN", "LEGION",
    "PHALANX", "SPARTAN", "HOPLITE", "CATAPHRACT", "JANISSARY",
    "SAMURAI", "RONIN", "SHOGUN", "DAIMYO", "BUSHIDO",
    "DRAGON", "PHOENIX", "GRIFFIN", "CHIMERA", "HYDRA",
    "KRAKEN", "LEVIATHAN", "BEHEMOTH", "TITAN", "COLOSSUS",
    "APEX", "ZENITH", "PINNACLE", "SUMMIT", "OMEGA",
  ];
  return `MVLT:ECC:LAYER:${i}:SECP521R1:${names[i]}`;
});




function generateMachineFingerprint() {
  const components = [];

  
  components.push(`host:${os.hostname()}`);

  
  const cpus = os.cpus();
  if (cpus.length > 0) {
    components.push(`cpu:${cpus[0].model}`);
  }

  
  components.push(`cores:${cpus.length}`);

  
  components.push(`os:${os.platform()}:${os.arch()}`);

  
  const username = os.userInfo().username;
  components.push(`user:${username}`);

  
  components.push(`mem:${os.totalmem()}`);

  
  const networkInterfaces = os.networkInterfaces();
  const sortedNames = Object.keys(networkInterfaces).sort();
  let macAddress = "00:00:00:00:00:00";
  for (const name of sortedNames) {
    const interfaces = networkInterfaces[name];
    for (const iface of interfaces) {
      if (!iface.internal && iface.mac && iface.mac !== "00:00:00:00:00:00") {
        macAddress = iface.mac;
        break;
      }
    }
    if (macAddress !== "00:00:00:00:00:00") break;
  }
  components.push(`mac:${macAddress}`);

  
  const raw = components.join("|");
  const hash = crypto.createHash("sha512").update(raw).digest("hex");

  return hash;
}




function deriveStaticKeyPair(fingerprint, layerIndex) {
  
  const context = LAYER_CONTEXTS[layerIndex];
  const seedMaterial = `${fingerprint}::${context}::STATIC_KEY_DERIVATION`;
  
  
  
  let seed = crypto.createHash("sha512").update(seedMaterial).digest();
  const seed2 = crypto.createHash("sha512").update(Buffer.concat([seed, Buffer.from(context)])).digest();
  
  
  const combinedSeed = Buffer.concat([seed, seed2]).subarray(0, 66);
  
  
  const ecdh = crypto.createECDH(ECC_CURVE);
  
  
  
  
  const privKeyBytes = Buffer.from(combinedSeed);
  privKeyBytes[0] &= 0x01; 
  
  
  if (privKeyBytes.every(b => b === 0)) {
    privKeyBytes[privKeyBytes.length - 1] = 1;
  }
  
  ecdh.setPrivateKey(privKeyBytes);
  
  const publicKeyBuf = ecdh.getPublicKey();
  const privateKeyBuf = ecdh.getPrivateKey();
  
  
  wipeBuffer(seed);
  wipeBuffer(seed2);
  wipeBuffer(combinedSeed);
  wipeBuffer(privKeyBytes);
  
  return { ecdh, publicKeyBuf, privateKeyBuf };
}




function deriveAESKey(sharedSecret, salt, layerIndex) {
  const info = Buffer.from(`${HKDF_INFO_PREFIX}LAYER:${layerIndex}:AES256_KEY`);
  return crypto.hkdfSync(HKDF_DIGEST, sharedSecret, salt, info, AES_KEY_LEN);
}




function encryptLayer(plaintext, key, iv) {
  const cipher = crypto.createCipheriv(CIPHER_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return { ciphertext: encrypted, authTag };
}


function decryptLayer(ciphertext, key, iv, authTag) {
  const decipher = crypto.createDecipheriv(CIPHER_ALGO, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}




function encrypt(secrets, vaultPath = VAULT_PATH) {
  const fingerprint = generateMachineFingerprint();

  
  const layerEphemeralPubKeys = [];
  const layerSalts = [];
  const layerIVs = [];
  const layerTags = [];

  
  const ephemeralECDHs = [];
  const staticKeyPairs = [];
  const aesKeys = [];

  
  let data = Buffer.from(JSON.stringify(secrets), "utf-8");

  console.log(`[Vault] [Chiffrement] Chiffrement CASCADE ECC ×${NUM_LAYERS} en cours...`);
  const startTime = Date.now();

  
  for (let i = 0; i < NUM_LAYERS; i++) {
    
    const ephemeral = crypto.createECDH(ECC_CURVE);
    ephemeral.generateKeys();
    ephemeralECDHs.push(ephemeral);

    
    const staticKP = deriveStaticKeyPair(fingerprint, i);
    staticKeyPairs.push(staticKP);

    
    const sharedSecret = ephemeral.computeSecret(staticKP.publicKeyBuf);

    
    const salt = crypto.randomBytes(SALT_LEN);
    const iv = crypto.randomBytes(IV_LEN);
    layerSalts.push(salt);
    layerIVs.push(iv);

    
    const aesKeyBuf = Buffer.from(deriveAESKey(sharedSecret, salt, i));
    aesKeys.push(aesKeyBuf);

    
    const result = encryptLayer(data, aesKeyBuf, iv);
    layerTags.push(result.authTag);

    
    layerEphemeralPubKeys.push(ephemeral.getPublicKey());

    
    wipeBuffer(sharedSecret);
    wipeBuffer(data);
    data = result.ciphertext;

    
    if ((i + 1) % 10 === 0) {
      console.log(`[Vault]    Couche ${i + 1}/${NUM_LAYERS} chiffrée...`);
    }
  }

  const encryptTime = Date.now() - startTime;

  
  const vaultSize = MAGIC.length + 1 + 1 + (NUM_LAYERS * LAYER_HEADER_SIZE) + data.length;
  const vaultBuffer = Buffer.alloc(vaultSize);
  let offset = 0;

  
  MAGIC.copy(vaultBuffer, offset);
  offset += MAGIC.length;

  
  vaultBuffer.writeUInt8(VERSION, offset);
  offset += 1;

  
  vaultBuffer.writeUInt8(NUM_LAYERS, offset);
  offset += 1;

  
  for (let i = 0; i < NUM_LAYERS; i++) {
    
    const pubKey = layerEphemeralPubKeys[i];
    pubKey.copy(vaultBuffer, offset);
    offset += ECC_PUB_KEY_LEN;

    
    layerSalts[i].copy(vaultBuffer, offset);
    offset += SALT_LEN;

    
    layerIVs[i].copy(vaultBuffer, offset);
    offset += IV_LEN;

    
    layerTags[i].copy(vaultBuffer, offset);
    offset += TAG_LEN;
  }

  
  data.copy(vaultBuffer, offset);

  
  fs.writeFileSync(vaultPath, vaultBuffer);

  
  try {
    fs.chmodSync(vaultPath, 0o600);
  } catch (e) {
    
    if (os.platform() === "win32") {
      try {
        const username = os.userInfo().username;
        execSync(`icacls "${vaultPath}" /inheritance:r /grant:r "${username}:(R,W)" /deny "Everyone:(R,W,D)"`, { stdio: "ignore" });
      } catch (e2) {
        
      }
    }
  }

  
  for (let i = 0; i < NUM_LAYERS; i++) {
    wipeBuffer(aesKeys[i]);
    wipeBuffer(layerSalts[i]);
    wipeBuffer(layerIVs[i]);
    wipeBuffer(layerEphemeralPubKeys[i]);
    if (staticKeyPairs[i]?.privateKeyBuf) {
      wipeBuffer(staticKeyPairs[i].privateKeyBuf);
    }
  }
  wipeBuffer(data);

  console.log(`[Vault] [Succes] Coffre-fort ECC chiffré et écrit → ${vaultPath}`);
  console.log(`[Vault]    Format: MVLT v${VERSION} | CASCADE ECC ×${NUM_LAYERS}`);
  console.log(`[Vault]    Courbe: ${ECC_CURVE} (NIST P-521, 521 bits)`);
  console.log(`[Vault]    Algorithme: ${NUM_LAYERS}× ECIES(ECDH + HKDF-SHA512 + AES-256-GCM)`);
  console.log(`[Vault]    Clés ECC éphémères: ${NUM_LAYERS} × 521 bits = ${NUM_LAYERS * 521} bits`);
  console.log(`[Vault]    Entropie sels: ${NUM_LAYERS * SALT_LEN * 8} bits (${NUM_LAYERS}×${SALT_LEN} octets)`);
  console.log(`[Vault]    Taille: ${vaultBuffer.length} octets`);
  console.log(`[Vault]    Durée: ${encryptTime}ms`);
  console.log(`[Vault]    Empreinte machine: ${fingerprint.substring(0, 16)}...`);

  return {
    vaultPath,
    size: vaultBuffer.length,
    layers: NUM_LAYERS,
    curve: ECC_CURVE,
    fingerprint: fingerprint.substring(0, 16) + "...",
    encryptTime,
  };
}




function decrypt(vaultPath = VAULT_PATH) {
  
  if (!fs.existsSync(vaultPath)) {
    throw new Error(
      `[Erreur] Coffre-fort introuvable: ${vaultPath}\n` +
      `   -> Exécutez d'abord: node vault-cli.js encrypt`
    );
  }

  const vaultBuffer = fs.readFileSync(vaultPath);

  
  const magic = vaultBuffer.subarray(0, 4);
  if (!magic.equals(MAGIC)) {
    throw new Error(
      "[Erreur] Fichier vault.enc corrompu — en-tête magique MVLT invalide"
    );
  }

  
  const version = vaultBuffer.readUInt8(4);
  
  
  if (version === V2_VERSION) {
    return decryptV2(vaultBuffer);
  }
  
  if (version !== VERSION) {
    throw new Error(
      `[Erreur] Version du coffre-fort non supportée: v${version} (attendu: v${VERSION})\n` +
      `   -> Recréez le coffre-fort: node vault-cli.js encrypt`
    );
  }

  
  const numLayers = vaultBuffer.readUInt8(5);
  if (numLayers < 1 || numLayers > 200) {
    throw new Error("[Erreur] Nombre de couches invalide dans vault.enc");
  }

  
  let offset = 6;
  const layerEphPubKeys = [];
  const layerSalts = [];
  const layerIVs = [];
  const layerTags = [];

  for (let i = 0; i < numLayers; i++) {
    layerEphPubKeys.push(vaultBuffer.subarray(offset, offset + ECC_PUB_KEY_LEN));
    offset += ECC_PUB_KEY_LEN;

    layerSalts.push(vaultBuffer.subarray(offset, offset + SALT_LEN));
    offset += SALT_LEN;

    layerIVs.push(vaultBuffer.subarray(offset, offset + IV_LEN));
    offset += IV_LEN;

    layerTags.push(vaultBuffer.subarray(offset, offset + TAG_LEN));
    offset += TAG_LEN;
  }

  
  let data = vaultBuffer.subarray(offset);

  
  const fingerprint = generateMachineFingerprint();

  
  const derivedKeys = [];
  const staticKeyPairs = [];

  console.log(`[Vault] [Dechiffrement] Déchiffrement CASCADE ECC ×${numLayers} en cours...`);
  const startTime = Date.now();

  try {
    for (let i = numLayers - 1; i >= 0; i--) {
      
      const staticKP = deriveStaticKeyPair(fingerprint, i);
      staticKeyPairs.push(staticKP);

      
      const sharedSecret = staticKP.ecdh.computeSecret(layerEphPubKeys[i]);

      
      const aesKey = Buffer.from(deriveAESKey(sharedSecret, layerSalts[i], i));
      derivedKeys.push(aesKey);

      
      const decrypted = decryptLayer(data, aesKey, layerIVs[i], layerTags[i]);

      
      wipeBuffer(sharedSecret);
      if (Buffer.isBuffer(data) && data !== vaultBuffer.subarray(offset)) {
        wipeBuffer(data);
      }

      data = decrypted;

      
      if ((numLayers - i) % 10 === 0) {
        console.log(`[Vault]    Couche ${numLayers - i}/${numLayers} déchiffrée...`);
      }
    }
  } catch (err) {
    
    for (const key of derivedKeys) wipeBuffer(key);
    for (const kp of staticKeyPairs) {
      if (kp?.privateKeyBuf) wipeBuffer(kp.privateKeyBuf);
    }
    throw new Error(
      "[Erreur] Échec de déchiffrement du coffre-fort ECC (cascade ×" + numLayers + ").\n" +
      "   Causes possibles :\n" +
      "   * vault.enc a été copié depuis une autre machine (empreinte machine différente)\n" +
      "   * vault.enc a été altéré ou corrompu\n" +
      "   * Le matériel de cette machine a changé (carte réseau, CPU, RAM)\n" +
      "   -> Recréez le coffre-fort: node vault-cli.js encrypt"
    );
  }

  const decryptTime = Date.now() - startTime;
  console.log(`[Vault] [Dechiffrement] Déchiffrement terminé en ${decryptTime}ms`);

  
  const secrets = JSON.parse(data.toString("utf-8"));

  
  for (const key of derivedKeys) wipeBuffer(key);
  for (const kp of staticKeyPairs) {
    if (kp?.privateKeyBuf) wipeBuffer(kp.privateKeyBuf);
  }
  wipeBuffer(data);

  return secrets;
}




function decryptV2(vaultBuffer) {
  console.log("[Vault] [Attention] Format v2 détecté — déchiffrement legacy (10 couches AES)...");
  
  const numLayers = vaultBuffer.readUInt8(5);
  
  let offset = 6;
  const layerSalts = [];
  const layerIVs = [];
  const layerTags = [];

  for (let i = 0; i < numLayers; i++) {
    layerSalts.push(vaultBuffer.subarray(offset, offset + SALT_LEN));
    offset += SALT_LEN;
    layerIVs.push(vaultBuffer.subarray(offset, offset + IV_LEN));
    offset += IV_LEN;
    layerTags.push(vaultBuffer.subarray(offset, offset + TAG_LEN));
    offset += TAG_LEN;
  }

  let data = vaultBuffer.subarray(offset);
  const fingerprint = generateMachineFingerprint();
  
  
  const V2_CONTEXTS = [
    "MVLT:LAYER:0:AES256GCM:PRIMARY:SHIELD",
    "MVLT:LAYER:1:AES256GCM:SECONDARY:ARMOR",
    "MVLT:LAYER:2:AES256GCM:TERTIARY:BARRIER",
    "MVLT:LAYER:3:AES256GCM:QUATERNARY:FORTRESS",
    "MVLT:LAYER:4:AES256GCM:QUINARY:BASTION",
    "MVLT:LAYER:5:AES256GCM:SENARY:RAMPART",
    "MVLT:LAYER:6:AES256GCM:SEPTENARY:CITADEL",
    "MVLT:LAYER:7:AES256GCM:OCTONARY:STRONGHOLD",
    "MVLT:LAYER:8:AES256GCM:NONARY:SANCTUARY",
    "MVLT:LAYER:9:AES256GCM:DENARY:VAULT",
  ];

  const derivedKeys = [];

  try {
    for (let i = numLayers - 1; i >= 0; i--) {
      const passphrase = `${fingerprint}::${V2_CONTEXTS[i]}`;
      const iterations = V2_PBKDF2_BASE_ITERATIONS + (i * 1000);
      const key = crypto.pbkdf2Sync(passphrase, layerSalts[i], iterations, AES_KEY_LEN, "sha512");
      derivedKeys.push(key);

      const decrypted = decryptLayer(data, key, layerIVs[i], layerTags[i]);
      if (Buffer.isBuffer(data) && data !== vaultBuffer.subarray(offset)) {
        wipeBuffer(data);
      }
      data = decrypted;
    }
  } catch (err) {
    for (const key of derivedKeys) wipeBuffer(key);
    throw new Error(
      "[Erreur] Échec de déchiffrement du coffre-fort v2 (cascade ×" + numLayers + ").\n" +
      "   -> Migrez vers v3: node vault-cli.js migrate"
    );
  }

  const secrets = JSON.parse(data.toString("utf-8"));
  for (const key of derivedKeys) wipeBuffer(key);
  wipeBuffer(data);

  return secrets;
}




function wipeBuffer(buffer) {
  if (Buffer.isBuffer(buffer)) {
    
    try {
      crypto.randomFillSync(buffer);
    } catch (e) {
      
    }
    
    buffer.fill(0);
  }
}




class MedVault {
  constructor() {
    this._secrets = null;
    this._initialized = false;
    this._vaultPath = VAULT_PATH;
  }

  
  initialize() {
    if (this._initialized) return;

    console.log("[Vault] [Dechiffrement] Initialisation du coffre-fort cryptographique...");
    console.log(`[Vault]    Chemin: ${this._vaultPath}`);
    console.log(`[Vault]    Architecture: CASCADE ECC ×${NUM_LAYERS} | ${ECC_CURVE} + AES-256-GCM | HKDF-SHA512`);

    const startTime = Date.now();
    this._secrets = decrypt(this._vaultPath);
    const elapsed = Date.now() - startTime;

    const secretCount = Object.keys(this._secrets).length;
    console.log(`[Vault] [Succes] Coffre-fort déverrouillé en ${elapsed}ms — ${secretCount} secrets (${NUM_LAYERS} couches ECC déchiffrées)`);

    this._initialized = true;
  }

  
  getSecret(name) {
    if (!this._initialized) {
      return process.env[name];
    }

    const value = this._secrets[name];
    if (value === undefined) {
      return process.env[name];
    }

    return value;
  }

  
  exists() {
    return fs.existsSync(this._vaultPath);
  }

  
  listSecretNames() {
    if (!this._initialized) return [];
    return Object.keys(this._secrets);
  }

  
  destroy() {
    if (this._secrets) {
      
      for (const key of Object.keys(this._secrets)) {
        if (typeof this._secrets[key] === "string") {
          const buf = Buffer.from(this._secrets[key], "utf-8");
          wipeBuffer(buf);
        }
        this._secrets[key] = null;
      }
      this._secrets = null;
    }
    this._initialized = false;
    console.log("[Vault] [Verrouillage] Coffre-fort verrouillé — secrets effacés de la mémoire");
  }
}



const vault = new MedVault();

export {
  vault,
  MedVault,
  encrypt,
  decrypt,
  generateMachineFingerprint,
  wipeBuffer,
  VAULT_PATH,
  NUM_LAYERS,
  ECC_CURVE,
  VERSION,
};
