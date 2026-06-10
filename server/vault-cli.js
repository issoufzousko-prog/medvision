#!/usr/bin/env node

/**
 * MedVision — Coffre-Fort ECC CLI v3 (vault-cli.js)
 * 
 * Architecture: CASCADE ECC x100 | secp521r1 + AES-256-GCM | HKDF-SHA512
 * 
 * Commandes :
 *   node vault-cli.js encrypt      -> Chiffre les clés API dans vault.enc (100 couches ECC)
 *   node vault-cli.js verify       -> Vérifie que vault.enc est déchiffrable
 *   node vault-cli.js rotate       -> Re-chiffre vault.enc avec de nouvelles clés éphémères
 *   node vault-cli.js migrate      -> Migre un vault v2 (10 couches AES) -> v3 (100 couches ECC)
 *   node vault-cli.js fingerprint  -> Affiche l'empreinte machine (debug)
 *   node vault-cli.js status       -> Affiche l'état du coffre-fort
 * 
 * Usage :
 *   # Première utilisation — chiffrer les clés depuis .env
 *   node vault-cli.js encrypt
 * 
 *   # Vérification rapide
 *   node vault-cli.js verify
 * 
 *   # Migrer depuis v2
 *   node vault-cli.js migrate
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import {
  encrypt,
  decrypt,
  generateMachineFingerprint,
  wipeBuffer,
  VAULT_PATH,
  NUM_LAYERS,
  ECC_CURVE,
  VERSION,
} from "./services/vault.js";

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

const ENV_PATH = path.join(localDirname, ".env");

// ── Helpers ───────────────────────────────────────────────────────────────────

function printBanner() {
  console.log("");
  console.log("╔══════════════════════════════════════════════════════════════════════╗");
  console.log("║    [Securite] MedVision — Coffre-Fort Cryptographique v3 CLI         ║");
  console.log("║    CASCADE ECC x100 | secp521r1 (NIST P-521) + AES-256-GCM         ║");
  console.log("║    100 couches ECIES | HKDF-SHA512 | 52 100 bits de clés ECC       ║");
  console.log("║    Protection maximale contre le vol de clés API (Win/Linux/Mac)    ║");
  console.log("╚══════════════════════════════════════════════════════════════════════╝");
  console.log("");
}

function printHelp() {
  console.log("Commandes disponibles :");
  console.log("");
  console.log("  encrypt      Chiffre les clés API dans vault.enc (100 couches ECC)");
  console.log("               -> Lit depuis .env ou demande une saisie interactive");
  console.log("");
  console.log("  verify       Vérifie que vault.enc est déchiffrable sur cette machine");
  console.log("");
  console.log("  rotate       Re-chiffre vault.enc avec 100 nouvelles clés ECC éphémères");
  console.log("               (rotation complète des clés cryptographiques)");
  console.log("");
  console.log("  migrate      Migre un coffre-fort v2 (10 couches AES) vers v3 (100 ECC)");
  console.log("");
  console.log("  fingerprint  Affiche l'empreinte machine SHA-512 (debug)");
  console.log("");
  console.log("  status       Affiche l'état du coffre-fort");
  console.log("");
  console.log("Exemples :");
  console.log("  node vault-cli.js encrypt");
  console.log("  node vault-cli.js verify");
  console.log("  node vault-cli.js migrate");
}

/**
 * Parse a .env file into a key-value object.
 * Ignores comments and blank lines.
 */
function parseEnvFile(filePath) {
  const content = fs.readFileSync(filePath, "utf-8");
  const secrets = {};
  
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    
    const key = trimmed.substring(0, eqIndex).trim();
    const value = trimmed.substring(eqIndex + 1).trim();
    
    if (key && value) {
      secrets[key] = value;
    }
  }
  
  return secrets;
}

/**
 * Interactive prompt for secret input.
 */
function askQuestion(rl, question) {
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      resolve(answer.trim());
    });
  });
}

// ── Commands ──────────────────────────────────────────────────────────────────

