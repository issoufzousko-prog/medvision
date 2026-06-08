/**
 * MedVision — AI Prompt & Secure Routing Migration Script
 * Merges the existing vault secrets with the new prompt and routing configurations,
 * then encrypts them back using the host machine's hardware fingerprint.
 */

import { vault } from "./services/vault.js";
import { encrypt } from "./services/vault.js";

async function runMigration() {
  console.log("=== MedVision Prompt & Routing Vault Migration ===");

  if (!vault.exists()) {
    console.error("[Erreur] vault.enc is missing. Run vault-cli.js encrypt first to initialize it.");
    process.exit(1);
  }

  try {
    // 1. Initialize existing vault to read current secrets
    console.log("[Migration] Initializing existing vault...");
    vault.initialize();

    const secrets = {};
    for (const key of vault.listSecretNames()) {
      secrets[key] = vault.getSecret(key);
    }
    console.log(`[Migration] Retrieved ${Object.keys(secrets).length} existing secrets successfully.`);

    // 2. Define new prompt and routing secrets to append/update
    console.log("[Migration] Merging new AI prompts and secure route maps...");

    // Prompts
    secrets.GEMINI_SYSTEM_INSTRUCTION = 
      "Vous êtes le Médecin Chef du service de radiologie et chercheur en imagerie médicale. Votre rôle est d'analyser de manière critique les coupes d'imagerie 3D fournies et de synthétiser les découvertes suspectes identifiées par le balayage automatisé BiomedCLIP. Vous agissez en tant que validateur clinique final : vous devez croiser les anomalies visuelles, les scores de classification du dictionnaire clinique étendu, et les paramètres d'injection de contraste avec le dossier patient FHIR (température, biologie CRP/WBC, antécédents). Rédigez un compte-déroulement diagnostique nuancé, précis et structuré, axé sur la gravité et l'orientation étiologique.";

    secrets.GEMINI_PROMPT_CT_HEADER = 
      "\nIl s'agit d'une acquisition volumétrique 3D (ex: CT Scan) contenant plusieurs coupes.\nNous avons extrait {slicesLength} coupes clés représentatives réparties sur la hauteur de l'organe.\nPour chaque coupe clé, nous présentons 3 fenêtres cliniques distinctes pour maximiser la visibilité des différentes densités tissulaires :\n1. Fenêtre Poumon (WL: -600 / WW: 1500)\n2. Fenêtre Médiastin (WL: 50 / WW: 350)\n3. Fenêtre Os (WL: 350 / WW: 2000)\n\nLes images jointes à cette requête correspondent dans l'ordre aux coupes et fenêtres suivantes :\n";

    secrets.GEMINI_PROMPT_DUAL_HEADER = 
      "\nThere are TWO views provided for this patient:\n1. **Frontal View (Face)** - First image attached\n2. **Lateral View (Profil)** - Second image attached\n";

    secrets.GEMINI_PROMPT_CT_TASK = 
      "Analysez les coupes de l'acquisition volumétrique 3D fournies et examinez attentivement les résultats de classification BiomedCLIP agrégés et individuels par coupe. Rédigez un rapport structuré contenant les sections suivantes :\n\n1. **Description technique de l'imagerie** : Décrivez brièvement le type d'imagerie (modalité, région anatomique, nombre de coupes et fenêtres analysées, orientation). Indiquez si les métadonnées DICOM sont cohérentes.\n2. **Synthèse et analyse spatiale 3D & Multi-fenêtres** :\n   - Décrivez la distribution spatiale des anomalies observées (haut, milieu, bas, en vous référant aux coupes et fenêtres).\n   - Comparez les observations sur les trois fenêtres (Poumon, Médiastin, Os) pour chaque région suspecte afin d'évaluer la densité tissulaire (ex: opacités verre dépoli en fenêtre Poumon vs absence de calcification en fenêtre Médiastin vs intégrité osseuse en fenêtre Os).\n   - Indiquez si les lésions suspectes sont localisées sur des coupes spécifiques ou si elles s'étendent sur tout le volume.\n3. **Audit critique de la classification (BiomedCLIP)** :\n   - Évaluez rigoureusement les probabilités attribuées par BiomedCLIP (sur les scores agrégés et le détail par coupe).\n   - Déclarez explicitement si vous êtes en **ACCORD** ou en **DÉSACCORD** (partiel ou total) avec la synthèse BiomedCLIP.\n   - Justifiez cliniquement votre position en croisant l'analyse visuelle multi-fenêtres des différentes coupes avec le **contexte clinique du patient** (motif, fièvre, paramètres biologiques CRP/WBC, antécédents, tabagisme).\n4. **Observations cliniques clés** : Listez les signes visuels cliniquement significatifs identifiés sur les différentes coupes clés et fenêtres spécifiques.\n5. **Indice de confiance du relecteur** : Donnez votre propre indice de confiance (Élevé / Modéré / Faible) sur l'analyse 3D de cet examen en justifiant techniquement (nombre et qualité des coupes clés, cohérence clinico-radiologique).\n6. **Limites de l'analyse IA** : Rappelez les limites intrinsèques liées à l'utilisation de l'IA (en particulier sur un échantillonnage de coupes clés et fenêtres vs le volume complet, variations anatomiques, artefacts).";

    secrets.GEMINI_PROMPT_STD_TASK = 
      "Analysez l'image (ou les images) médicale(s) fournie(s) et examinez attentivement les résultats de classification BiomedCLIP ci-dessus. Rédigez un rapport structuré contenant les sections suivantes :\n\n1. **Description technique de l'imagerie** : Décrivez brièvement le type d'imagerie (modalité, région anatomique, vue(s)). Indiquez si les métadonnées DICOM sont cohérentes avec l'image.\n2. **Audit critique de la classification (BiomedCLIP)** :\n   - Évaluez rigoureusement les probabilités attribuées par le modèle de classification BiomedCLIP.\n   - Déclarez explicitement si vous êtes en **ACCORD** ou en **DÉSACCORD** (partiel ou total) avec la prédiction principale de BiomedCLIP.\n   - Justifiez cliniquement votre position en vous basant sur l'observation visuelle directe des structures anatomiques de l'image ainsi que sur le **contexte clinique du patient** fourni ci-dessus (motif, biologie, température, antécédents, tabagisme). Croisez systématiquement les anomalies biologiques (telles qu'une CRP ou des globules blancs élevés) ou cliniques (comme de la fièvre) avec les probabilités visuelles de pathologies (comme une pneumonie infectieuse) pour étayer votre raisonnement et affiner le diagnostic différentiel. S'il y a désaccord, expliquez ce qui a pu tromper le classifieur (artefact, mauvaise orientation, etc.) et proposez la piste alternative la plus plausible.\n3. **Observations cliniques clés** : Listez les signes visuels identifiables sur le cliché (opacités pulmonaires, silhouette cardiaque, intégrité osseuse, etc.) en comparant si possible la vue de face et de profil.\n4. **Indice de confiance du relecteur** : Donnez votre propre indice de confiance (Élevé / Modéré / Faible) sur l'ensemble de l'examen en le justifiant techniquement (qualité du cliché, cohérence clinique, présence ou non de la double-vue).\n5. **Limites de l'analyse IA** : Rappelez les incertitudes ou limitations intrinsèques liées à l'analyse d'images par l'IA.";

    secrets.GEMINI_PROMPT_FOOTER = 
      "\n\nFormattez votre rapport en markdown propre. Votre ton doit être purement médical, formel, descriptif et objectif (style compte-rendu de radiologie). Répondez en **Français**.";

    // Endpoints
    secrets.BIOMEDCLIP_CLASSIFY_ENDPOINT = "/call/classify";
    secrets.ROUTE_HANDSHAKE = "/api/handshake";
    secrets.ROUTE_HEALTH = "/api/health";
    secrets.ROUTE_PRE_ANALYZE = "/api/pre-analyze";
    secrets.ROUTE_ANALYZE = "/api/analyze";
    secrets.ROUTE_PRESETS = "/api/presets";
    secrets.ROUTE_PATIENT_HISTORY = "/api/patients/{patientId}/history";
    secrets.ROUTE_ABOUT = "/api/about";

    secrets.ABOUT_MANIFESTO = `# Manifeste MedVision : Analyse et Collaboration Clinique IA Libre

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

    // 3. Re-encrypt everything back to vault.enc
    console.log("[Migration] Re-encrypting vault with new configurations (100 ECC layers)...");
    encrypt(secrets);

    // 4. Securely destroy secrets in memory
    vault.destroy();

    console.log("\n[Succes] Migration completed successfully! vault.enc is fully updated.");
  } catch (err) {
    console.error("\n[Erreur] Migration failed:");
    console.error(err);
    process.exit(1);
  }
}

runMigration();
