import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateMachineFingerprint } from "./vault.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TARGET_FILE = path.join(__dirname, "aboutManifesto.js");

const ABOUT_MANIFESTO = `# Manifeste MedVision : Analyse et Collaboration Clinique IA Libre

Un projet de recherche initié et conçu par **Zousko Nicanor**

---

### 1. Préambule et Objectifs Scientifiques
MedVision est à la base un projet philanthropique de recherche, conçu sous la forme d'un logiciel libre et open-source. Son objectif principal est l'étude, l'évaluation critique et la mise en évidence de la pertinence de l'intelligence artificielle appliquée à l'imagerie médicale. L'avènement des technologies de traitement d'images et des modèles de langage de grande taille (LLM) ouvre des perspectives scientifiques majeures. Ce projet vise à explorer comment un clinicien peut interagir avec une analyse automatisée pour enrichir son raisonnement diagnostique, sans jamais déléguer sa responsabilité décisionnelle à la machine.

La médecine moderne fait face à un volume d'informations de plus en plus dense. Qu'il s'agisse de radiographies de face et profil ou d'acquisitions volumétriques multi-coupes de type tomodensitométrie (CT Scan) ou imagerie par résonance magnétique (IRM), les professionnels de santé doivent traiter des centaines d'images par patient. MedVision a été développé pour proposer une interface d'étude permettant d'évaluer la complémentarité entre un classifieur d'images spécialisé (BiomedCLIP) et un synthétiseur de langage clinique généraliste (Google Gemini).

### 2. Statut Réglementaire et Interdiction Formelle de Commercialisation
Il est absolument crucial de préciser que **MedVision n'a aucune licence médicale officielle**. Il n'a fait l'objet d'aucune homologation par des agences sanitaires telles que la FDA (Food and Drug Administration) ou l'Agence Européenne des Médicaments (EMA) pour le marquage CE Dispositif Médical. Ce logiciel n'est pas conçu pour un usage clinique direct sur des patients en situation de soins réels et ne peut en aucun cas être utilisé comme outil de diagnostic de première intention.

En raison de cette absence de certification réglementaire, **MedVision est strictement interdit à la commercialisation** sous quelque forme que ce soit. Toute tentative d'intégrer ce code dans des solutions commerciales payantes ou d'en restreindre l'accès libre est formellement interdite. Il s'agit d'un outil d'apprentissage, d'analyse académique et de simulation d'environnement clinique destiné exclusivement à la recherche et à l'évaluation des capacités des réseaux neuronaux artificiels.

### 3. Philosophie de Zousko Nicanor et Modèle Open-Source
L'initiative portée par Zousko Nicanor repose sur une vision philanthropique de la science computationnelle. Dans un monde où les technologies d'IA sont de plus en plus monopolisées par des entités commerciales fermées, la création d'alternatives transparentes et auditables est indispensable. Le code source de MedVision est entièrement ouvert pour permettre à la communauté des chercheurs, des ingénieurs et des étudiants en médecine de comprendre, d'analyser et de critiquer le comportement de l'IA.

Le partage libre des connaissances est le seul moyen de garantir que les outils diagnostiques de demain soient éthiques, explicables et équitables. En publiant ce travail, Zousko Nicanor souhaite encourager une démarche collaborative globale où l'intelligence artificielle n'est pas un produit opaque, mais un bien commun d'investigation scientifique.

### 4. Architecture Technique et Chiffrement de Bout en Bout
Pour garantir la confidentialité des données cliniques de recherche, le logiciel intègre une architecture de sécurité avancée. Toutes les communications entre le client web et le serveur d'analyse font l'objet d'un chiffrement symétrique AES-256-GCM. Les clés de session sont établies dynamiquement via une poignée de main cryptographique basée sur l'échange de clés ECDH (P-256).

De plus, l'ensemble des chemins d'accès de l'API et les instructions d'ingénierie de prompt de l'IA sont dissimulés de manière chiffrée dans un coffre-fort physique local (vault.enc) géré par le backend. Ce haut niveau de protection démontre qu'il est possible de concilier la recherche ouverte sur l'IA avec des contraintes de sécurité informatique extrêmement rigoureuses, indispensables dans le traitement futur de données médicales sensibles.

### 5. Coexistence Homme-Machine et Collaboration IA-Médecin
L'un des défis majeurs posés par l'IA en médecine est le maintien de l'esprit critique du praticien. Si un logiciel d'IA propose un diagnostic de manière trop affirmative, le médecin risque de subir un biais d'automatisation. À l'inverse, si l'IA produit trop de faux positifs, elle engendre une fatigue d'alerte. MedVision étudie cette interface d'interaction : l'IA (BiomedCLIP) balaye l'image sur 100 pathologies, et Gemini agit en relecteur critique, en déclarant explicitement son accord ou son désaccord avec les prédictions en fonction du contexte clinique (température, biologie).

À l'avenir, les logiciels d'imagerie et les dossiers patients informatisés intégreront des couches collaboratives interactives. Le médecin ne sera plus un simple spectateur des prédictions d'un modèle, mais pourra dialoguer avec l'agent d'IA pour affiner le diagnostic différentiel, contester une probabilité ou demander des justifications visuelles. MedVision constitue une étape préliminaire d'étude vers cette médecine hybride, où l'expertise clinique humaine reste souveraine, augmentée par la capacité de synthèse et de calcul des modèles neuronaux.

### 6. Clause de Non-Responsabilité Clinique
Les rapports générés par MedVision ne doivent jamais remplacer l'examen direct des images par un radiologue qualifié ou un médecin spécialiste. L'utilisateur accepte que les modèles d'IA sous-jacents, bien que performants, puissent faire des erreurs d'interprétation, omettre des anomalies critiques ou générer des hallucinations textuelles. Ce prototype est fourni « en l'état », sans aucune garantie d'exactitude clinique, dans le seul but de stimuler la recherche sur l'intégration éthique de l'IA dans le logiciel médical de demain.

### 7. L'éthique algorithmique et les biais des modèles d'IA en médecine
Un aspect fondamental de la recherche menée à travers le projet MedVision concerne l'analyse des biais intrinsèques aux modèles de fond. Les algorithmes d'apprentissage profond, y compris les réseaux de neurones pré-entraînés sur des corpus de données massives (comme BiomedCLIP entraîné sur PubMed), héritent inévitablement des déséquilibres présents dans la littérature scientifique. Par exemple, certaines pathologies rares ou des variations anatomiques spécifiques à des populations sous-représentées peuvent être sous-estimées par le modèle de classification automatique.

C'est là que le travail d'ingénierie dirigé par Zousko Nicanor prend tout son sens : en proposant un dictionnaire clinique étendu et en intégrant un relecteur sémantique comme Gemini, MedVision cherche à atténuer ces biais. Gemini agit comme un régulateur logique capable de contextualiser les anomalies visuelles détectées par rapport aux constantes réelles du patient. L'évaluation continue de cette dynamique d'atténuation constitue un champ d'étude crucial pour concevoir des logiciels médicaux équitables et fiables à l'échelle internationale.

### 8. Conclusion et Appel à la Collaboration Scientifique
En fin de compte, MedVision prouve qu'un logiciel de recherche médicale peut être performant, hautement sécurisé et entièrement ouvert à la communauté mondiale. Zousko Nicanor et les développeurs du projet croient fermement que la collaboration désintéressée est le chemin le plus sûr vers le progrès technologique. Nous encourageons tous les étudiants, médecins et informaticiens à se joindre à cet effort d'évaluation académique afin de poser ensemble les bases d'une collaboration homme-machine harmonieuse, éthique et au bénéfice exclusif de la recherche médicale.`;

