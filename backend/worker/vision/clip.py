"""OpenCLIP ViT-L-14 (openai weights): image embedding, zero-shot 'festival vibe' and the
LAION aesthetic predictor (MLP trained on ViT-L/14 embeddings)."""

import threading
from functools import lru_cache

import numpy as np
import torch
from PIL import Image

from app.config import get_settings
from worker.vision.runtime import download, torch_device

MODEL = "ViT-L-14-quickgelu"  # OpenAI weights use QuickGELU; the aesthetic MLP expects these embeddings
PRETRAINED = "openai"

VIBE_POSITIVE = [
    "a photo of a concert stage with colorful lights",
    "a photo of a crowd dancing at a music festival",
    "a photo of happy friends hugging at a festival",
    "a group selfie of smiling friends",
    "a photo of confetti and fireworks at a festival",
    "a photo of a DJ performing for a crowd",
    "a photo of people camping at a festival",
    "a scenic photo of a road trip with friends",
]
VIBE_NEGATIVE = [
    "a blurry photo",
    "a photo of the floor",
    "a screenshot of a phone screen",
    "a photo of a document or receipt",
    "a dark underexposed photo where nothing is visible",
    "a photo of a pocket or a finger covering the lens",
]

AESTHETIC_URL = "https://github.com/christophschuhmann/improved-aesthetic-predictor/raw/main/sac+logos+ava1-l14-linearMSE.pth"


class AestheticMLP(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = torch.nn.Sequential(
            torch.nn.Linear(768, 1024),
            torch.nn.Dropout(0.2),
            torch.nn.Linear(1024, 128),
            torch.nn.Dropout(0.2),
            torch.nn.Linear(128, 64),
            torch.nn.Dropout(0.1),
            torch.nn.Linear(64, 16),
            torch.nn.Linear(16, 1),
        )

    def forward(self, x):
        return self.layers(x)


class Clip:
    def __init__(self):
        import open_clip

        self.device = torch_device()
        cache = str(get_settings().models_dir / "open_clip")
        self.model, _, self.preprocess = open_clip.create_model_and_transforms(
            MODEL, pretrained=PRETRAINED, device=self.device, cache_dir=cache
        )
        self.model.eval()
        if self.device == "cuda":
            self.model.half()
        tokenizer = open_clip.get_tokenizer(MODEL)
        with torch.no_grad():
            t = self.model.encode_text(tokenizer(VIBE_POSITIVE + VIBE_NEGATIVE).to(self.device))
            self.text = torch.nn.functional.normalize(t.float(), dim=-1)

        self.aesthetic = AestheticMLP()
        weights = download(AESTHETIC_URL, get_settings().models_dir / "aesthetic_l14.pth")
        self.aesthetic.load_state_dict(torch.load(weights, map_location="cpu", weights_only=True))
        self.aesthetic.eval().to(self.device)
        self._lock = threading.Lock()

    @torch.no_grad()
    def analyze(self, images: list[Image.Image]) -> list[dict]:
        """Returns per image: emb (768 normalized float list), vibe 0..1, aesthetic 0..1 (+ raw 1..10)."""
        with self._lock:
            batch = torch.stack([self.preprocess(im) for im in images]).to(self.device)
            if self.device == "cuda":
                batch = batch.half()
            emb = torch.nn.functional.normalize(self.model.encode_image(batch).float(), dim=-1)
            logits = 100.0 * emb @ self.text.T
            probs = logits.softmax(dim=-1)
            vibe = probs[:, : len(VIBE_POSITIVE)].sum(dim=-1)
            aes_raw = self.aesthetic(emb).squeeze(-1)
        out = []
        for i in range(len(images)):
            raw = float(aes_raw[i])
            out.append(
                {
                    "emb": emb[i].cpu().numpy().astype(np.float32),
                    "vibe": float(vibe[i]),
                    "aesthetic_raw": raw,
                    "aesthetic": float(np.clip((raw - 3.5) / 3.5, 0.0, 1.0)),  # ~3.5..7 → 0..1
                }
            )
        return out


@lru_cache
def get_clip() -> Clip:
    return Clip()