async function cmdEncrypt() {
  console.log("[Chiffrement] Chiffrement ECC x100 des clés API...\n");

  let secrets = {};

  // Check if .env exists — auto-import
  if (fs.existsSync(ENV_PATH)) {
    console.log(`[Fichier] Fichier .env détecté: ${ENV_PATH}`);
    console.log("   -> Import automatique des clés depuis .env\n");
    
    secrets = parseEnvFile(ENV_PATH);
    
    // Display found secrets (keys only, not values)
    const secretKeys = Object.keys(secrets);
    if (secretKeys.length === 0) {
      console.log("[Attention] Aucune clé trouvée dans .env");
      return;
    }
    
    console.log(`   Clés trouvées (${secretKeys.length}) :`);
    for (const key of secretKeys) {
      const maskedValue = secrets[key].substring(0, 4) + "..." + secrets[key].substring(secrets[key].length - 4);
      console.log(`     * ${key} = ${maskedValue}`);
    }
    console.log("");
  } else {
    // Interactive mode — no .env file
    console.log("[Attention] Pas de fichier .env trouvé — mode saisie interactive\n");
    
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    try {
      const geminiKey = await askQuestion(rl, "[Cle] Clé API Gemini (GEMINI_API_KEY): ");
      if (geminiKey) secrets.GEMINI_API_KEY = geminiKey;
      
      const hfToken = await askQuestion(rl, "[Cle] Token HuggingFace (HF_TOKEN): ");
      if (hfToken) secrets.HF_TOKEN = hfToken;
      
      const biomedSpace = await askQuestion(rl, "[Cle] BiomedCLIP Space ID (BIOMEDCLIP_SPACE): ");
      if (biomedSpace) secrets.BIOMEDCLIP_SPACE = biomedSpace;

      const port = await askQuestion(rl, "[Port] Port serveur (PORT, défaut: 3001): ");
      secrets.PORT = port || "3001";
    } finally {
      rl.close();
    }

    if (Object.keys(secrets).length === 0) {
      console.log("\n[Erreur] Aucune clé saisie. Abandon.");
      return;
    }
    console.log("");
  }

  // Warn if vault.enc already exists
  if (fs.existsSync(VAULT_PATH)) {
    console.log("[Attention] vault.enc existe déjà — il sera ÉCRASÉ\n");
  }

  // Encrypt with 100 ECC layers
  console.log(`[Chiffrement] Chiffrement CASCADE ECC x${NUM_LAYERS} en cours...`);
  console.log(`   Courbe: ${ECC_CURVE} (NIST P-521, 521 bits)`);
  console.log(`   ${NUM_LAYERS} clés ECDH éphémères + ${NUM_LAYERS} clés statiques machine`);
  console.log(`   Patience ~30-60 secondes...\n`);
  
  const result = encrypt(secrets);
  
  console.log("");
  console.log("═══════════════════════════════════════════════════════════════════");
  console.log("[Succes] COFFRE-FORT ECC x100 CRÉÉ AVEC SUCCÈS");
  console.log("═══════════════════════════════════════════════════════════════════");
  console.log(`   Fichier:    ${result.vaultPath}`);
  console.log(`   Taille:     ${result.size} octets`);
  console.log(`   Couches:    ${result.layers}x ECIES (ECDH ${ECC_CURVE} + AES-256-GCM)`);
  console.log(`   Courbe:     ${result.curve} (NIST P-521)`);
  console.log(`   Clés ECC:   ${result.layers} éphémères x 521 bits`);
  console.log(`   Machine:    ${result.fingerprint}`);
  console.log(`   Durée:      ${result.encryptTime}ms`);
  console.log("");

  // Offer to delete .env
  if (fs.existsSync(ENV_PATH)) {
    console.log("[Suppression] IMPORTANT: Votre fichier .env contient encore les clés en clair.");
    console.log("   Pour une sécurité maximale, supprimez-le maintenant.");
    console.log("");

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    try {
      const answer = await askQuestion(rl, "   Supprimer .env maintenant ? (oui/non): ");
      if (answer.toLowerCase() === "oui" || answer.toLowerCase() === "o" || answer.toLowerCase() === "yes" || answer.toLowerCase() === "y") {
        fs.unlinkSync(ENV_PATH);
        console.log("\n   [Succes] .env SUPPRIMÉ — vos clés ne sont plus accessibles en clair.");
      } else {
        console.log("\n   [Attention] .env conservé. Pensez à le supprimer manuellement pour la sécurité.");
      }
    } finally {
      rl.close();
    }
  }

  console.log("");
  console.log("[Note] Prochaine étape : lancez le serveur normalement avec 'npm run dev'");
  console.log("   Le serveur lira automatiquement vault.enc (100 couches ECC) au démarrage\n");
}