function runGenerator() {
  console.log("Generating 5-layer ECC ECIES cascade for manifesto (Machine Bound)...");

  const fingerprint = generateMachineFingerprint();
  const staticKeys = [];
  const NUM_LAYERS = 5;

  // 1. Derive 5 static NIST P-256 keypairs deterministically from fingerprint
  for (let i = 0; i < NUM_LAYERS; i++) {
    const context = `ABOUT:ECC:LAYER:${i}:PRIME256V1`;
    const seedMaterial = `${fingerprint}::${context}::STATIC_KEY_DERIVATION`;
    const seed = crypto.createHash("sha256").update(seedMaterial).digest();
    
    const privKeyBytes = Buffer.from(seed);
    privKeyBytes[0] = 0; // ensure key < order of prime256v1
    if (privKeyBytes.every(b => b === 0)) {
      privKeyBytes[privKeyBytes.length - 1] = 1;
    }

    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(privKeyBytes);
    
    staticKeys.push({
      private: ecdh.getPrivateKey().toString("hex"),
      public: ecdh.getPublicKey().toString("hex")
    });
  }

  // 2. Perform cascade encryption (inside out: layer 0 to 4)
  let currentData = Buffer.from(ABOUT_MANIFESTO, "utf-8");

  for (let i = 0; i < NUM_LAYERS; i++) {
    const staticPub = Buffer.from(staticKeys[i].public, "hex");

    // Generate ephemeral ECDH keypair
    const ephemeral = crypto.createECDH("prime256v1");
    ephemeral.generateKeys();

    // Compute shared secret
    const sharedSecret = ephemeral.computeSecret(staticPub);

    // Derive AES key
    const salt = crypto.randomBytes(32);
    const info = Buffer.from(`ABOUT:ECC:LAYER:${i}`);
    const aesKey = crypto.hkdfSync("sha256", sharedSecret, salt, info, 32);

    // Encrypt current data with AES-256-GCM
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
    const ciphertext = Buffer.concat([cipher.update(currentData), cipher.final()]);
    const tag = cipher.getAuthTag();

    const layerPayload = {
      ephemeralPub: ephemeral.getPublicKey().toString("hex"),
      salt: salt.toString("hex"),
      iv: iv.toString("hex"),
      tag: tag.toString("hex"),
      ciphertext: ciphertext.toString("hex")
    };

    currentData = Buffer.from(JSON.stringify(layerPayload), "utf-8");
  }

  const finalCiphertextBase64 = currentData.toString("base64");

  // 3. Generate the JS content for aboutManifesto.js
  const sourceCode = `/**
 * MedVision — About Manifesto (Encrypted Source v1)
 * 
 * Auto-generated on ${new Date().toISOString()}
 * 5-Layer ECC Cascade ECIES Encryption (NIST P-256 / secp256r1 + AES-256-GCM)
 * 
 * To prevent cleartext modification in source code.
 */

import crypto from "node:crypto";
import { generateMachineFingerprint } from "./vault.js";

// 5-Layer Encrypted Manifesto Ciphertext
const CIPHERTEXT_BASE64 = "${finalCiphertextBase64}";

let cachedManifesto = null;

/**
 * Decrypt the manifesto from the 5-layer ECC ECIES cascade.
 */
export function getDecryptedManifesto() {
  if (cachedManifesto) {
    return cachedManifesto;
  }

  const NUM_LAYERS = 5;
  let currentData = Buffer.from(CIPHERTEXT_BASE64, "base64");

  const fingerprint = generateMachineFingerprint();
  const PRIVATE_KEYS = [];
  for (let i = 0; i < NUM_LAYERS; i++) {
    const context = "ABOUT:ECC:LAYER:" + i + ":PRIME256V1";
    const seedMaterial = fingerprint + "::" + context + "::STATIC_KEY_DERIVATION";
    const seed = crypto.createHash("sha256").update(seedMaterial).digest();
    const privKeyBytes = Buffer.from(seed);
    privKeyBytes[0] = 0;
    if (privKeyBytes.every(b => b === 0)) {
      privKeyBytes[privKeyBytes.length - 1] = 1;
    }
    PRIVATE_KEYS.push(privKeyBytes.toString("hex"));
  }

  try {
    for (let i = NUM_LAYERS - 1; i >= 0; i--) {
      const payload = JSON.parse(currentData.toString("utf-8"));
      
      const staticEcdh = crypto.createECDH("prime256v1");
      staticEcdh.setPrivateKey(Buffer.from(PRIVATE_KEYS[i], "hex"));

      const sharedSecret = staticEcdh.computeSecret(Buffer.from(payload.ephemeralPub, "hex"));

      const info = Buffer.from("ABOUT:ECC:LAYER:" + i);
      const aesKey = crypto.hkdfSync("sha256", sharedSecret, Buffer.from(payload.salt, "hex"), info, 32);

      const decipher = crypto.createDecipheriv("aes-256-gcm", aesKey, Buffer.from(payload.iv, "hex"));
      decipher.setAuthTag(Buffer.from(payload.tag, "hex"));

      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(payload.ciphertext, "hex")),
        decipher.final()
      ]);

      currentData = decrypted;
    }

    cachedManifesto = currentData.toString("utf-8");
    return cachedManifesto;
  } catch (err) {
    console.error("[Crypto] Failed to decrypt manifesto:", err.message);
    throw new Error("Le manifeste de MedVision a ete altere ou corrompu dans le code source.");
  }
}
`;

  fs.writeFileSync(TARGET_FILE, sourceCode, "utf-8");
  console.log(`Success! Created encrypted manifesto file: ${TARGET_FILE}`);
}

runGenerator();
