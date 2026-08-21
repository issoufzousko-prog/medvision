# MedVision — Plateforme d'Imagerie Médicale IA

Plateforme d'analyse d'images médicales combinant **BiomedCLIP** (classification zero-shot) et **Gemini** (interprétation textuelle). Aucun modèle IA en local — tout le calcul est déporté sur HuggingFace et Google AI Studio.

> [!WARNING]
> **Usage recherche uniquement.** Ce logiciel n'est PAS un dispositif médical validé.

## Architecture

```
Frontend (React + Carbon DS)  →  Backend (Node.js/Express)  →  HuggingFace Space (BiomedCLIP)
                                                             →  Google AI Studio (Gemini)
```

## Prérequis

1. **Node.js** ≥ 18
2. **Compte HuggingFace** + token d'accès
3. **Clé API Google AI Studio** (gratuite)
4. **HuggingFace Space** déployé avec BiomedCLIP

## Installation

```bash
# 1. Installer les dépendances
npm run install:all

# 2. Configurer les clés API
# Éditer server/.env avec vos clés

# 3. Lancer l'application
npm run dev
```

## Déployer le Space BiomedCLIP

1. Aller sur [huggingface.co/new-space](https://huggingface.co/new-space)
2. Créer un Space avec le SDK **Gradio**
3. Copier les fichiers de `spaces/biomedclip-api/` dans le Space
4. Dans Settings → Hardware, sélectionner **ZeroGPU**
5. Mettre à jour `BIOMEDCLIP_SPACE` dans `server/.env`

## Stack

- **Frontend** : React + Vite + Carbon Design System (IBM)
- **Backend** : Node.js + Express
- **Vision** : BiomedCLIP (Microsoft) via HuggingFace Spaces
- **Interprétation** : Gemini 3.6 Flash (Google AI Studio)