function cmdVerify() {
  console.log("[Verification] Vérification du coffre-fort ECC...\n");

  if (!fs.existsSync(VAULT_PATH)) {
    console.log("[Erreur] vault.enc introuvable.");
    console.log("   -> Exécutez d'abord: node vault-cli.js encrypt\n");
    process.exit(1);
  }

  // Get file info
  const stats = fs.statSync(VAULT_PATH);
  const header = Buffer.alloc(6);
  const fd = fs.openSync(VAULT_PATH, "r");
  fs.readSync(fd, header, 0, 6, 0);
  fs.closeSync(fd);

  const version = header.readUInt8(4);
  const layers = header.readUInt8(5);

  console.log(`   Fichier:  ${VAULT_PATH}`);
  console.log(`   Taille:   ${stats.size} octets`);
  console.log(`   Modifié:  ${stats.mtime.toISOString()}`);
  console.log(`   Version:  v${version}`);
  console.log(`   Couches:  ${layers}`);
  console.log("");

  try {
    console.log(`[Dechiffrement] Tentative de déchiffrement (${layers} couches)...\n`);
    const startTime = Date.now();
    const secrets = decrypt(VAULT_PATH);
    const elapsed = Date.now() - startTime;

    const secretKeys = Object.keys(secrets);
    console.log("");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log("[Succes] DÉCHIFFREMENT ECC RÉUSSI");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log(`   Durée:         ${elapsed}ms`);
    console.log(`   Secrets:       ${secretKeys.length} clés`);
    console.log(`   Architecture:  ${version >= 3 ? `ECC x${layers} (${ECC_CURVE})` : `AES x${layers} (legacy v2)`}`);
    console.log(`   Clés trouvées:`);
    for (const key of secretKeys) {
      const value = secrets[key];
      const masked = typeof value === "string" && value.length > 8
        ? value.substring(0, 4) + "*".repeat(Math.min(value.length - 8, 20)) + value.substring(value.length - 4)
        : "****";
      console.log(`     * ${key} = ${masked}`);
    }
    console.log("");
    console.log("   [Succes] Le coffre-fort est fonctionnel sur cette machine.\n");
  } catch (err) {
    console.log("");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log("[Erreur] ÉCHEC DE DÉCHIFFREMENT");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log(`   ${err.message}\n`);
    process.exit(1);
  }
}

function cmdRotate() {
  console.log("[Rotation] Rotation des clés ECC éphémères...\n");

  if (!fs.existsSync(VAULT_PATH)) {
    console.log("[Erreur] vault.enc introuvable. Rien à rotater.");
    console.log("   -> Exécutez d'abord: node vault-cli.js encrypt\n");
    process.exit(1);
  }

  try {
    // 1. Decrypt existing vault (supports v2 and v3)
    console.log("   1/3 Déchiffrement de l'ancien coffre-fort...");
    const secrets = decrypt(VAULT_PATH);

    // 2. Re-encrypt with new ephemeral ECC keys
    console.log(`   2/3 Re-chiffrement avec ${NUM_LAYERS} nouvelles clés ECC éphémères...`);
    const result = encrypt(secrets);

    // 3. Done
    console.log("   3/3 Écriture du nouveau coffre-fort...\n");
    
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log("[Succes] ROTATION ECC RÉUSSIE");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log(`   Fichier: ${result.vaultPath}`);
    console.log(`   ${NUM_LAYERS} nouvelles clés ECDH éphémères (${ECC_CURVE})`);
    console.log(`   ${NUM_LAYERS} nouveaux sels HKDF (${NUM_LAYERS}x32 octets aléatoires)`);
    console.log(`   ${NUM_LAYERS} nouvelles IV AES-GCM (${NUM_LAYERS}x12 octets aléatoires)`);
    console.log(`   Contenu identique, ${NUM_LAYERS} enveloppes ECC renouvelées.`);
    console.log(`   Durée: ${result.encryptTime}ms\n`);
  } catch (err) {
    console.log(`[Erreur] Échec de la rotation: ${err.message}\n`);
    process.exit(1);
  }
}

