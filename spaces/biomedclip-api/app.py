"""
BiomedCLIP Zero-Shot Medical Image Classifier
Deployed as a HuggingFace Space with ZeroGPU.

Endpoints:
  /classify  — Zero-shot classification (image + labels → probabilities)
  /healthcheck — Liveness probe for keepalive bot
"""

import gradio as gr
import torch
import numpy as np
from PIL import Image
import open_clip

# ── Model Loading ──────────────────────────────────────────────────────────────
MODEL_ID = "hf-hub:microsoft/BiomedCLIP-PubMedBERT_256-vit_base_patch16_224"

print("Loading BiomedCLIP model...")
model, _, preprocess = open_clip.create_model_and_transforms(MODEL_ID)
tokenizer = open_clip.get_tokenizer(MODEL_ID)
model.eval()
print("BiomedCLIP model loaded successfully.")


# ── Inference Functions ────────────────────────────────────────────────────────
def classify_image(image: Image.Image, labels_text: str):
    """
    Zero-shot classification of a medical image.

    Args:
        image: PIL Image to classify
        labels_text: Comma-separated labels (e.g. "normal, pneumonia, fracture")

    Returns:
        Dictionary mapping labels to probabilities
    """
    if image is None:
        return {"error": "No image provided"}

    if not labels_text or not labels_text.strip():
        return {"error": "No labels provided"}

    # Parse labels
    labels = [label.strip() for label in labels_text.split(",") if label.strip()]
    if len(labels) < 2:
        return {"error": "Please provide at least 2 labels separated by commas"}

    # Determine device dynamically inside the ZeroGPU decorated function
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"Running inference on: {device}")
    model.to(device)

    # Prepare prompts (BiomedCLIP works best with descriptive prompts)
    text_prompts = [f"this is a medical image showing {label}" for label in labels]

    # Preprocess and move to device
    image_tensor = preprocess(image).unsqueeze(0).to(device)
    text_tokens = tokenizer(text_prompts).to(device)

    # Inference
    with torch.no_grad():
        image_features = model.encode_image(image_tensor)
        text_features = model.encode_text(text_tokens)

        # Normalize
        image_features = image_features / image_features.norm(dim=-1, keepdim=True)
        text_features = text_features / text_features.norm(dim=-1, keepdim=True)

        # Cosine similarity → probabilities
        similarity = (100.0 * image_features @ text_features.T).softmax(dim=-1)
        probs = similarity.squeeze().cpu().numpy()

    # Build result
    results = {}
    for label, prob in zip(labels, probs):
        results[label] = float(prob)

    return results


def healthcheck() -> str:
    """Liveness probe for keepalive bot."""
    return "ok"


# ── Gradio Interface ──────────────────────────────────────────────────────────
with gr.Blocks(title="BiomedCLIP API") as demo:
    gr.Markdown("# 🔬 BiomedCLIP Zero-Shot Medical Image Classifier")
    gr.Markdown("Upload a medical image and provide comma-separated labels for classification.")

    with gr.Row():
        with gr.Column():
            image_input = gr.Image(type="pil", label="Medical Image")
            labels_input = gr.Textbox(
                label="Labels (comma separated)",
                placeholder="normal, pneumonia, pleural effusion, cardiomegaly",
                value="normal, abnormal"
            )
            classify_btn = gr.Button("Classify", variant="primary")

        with gr.Column():
            output = gr.Label(label="Classification Results", num_top_classes=10)

    classify_btn.click(
        fn=classify_image,
        inputs=[image_input, labels_input],
        outputs=output,
        api_name="classify"
    )

    # Hidden healthcheck endpoint
    health_btn = gr.Button("Health Check", visible=False)
    health_output = gr.Textbox(visible=False)
    health_btn.click(
        fn=healthcheck,
        inputs=[],
        outputs=health_output,
        api_name="healthcheck"
    )


if __name__ == "__main__":
    demo.launch()