async function cmdMigrate() {
  console.log("[Rotation] Migration vault v2 (AES x10) -> v3 (ECC x100)...\n");

  if (!fs.existsSync(VAULT_PATH)) {
    console.log("[Erreur] vault.enc introuvable. Rien à migrer.");
    console.log("   -> Exécutez d'abord: node vault-cli.js encrypt\n");
    process.exit(1);
  }

  // Check version
  const header = Buffer.alloc(6);
  const fd = fs.openSync(VAULT_PATH, "r");
  fs.readSync(fd, header, 0, 6, 0);
  fs.closeSync(fd);
  const version = header.readUInt8(4);

  if (version >= 3) {
    console.log(`   vault.enc est déjà en version v${version} (ECC x${header.readUInt8(5)}).`);
    console.log("   Aucune migration nécessaire.\n");
    return;
  }

  try {
    // 1. Decrypt v2 vault
    console.log("   1/3 Déchiffrement du coffre-fort v2 (10 couches AES)...");
    const secrets = decrypt(VAULT_PATH);
    
    const secretKeys = Object.keys(secrets);
    console.log(`        ${secretKeys.length} secrets récupérés`);

    // 2. Backup old vault
    const backupPath = VAULT_PATH + ".v2.backup";
    fs.copyFileSync(VAULT_PATH, backupPath);
    console.log(`   2/3 Sauvegarde v2 -> ${backupPath}`);

    // 3. Re-encrypt with v3 (100 ECC layers)
    console.log(`   3/3 Re-chiffrement avec ${NUM_LAYERS} couches ECC ${ECC_CURVE}...`);
    const result = encrypt(secrets);

    console.log("");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log("[Succes] MIGRATION v2 -> v3 RÉUSSIE");
    console.log("═══════════════════════════════════════════════════════════════════");
    console.log(`   Ancien format: CASCADE x10 AES-256-GCM (PBKDF2 SHA-512)`);
    console.log(`   Nouveau format: CASCADE ECC x${NUM_LAYERS} (${ECC_CURVE} + AES-256-GCM)`);
    console.log(`   Fichier:  ${result.vaultPath}`);
    console.log(`   Taille:   ${result.size} octets`);
    console.log(`   Backup:   ${backupPath}`);
    console.log(`   Durée:    ${result.encryptTime}ms\n`);
  } catch (err) {
    console.log(`[Erreur] Échec de la migration: ${err.message}\n`);
    process.exit(1);
  }
}

function cmdFingerprint() {
  console.log("🖥️  Empreinte machine de cette station :\n");

  const fingerprint = generateMachineFingerprint();
  
  console.log(`   SHA-512: ${fingerprint}`);
  console.log("");
  console.log(`   Composants utilisés :`);
  console.log(`     * Hostname:  ${os.hostname()}`);
  console.log(`     * CPU:       ${os.cpus()[0]?.model || "N/A"}`);
  console.log(`     * Cores:     ${os.cpus().length}`);
  console.log(`     * OS:        ${os.platform()} ${os.arch()}`);
  console.log(`     * User:      ${os.userInfo().username}`);
  console.log(`     * RAM:       ${(os.totalmem() / (1024 * 1024 * 1024)).toFixed(1)} GB`);
  
  const networkInterfaces = os.networkInterfaces();
  let mac = "00:00:00:00:00:00";
  for (const [, interfaces] of Object.entries(networkInterfaces)) {
    for (const iface of interfaces) {
      if (!iface.internal && iface.mac && iface.mac !== "00:00:00:00:00:00") {
        mac = iface.mac;
        break;
      }
    }
    if (mac !== "00:00:00:00:00:00") break;
  }
  console.log(`     * MAC:       ${mac}`);
  console.log("");
  console.log("[Attention] Si l'un de ces composants change, vault.enc ne pourra plus");
  console.log("      être déchiffré. Vous devrez re-chiffrer avec 'encrypt'.\n");
}

function cmdStatus() {
  console.log("[Status] État du coffre-fort :\n");

  const vaultExists = fs.existsSync(VAULT_PATH);
  const envExists = fs.existsSync(ENV_PATH);

  console.log(`   vault.enc:  ${vaultExists ? "[Succes] Présent" : "[Erreur] Absent"}`);
  console.log(`   .env:       ${envExists ? "[Attention] Présent (clés en clair !)" : "[Succes] Absent (sécurisé)"}`);
  console.log("");

  if (vaultExists) {
    const stats = fs.statSync(VAULT_PATH);
    console.log(`   Taille:     ${stats.size} octets`);
    console.log(`   Modifié:    ${stats.mtime.toISOString()}`);
    
    // Read and verify magic header + version + layer count
    const header = Buffer.alloc(6);
    const fd = fs.openSync(VAULT_PATH, "r");
    fs.readSync(fd, header, 0, 6, 0);
    fs.closeSync(fd);
    
    const magic = header.subarray(0, 4).toString("ascii");
    const version = header.readUInt8(4);
    const layers = header.readUInt8(5);
    
    console.log(`   Format:     ${magic === "MVLT" ? "[Succes] MVLT" : "[Erreur] Invalide"} v${version}`);
    console.log(`   Couches:    ${layers}`);
    
    if (version >= 3) {
      console.log(`   Crypto:     CASCADE ECC x${layers} | ${ECC_CURVE} + AES-256-GCM`);
      console.log(`   Clés ECC:   ${layers} x 521 bits = ${layers * 521} bits`);
      console.log(`   Sécurité:   ~256 bits (NIST P-521)`);
      
      // Calculate expected size
      const expectedHeaderSize = 4 + 1 + 1 + (layers * (133 + 32 + 12 + 16));
      const ciphertextSize = stats.size - expectedHeaderSize;
      console.log(`   En-tête:    ${expectedHeaderSize} octets (${layers} x 193 bytes/couche)`);
      console.log(`   Payload:    ${ciphertextSize} octets (secrets chiffrés)`);
    } else if (version === 2) {
      console.log(`   Crypto:     CASCADE AES x${layers} | AES-256-GCM | PBKDF2 SHA-512 (LEGACY)`);
      console.log(`   [Attention] Version obsolète — exécutez 'node vault-cli.js migrate' pour upgrader`);
    }
  }

  if (envExists) {
    console.log("");
    console.log("   [Attention] ATTENTION: .env contient des clés en clair.");
    console.log("   -> Exécutez 'node vault-cli.js encrypt' pour migrer vers vault.enc");
    console.log("   -> Puis supprimez .env manuellement ou via le CLI");
  }

  console.log("");
}

// ── Main ──────────────────────────────────────────────────────────────────────

export async function runCli(commandArg) {
  const command = commandArg || process.argv[2];

  printBanner();

  switch (command) {
    case "encrypt":
      await cmdEncrypt();
      break;
    case "verify":
      cmdVerify();
      break;
    case "rotate":
      cmdRotate();
      break;
    case "migrate":
      await cmdMigrate();
      break;
    case "fingerprint":
      cmdFingerprint();
      break;
    case "status":
      cmdStatus();
      break;
    default:
      if (command) {
        console.log(`[Erreur] Commande inconnue: '${command}'\n`);
      }
      printHelp();
      break;
  }
}

// Auto-execution check when executed directly via node
const isMain = process.argv[1] && (
  process.argv[1].endsWith("vault-cli.js") || 
  process.argv[1].endsWith("vault-cli")
);

if (isMain) {
  runCli().catch((err) => {
    console.error("[Erreur CLI]", err.message);
    process.exit(1);
  });
}
